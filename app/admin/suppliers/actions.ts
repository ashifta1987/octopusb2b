'use server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { z } from 'zod';
import { guard, fail, ok, str, type Result } from '@/components/admin/server';
import { createAdminClient } from '@/lib/supabase/server';

const SWITCHES = ['portal_login', 'product_upload', 'rfq_replies', 'listings_live', 'ai_tools'] as const;

function refresh() {
  revalidatePath('/admin/suppliers');
  revalidatePath('/office/products');
  revalidatePath('/admin/catalog');
  revalidateTag('suppliers', 'max');
  revalidateTag('products', 'max');
}

const Supplier = z.object({
  legal_name: z.string().trim().min(2).max(200),
  country: z.string().trim().length(2),
  city: z.string().trim().max(80).optional(),
  supplier_type: z.string().trim().max(60).optional(),
  contact_name: z.string().trim().max(120).optional(),
  contact_email: z.string().trim().email().optional().or(z.literal('')),
  contact_phone: z.string().trim().max(40).optional(),
  main_categories: z.string().trim().max(200).optional(),
  division_id: z.string().uuid().optional(),
});

function parse(fd: FormData) {
  return Supplier.safeParse(Object.fromEntries(['legal_name', 'country', 'city', 'supplier_type', 'contact_name', 'contact_email', 'contact_phone', 'main_categories', 'division_id'].map((k) => [k, str(fd, k) || undefined])));
}

export async function createSupplier(_prev: Result | null, fd: FormData): Promise<Result> {
  const g = await guard('suppliers', 'create');
  if ('error' in g) return g.error;
  const p = parse(fd);
  if (!p.success) return fail(`${p.error.issues[0]?.path.join('.')}: ${p.error.issues[0]?.message}`);
  const { division_id, ...rest } = p.data;
  const { data, error } = await g.sb.from('suppliers').insert({
    ...rest,
    ...(division_id ? { division_id } : {}),
    country: rest.country.toUpperCase(),
    contact_email: rest.contact_email || null,
    // SRC-006: new suppliers always start unverified; verification requires two-person approval
    verified: false,
  }).select('code').maybeSingle();
  if (error) return fail(error);
  refresh();
  return ok(`Supplier ${data?.code ?? ''} created (unverified — request two-person verification to mark verified)`);
}

export async function updateSupplier(_prev: Result | null, fd: FormData): Promise<Result> {
  const g = await guard('suppliers', 'edit');
  if ('error' in g) return g.error;
  const id = str(fd, 'id');
  const p = parse(fd);
  if (!id) return fail('NOT_FOUND');
  if (!p.success) return fail(`${p.error.issues[0]?.path.join('.')}: ${p.error.issues[0]?.message}`);
  const { division_id, ...rest } = p.data;
  const row = Object.fromEntries(Object.entries({ ...rest, country: rest.country.toUpperCase() }).map(([k, v]) => [k, v === '' || v === undefined ? null : v]));
  const { data, error } = await g.sb.from('suppliers').update({
    ...row,
    ...(division_id ? { division_id } : {}),
  }).eq('id', id).select('id');
  if (error) return fail(error);
  if (!data?.length) return fail('FORBIDDEN');
  refresh();
  return ok('Supplier saved');
}

/** Step 1 of two-person supplier verification (SRC-006). */
export async function requestSupplierVerification(supplierId: string, note?: string): Promise<Result> {
  const g = await guard('suppliers', 'edit');
  if ('error' in g) {
    const g2 = await guard('suppliers', 'approve');
    if ('error' in g2) return g.error;
    const { data, error } = await g2.sb.rpc('request_supplier_verification', { p_supplier: supplierId, p_note: note?.trim() || null });
    if (error) return fail(error);
    refresh();
    const d = data as { duplicate?: boolean } | null;
    return ok(d?.duplicate ? 'Verification request already waiting for a second approver.' : 'Verification requested — a different suppliers:approve colleague must approve it.');
  }
  const { data, error } = await g.sb.rpc('request_supplier_verification', { p_supplier: supplierId, p_note: note?.trim() || null });
  if (error) return fail(error);
  refresh();
  const d = data as { duplicate?: boolean } | null;
  return ok(d?.duplicate ? 'Verification request already waiting for a second approver.' : 'Verification requested — a different suppliers:approve colleague must approve it.');
}

/** Step 2 of two-person supplier verification (SRC-006): must be a different suppliers:approve user. */
export async function decideSupplierVerification(supplierId: string, approve: boolean, note?: string): Promise<Result> {
  const g = await guard('suppliers', 'approve');
  if ('error' in g) return g.error;
  if (!approve && !note?.trim()) return fail('REASON_REQUIRED');
  const { error } = await g.sb.rpc('approve_supplier_verification', {
    p_supplier: supplierId,
    p_approve: approve,
    p_note: note?.trim() || null,
  });
  if (error) return fail(error);
  refresh();
  return ok(approve ? 'Supplier verified (two-person approval complete).' : 'Verification request rejected.');
}

export async function setSwitch(supplierId: string, key: string, value: boolean): Promise<Result> {
  const g = await guard('suppliers', 'edit');
  if ('error' in g) return g.error;
  if (!(SWITCHES as readonly string[]).includes(key)) return fail('Unknown switch');
  const { data, error } = await g.sb.from('supplier_switches').update({ [key]: value, updated_at: new Date().toISOString() }).eq('supplier_id', supplierId).select('supplier_id');
  if (error) return fail(error);
  if (!data?.length) return fail('FORBIDDEN');
  refresh();
  return ok();
}

export async function setArchived(id: string, archived: boolean): Promise<Result> {
  const g = await guard('suppliers', 'edit');
  if ('error' in g) return g.error;
  // archive_supplier / restore_supplier (migration 168): the supplier and all its products in one audited transaction —
  // archiving removes them from the storefront, the moderation queue and the distributor lists; restore brings them back
  const { data, error } = archived
    ? await g.sb.rpc('archive_supplier', { p_supplier: id, p_reason: null })
    : await g.sb.rpc('restore_supplier', { p_supplier: id });
  if (error) return fail(error);
  const r = data as { code: string; products: number; by_status: Record<string, number> };
  const parts = Object.entries(r.by_status ?? {}).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ');
  refresh();
  revalidatePath('/office'); revalidatePath('/distributor/products');
  return ok(archived
    ? `Supplier ${r.code} archived${r.products ? ` with its ${r.products} product${r.products === 1 ? '' : 's'} (${parts})` : ''}`
    : `Supplier ${r.code} restored${r.products ? ` — ${r.products} product${r.products === 1 ? '' : 's'} back as ${parts}` : ''}`);
}

/**
 * Delete a supplier for good (migration 170): Admin only, the typed code must match. delete_supplier() erases the supplier,
 * all its products (incl. moderation), imports and history in one transaction, releases its SKUs and frees the code for the
 * next new supplier; it refuses when the supplier has business history. Photo files no other product uses and its import
 * zips are then removed from Storage.
 */
export async function deleteSupplier(_prev: Result | null, fd: FormData): Promise<Result> {
  const g = await guard('suppliers', 'edit');
  if ('error' in g) return g.error;
  if (!g.s.isAdmin) return fail('Only an Admin can delete a supplier.');
  const id = str(fd, 'id');
  const confirm = str(fd, 'confirm_code').toUpperCase();
  if (!id) return fail('NOT_FOUND');
  if (!confirm) return fail('Type the supplier code to confirm.');
  const { data, error } = await g.sb.rpc('delete_supplier', { p_supplier: id, p_confirm_code: confirm });
  if (error) {
    const m = /^(CONFIRM_MISMATCH|SUPPLIER_DELETE_BLOCKED|FORBIDDEN): (.*)$/.exec(error.message);
    return fail(m ? m[2].charAt(0).toUpperCase() + m[2].slice(1) + '.' : error);
  }
  const r = data as { code: string; products: number; skus_released: number; storage: Record<string, string[]> };
  // Storage clean-up (service role): files are content-addressed, the RPC only returns ones no remaining product uses
  const admin = createAdminClient();
  let filesLeft = 0;
  for (const [bucket, paths] of Object.entries(r.storage ?? {})) {
    for (let i = 0; i < paths.length; i += 100) {
      const { error: se } = await admin.storage.from(bucket).remove(paths.slice(i, i + 100));
      if (se) filesLeft += paths.slice(i, i + 100).length;
    }
  }
  refresh();
  revalidatePath('/office'); revalidatePath('/distributor'); revalidatePath('/distributor/products');
  return ok(`Supplier ${r.code} deleted with its ${r.products} product${r.products === 1 ? '' : 's'}; ${r.skus_released} product IDs released. The code ${r.code} will be given to the next new supplier.${filesLeft ? ` ${filesLeft} file(s) could not be removed from storage — retry later.` : ''}`);
}

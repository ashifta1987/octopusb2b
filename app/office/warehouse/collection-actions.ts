'use server';
// Self-collect hand-over (Warehouse OS → Collections, migration 296): the buyer's own carrier collects a packed collection
// order from the Octopus warehouse. No label is printed. The proof file goes to the private wh-collection-proofs bucket with
// the person's own session (storage policy "wh collection proof upload" checks the path and the dispatch role), then
// wh_collection_release records the hand-over. Every rule (packed, paid, role, proof uploaded) is enforced by the database.
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { wakeShopifyTrackingAfterShipping } from '@/lib/dropship-push-wake';
import { z } from 'zod';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { createClient } from '@/lib/supabase/server';
import { cleanDbError } from '@/lib/warehouse-inbound';
import { PROOF_EXT, PROOF_MAX_BYTES, canHandOver, collectionProofPath, loadCollections } from '@/lib/warehouse-collections';

const PATH = '/office/warehouse/collections';
export type CollectionResult = { ok: boolean; message?: string; error?: string; data?: unknown };

const ORDER_CODE = /^WO-[0-9]{6,}$/;

/** Checks the proof file (type, size) and returns where it is uploaded: <WH>/<WO-code>/<uuid>.<ext>. */
export async function collectionProofPathAction(orderCode: string, mime: string, size: number): Promise<CollectionResult & { path?: string }> {
  await requireWarehouseStaff(PATH);
  const code = String(orderCode ?? '').trim().toUpperCase();
  if (!ORDER_CODE.test(code)) return { ok: false, error: 'Unknown warehouse order.' };
  if (!PROOF_EXT[mime]) return { ok: false, error: 'Attach a photo (JPG, PNG or WebP) or a PDF.' };
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: 'The proof file is empty.' };
  if (size > PROOF_MAX_BYTES) return { ok: false, error: 'The proof file can be up to 8 MB.' };
  const sb = await createClient();
  const row = (await loadCollections(sb, null).catch(() => [])).find((r) => r.wh_order_code === code);
  if (!row) return { ok: false, error: 'Not found. Reload the page and try again.' };
  if (!canHandOver(row)) return { ok: false, error: `${code} is not ready to hand over (the collection is ${row.status}).` };
  const path = collectionProofPath(row.warehouse_code, code, crypto.randomUUID(), mime);
  if (!path) return { ok: false, error: 'Attach a photo (JPG, PNG or WebP) or a PDF.' };
  return { ok: true, path };
}

const ReleaseSchema = z.object({
  orderCode: z.string().trim().toUpperCase().regex(ORDER_CODE, 'Unknown warehouse order.'),
  collectedBy: z.string().trim().min(2, 'Enter the name of the person collecting.').max(120, 'The name is up to 120 characters.'),
  carrier: z.string().trim().min(2, 'Enter the collecting carrier.').max(80, 'The carrier name is up to 80 characters.'),
  carrierRef: z.string().trim().max(80, 'The carrier reference is up to 80 characters.')
    .refine((v) => v === '' || v.length >= 2, 'The carrier reference is 2 to 80 characters.'),
  proofPath: z.string().trim().regex(/^[A-Z]{2,4}-[0-9]{2}\/WO-[0-9]{6,}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/, 'Attach a photo or signed note of the hand-over.'),
  note: z.string().trim().max(500, 'The note is up to 500 characters.'),
});

/** Records the hand-over to the buyer's carrier (after the proof is uploaded). */
export async function releaseCollectionAction(f: {
  orderCode: string; collectedBy: string; carrier: string; carrierRef: string; proofPath: string; note: string;
}): Promise<CollectionResult> {
  await requireWarehouseStaff(PATH);
  const parsed = ReleaseSchema.safeParse(f);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the form.' };
  const p = parsed.data;
  if (!p.proofPath.split('/')[1] || p.proofPath.split('/')[1] !== p.orderCode) return { ok: false, error: 'Attach a photo or signed note of the hand-over.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_collection_release', {
    p_order_code: p.orderCode, p_collected_by: p.collectedBy, p_proof_path: p.proofPath, p_carrier: p.carrier,
    p_carrier_ref: p.carrierRef || null, p_note: p.note || null,
  });
  if (error) return { ok: false, error: cleanDbError(error.message) };
  for (const x of [PATH, '/office/shipping/dispatch', '/office/warehouse', `/office/warehouse/orders/${p.orderCode}`]) revalidatePath(x);
  const d = data as { order_code: string; carrier: string; carrier_ref: string | null };
  // the hand-over ships the order; its store tracking task (if any) is queued — ask the Shopify app to send it now
  after(() => wakeShopifyTrackingAfterShipping(1));
  return {
    ok: true,
    data: d,
    message: `${d.order_code} handed over to ${d.carrier}${d.carrier_ref ? ` (ref ${d.carrier_ref})` : ''}. Liability passed to the carrier at hand-over.`,
  };
}

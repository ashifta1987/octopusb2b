'use server';
import { randomUUID } from 'node:crypto';
import { skuDbError } from '@/lib/sku';
import { revalidatePath, revalidateTag } from 'next/cache';
import { after } from 'next/server';
import { runHsClassification } from '@/lib/hs/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { can } from '@/lib/auth';
import { toCents, asCurrency, money } from '@/lib/format';
import { cleanProductSlug } from '@/lib/slug';
import { actionSession, fail, ok, type Result } from '@/components/backoffice/server-utils';
import { productSchema, draftSchema, type ProductFormValues } from '@/components/backoffice/product-schema';
import { checkProductAccess, checkSupplierAccess } from '@/lib/distributor/access';
import { FORBIDDEN_MESSAGE } from '@/lib/distributor/access-rules';

type Sb = Awaited<ReturnType<typeof createClient>>;

async function checkSupplier(sb: Sb, supplierId: string) {
  const { data: sw } = await sb.from('supplier_switches').select('product_upload').eq('supplier_id', supplierId).maybeSingle();
  const { data: sup } = await sb.from('suppliers').select('id').eq('id', supplierId).maybeSingle();
  if (!sup) return 'This supplier is not assigned to you.';
  if (sw && sw.product_upload === false) return 'Product upload is switched off for this supplier.';
  return null;
}

async function replaceChildren(sb: Sb, id: string, v: ProductFormValues) {
  const tiers = (v.tiers ?? []).filter((t) => Number.isFinite(t.min_qty) && Number.isFinite(t.price));
  const currency = asCurrency(v.currency);
  const del = await Promise.all([
    sb.from('price_tiers').delete().eq('product_id', id),
    sb.from('product_specs').delete().eq('product_id', id),
    sb.from('product_tags').delete().eq('product_id', id),
    sb.from('product_certificates').delete().eq('product_id', id),
    sb.from('product_media').delete().eq('product_id', id),
  ]);
  const de = del.find((r) => r.error)?.error;
  if (de) return de;
  const seen = new Set<number>();
  const tierRows = tiers.filter((t) => !seen.has(t.min_qty) && seen.add(t.min_qty))
    .map((t) => ({ product_id: id, min_qty: t.min_qty, unit_price_cents: toCents(t.price), currency }));
  const ins = await Promise.all([
    tierRows.length ? sb.from('price_tiers').insert(tierRows) : null,
    v.specs?.length ? sb.from('product_specs').insert(v.specs.filter((s) => s.name && s.value).map((s, i) => ({ product_id: id, name: s.name, value: s.value, sort: i + 1 }))) : null,
    v.tag_ids?.length ? sb.from('product_tags').insert(v.tag_ids.map((t) => ({ product_id: id, tag_id: t }))) : null,
    v.certificate_ids?.length ? sb.from('product_certificates').insert(v.certificate_ids.map((c) => ({ product_id: id, certificate_id: c }))) : null,
    v.images?.length ? sb.from('product_media').insert(v.images.map((url, i) => ({ product_id: id, url, sort: i + 1, alt: v.title }))) : null,
  ]);
  return ins.find((r) => r?.error)?.error ?? null;
}

function columns(v: ProductFormValues) {
  const prices = (v.tiers ?? []).map((t) => toCents(t.price)).filter((n) => Number.isFinite(n));
  return {
    title: v.title.trim(),
    supplier_id: v.supplier_id,
    category_id: v.category_id || null,
    unit: v.unit || 'pcs',
    moq: Number.isFinite(v.moq) && v.moq > 0 ? v.moq : 1,
    lead_time_days: v.lead_time_days ?? null,
    incoterm: v.incoterm || null,
    origin_country: v.origin_country ? v.origin_country.toUpperCase() : null,
    hs_code: v.hs_code || null,
    octopus_dropship: !!v.octopus_dropship,
    ready_to_ship: !!v.ready_to_ship,
    description: v.description || null,
    seo_title: v.seo_title || null,
    seo_description: v.seo_description || null,
    image_url: v.images?.[0] ?? null,
    // min price is in the product currency (same as its price tiers)
    currency: asCurrency(v.currency),
    min_price_cents: prices.length ? Math.min(...prices) : null,
  };
}

/**
 * Create or update a product with all child rows. `mode = 'draft'` (autosave) only needs title + supplier;
 * `mode = 'full'` validates everything. Returns the product id.
 */
export async function saveProduct(id: string | null, values: ProductFormValues, mode: 'draft' | 'full' = 'full'): Promise<Result<{ id: string }>> {
  const g = await actionSession();
  if ('error' in g) return fail(g.error);
  if (!can(g.s, 'products', id ? 'edit' : 'create') && !g.s.roles.includes('supplier')) {
    return fail('You do not have permission to do this.');
  }
  if (mode === 'full') {
    const p = productSchema.safeParse(values);
    if (!p.success) return fail(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 3).join('; '));
  } else if (!draftSchema.safeParse(values).success) {
    return fail('Add a title and supplier to save a draft.');
  }
  // item 3: the target supplier, and (on an update) the product's current supplier, must be assigned to the caller
  if ((await checkSupplierAccess(g.s, values.supplier_id)) !== 'ok') return fail(FORBIDDEN_MESSAGE);
  if (id && (await checkProductAccess(g.s, id)) !== 'ok') return fail(FORBIDDEN_MESSAGE);
  const sb = await createClient();
  const block = await checkSupplier(sb, values.supplier_id);
  if (block) return fail(block);
  const cols = columns(values);
  let pid = id;
  if (pid) {
    const { data: cur } = await sb.from('products').select('status, currency, min_price_cents').eq('id', pid).maybeSingle();
    if (!cur) return fail('Product not found or not editable.');
    // a listing's currency is locked once it has a price (migration 349); changing it is the explicit change-currency action
    if (cur.min_price_cents != null && String(cur.currency) !== cols.currency) {
      return fail(`This listing is stored in ${cur.currency}. Its currency is fixed after the first save — use “Change currency…” to convert or replace its prices.`);
    }
    if (mode === 'draft' && !['draft', 'rejected'].includes(cur.status)) return fail('Autosave only runs on drafts.');
    const { hs_code: _nextHsCode, ...productCols } = cols;
    const { error, data } = await sb.from('products').update(productCols).eq('id', pid).select('id');
    if (error) return fail(skuDbError(error.message) ?? error);
    if (!data?.length) return fail('You cannot edit this product.');
  } else {
    const slug = cleanProductSlug(cols.title, [values.sku]);
    const sku = (values.sku ?? '').trim().toUpperCase();
    const { data, error } = await sb.from('products').insert({ ...cols, ...(sku ? { external_id: sku } : {}), slug, status: 'draft', created_by: g.s.userId }).select('id').single();
    if (error) return fail(skuDbError(error.message) ?? error);
    pid = data.id as string;
  }

  // Step 2a: Write structured physical data, origin, HS code & restricted flags to item_master via the shared RPC
  const { data: imRow, error: imLookupErr } = await sb
    .from('item_master')
    .select('id')
    .eq('sourcing_product_id', pid!)
    .maybeSingle();
  if (imLookupErr) return fail(imLookupErr);
  if (!imRow?.id) return fail('Item master record not found for this product.');

  const intOrNull = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : null);
  const numOrNull = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

  const { error: imErr } = await sb.rpc('update_dropship_item_master', {
    p_item_id: imRow.id as string,
    p_hs_code: cols.hs_code,
    p_origin_country: cols.origin_country,
    p_weight_g: intOrNull(values.weight_g),
    p_box_l_cm: numOrNull(values.box_l_cm),
    p_box_w_cm: numOrNull(values.box_w_cm),
    p_box_h_cm: numOrNull(values.box_h_cm),
    p_has_battery: Boolean(values.has_battery),
    p_has_liquid: Boolean(values.has_liquid),
    p_has_magnet: Boolean(values.has_magnet),
    p_has_powder: Boolean(values.has_powder),
    p_is_fragile: Boolean(values.is_fragile),
  });
  if (imErr) return fail(imErr);

  const ce = await replaceChildren(sb, pid!, values);
  if (ce) return fail(ce);
  if (mode === 'draft') return ok({ id: pid! }, 'Draft saved'); // no route refresh while typing
  // blank HS code → detect a 4-digit heading in the background (rule, then AI); a typed code is kept as manual
  if (!(values.hs_code ?? '').trim()) after(() => runHsClassification([pid!]));
  revalidatePath('/distributor/products');
  revalidateTag('products', 'max');
  // RMB entry: confirm the USD price buyers will see (computed in the database by the 347 trigger, at the fixed rate)
  if (cols.currency === 'CNY') {
    const { data: saved } = await sb.from('products').select('min_price_cents, min_price_usd_cents').eq('id', pid!).maybeSingle();
    const { data: rateId } = await sb.rpc('current_fx_rate_id');
    const { data: fx } = rateId ? await sb.from('fx_rates').select('rate').eq('id', rateId as string).maybeSingle() : { data: null };
    if (saved?.min_price_usd_cents != null) {
      return ok({ id: pid! }, `Saved · buyers see from ${money(Number(saved.min_price_usd_cents), 'USD')} (${money(Number(saved.min_price_cents), 'CNY')} at ${Number(fx?.rate)} CNY/USD)`);
    }
  }
  return ok({ id: pid! }, 'Saved');
}

/** Status moves go through transition_product (draft→submitted, live↔paused, →archived). */
export async function transitionProduct(id: string, to: 'submitted' | 'paused' | 'live' | 'archived', reason?: string): Promise<Result> {
  const g = await actionSession('products', 'edit');
  if ('error' in g) return fail(g.error);
  // item 3: status moves only on assigned suppliers' products (approvers keep platform-wide access)
  if ((await checkProductAccess(g.s, id)) !== 'ok') return fail(FORBIDDEN_MESSAGE);
  const sb = await createClient();
  if (to === 'submitted') {
    const { data: p } = await sb.from('products').select('title, category_id, price_tiers(id)').eq('id', id).maybeSingle();
    if (!p) return fail('Product not found');
    if (!p.category_id) return fail('Choose a category before submitting.');
    if (!(p.price_tiers as unknown[] | null)?.length) return fail('Add at least one price tier before submitting.');
  }
  const { error } = await sb.rpc('transition_product', { p_product: id, p_to: to, p_reason: reason ?? null });
  if (error) {
    // plain reasons from the database rules (submit requirements, publish gate, moderation hold)
    const m = /^(SUBMIT_BLOCKED|IMPORT_PUBLISH_BLOCKED|MODERATION_HOLD): (.*)$/.exec(error.message);
    return fail(m ? m[2].charAt(0).toUpperCase() + m[2].slice(1) + '.' : error);
  }
  revalidatePath('/distributor/products');
  revalidateTag('products', 'max');
  return ok(undefined, to === 'submitted' ? 'Submitted for moderation' : 'Updated');
}

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
};

/** Signed upload to product-media under a pure random UUID key (never supplierId, SKU or raw filename). */
export async function createProductMediaUpload(
  supplierId: string,
  fileName: string,
  contentType: string,
): Promise<Result<{ path: string; token: string; publicUrl: string }>> {
  const g = await actionSession();
  if ('error' in g) return fail(g.error);
  if (!can(g.s, 'products', 'create') && !can(g.s, 'products', 'edit') && !g.s.roles.includes('supplier')) {
    return fail('You do not have permission to upload product photos.');
  }
  if (!supplierId || (await checkSupplierAccess(g.s, supplierId)) !== 'ok') {
    return fail(FORBIDDEN_MESSAGE);
  }
  const mime = (contentType || '').toLowerCase().split(';')[0].trim();
  const rawExt = (fileName.split('.').pop() ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ext = IMAGE_MIME_EXT[mime] ?? (['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif'].includes(rawExt) ? (rawExt === 'jpeg' ? 'jpg' : rawExt) : null);
  if (!ext) return fail('Use a JPG, PNG, WebP, AVIF or GIF image.');

  const path = `products/${randomUUID()}.${ext}`;
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from('product-media').createSignedUploadUrl(path);
  if (error || !data) return fail('Could not start image upload.');
  const publicUrl = admin.storage.from('product-media').getPublicUrl(path).data.publicUrl;
  return ok({ path: data.path, token: data.token, publicUrl });
}

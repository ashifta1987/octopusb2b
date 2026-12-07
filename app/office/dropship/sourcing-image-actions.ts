'use server';
// Sourcing → Dropship image actions (thin wrappers; the pipeline is lib/dropship-sourcing-images.ts, server-only).
import { z } from 'zod';
import { requireDropshipStaff } from '@/lib/dropship-staff';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { MAX_IMAGES } from '@/lib/dropship-images';
import {
  ensureObject, linkedSourcingProductId, processPhoto, runForProduct, sourcingPhotos, type ImageRunResult,
} from '@/lib/dropship-sourcing-images';

async function requireEditor() {
  // needEdit = true: Dropship editors only (requireDropshipStaff redirects everyone else)
  return { staff: await requireDropshipStaff(true) };
}

/** The brand-review tick: a named person confirms the copied image shows no supplier watermark, logo, model number or text. */
export async function clearImageBrandReviewAction(productId: string, publicUrl: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireEditor();
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'Unknown product.' };
  const sb = await createClient();
  const { error } = await sb.rpc('ds_clear_image_brand_review', { p_product_id: productId, p_public_url: publicUrl });
  if (error) return { ok: false, error: error.message.replace(/^[A-Z_]+:\s*/, '') };
  return { ok: true };
}

/** Entry point 2 — "Add images from Sourcing" on an existing product (a person asked: may re-add previously removed). */
export async function addImagesFromSourcingAction(productId: string): Promise<{ ok: true; result: ImageRunResult } | { ok: false; error: string }> {
  const { staff } = await requireEditor();
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'Unknown product.' };
  const r = await runForProduct(createAdminClient(), productId, 'on_demand', false, staff.session.userId);
  return { ok: true, result: r };
}

/** Entry point 3 — bulk, from the product list. dryRun=true writes nothing and returns the report. */
export async function bulkImagesFromSourcingAction(productIds: string[], dryRun: boolean): Promise<{ ok: true; results: ImageRunResult[] } | { ok: false; error: string }> {
  const { staff } = await requireEditor();
  const ids = z.array(z.string().uuid()).min(1).max(200).safeParse(productIds);
  if (!ids.success) return { ok: false, error: 'Choose between 1 and 200 products.' };
  const admin = createAdminClient();
  const results: ImageRunResult[] = [];
  for (const id of ids.data) results.push(await runForProduct(admin, id, 'bulk', dryRun, staff.session.userId));
  return { ok: true, results };
}

/**
 * Entry point 1 — on link, for a NEW product (not saved yet): copy the photos into stored objects and return their URLs.
 * The copy rows (entry on_link, copied_by = system) are written when the product is saved (registerOnLinkCopies).
 */
export async function copySourcingImagesForLinkAction(supplierProductId: string): Promise<{ ok: true; urls: string[]; summary: string } | { ok: false; error: string }> {
  const { staff } = await requireEditor();
  if (!z.string().uuid().safeParse(supplierProductId).success) return { ok: false, error: 'Choose a Sourcing item.' };
  const admin = createAdminClient();
  const srcId = await linkedSourcingProductId(admin, { supplierProductId });
  if (!srcId) return { ok: false, error: 'That Sourcing item was not found.' };
  const photos = await sourcingPhotos(admin, srcId);
  const urls: string[] = [];
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const ph of photos.slice(0, MAX_IMAGES)) {
    const p = await processPhoto(admin, ph);
    if ('error' in p) { failures.push(p.error); continue; }
    if (seen.has(p.hash)) continue;
    seen.add(p.hash);
    const obj = await ensureObject(admin, p, staff.session.userId);
    if ('error' in obj) failures.push(obj.error); else urls.push(obj.public_url);
  }
  const summary = urls.length
    ? `Copied ${urls.length} image${urls.length === 1 ? '' : 's'} from Sourcing — each needs a brand review before publishing.`
    : photos.length ? 'No image could be copied.' : 'The Sourcing item has no photos.';
  return { ok: true, urls, summary: [summary, ...failures].join(' ') };
}

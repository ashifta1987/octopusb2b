import 'server-only';
// Sourcing → Dropship images. Bytes are COPIED server-side (never hot-linked) through the same pipeline as a manual
// upload: real-image check, re-encode, EXIF/location stripped, random UUID file name in dropship-media. One stored
// object per Sourcing photo (SHA-256 of the source bytes), referenced by any number of products. Every copied image
// starts "needs brand review"; only a person's tick (ds_clear_image_brand_review) clears it, and publishing is held
// until then (publish checklist, migration 292).
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createAdminClient } from '@/lib/supabase/server';
import { MAX_IMAGES, planImageAdd, planSummary, type Candidate, type EntryPoint } from '@/lib/dropship-images';
import { detectImageMime } from '@/app/office/dropship/actions';

const MAX_BYTES = 5 * 1024 * 1024;
export type Admin = ReturnType<typeof createAdminClient>;
type Photo = { bucket: string; path: string };
type Processed = { photo: Photo; hash: string; bytes: Buffer; ext: 'jpg' | 'png' | 'webp'; contentType: string };
export type ImageRunResult = {
  productId: string; modelNo: string | null; linked: boolean; sourcePhotos: number;
  added: number; alreadyPresent: number; previouslyRemovedSkipped: number; previouslyRemovedReadded: number; overCap: number;
  bytes: number; failures: string[]; summary: string; images?: string[];
};

/** "https://<ref>.supabase.co/storage/v1/object/public/<bucket>/<path>" → bucket + path (our storage only). */
function storagePath(url: string | null | undefined): Photo | null {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '');
  if (!url || !base) return null;
  const prefix = `${base}/storage/v1/object/public/`;
  if (!url.startsWith(prefix)) return null;
  const rest = decodeURIComponent(url.slice(prefix.length).split('?')[0]);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const path = rest.slice(slash + 1);
  if (!path || path.split('/').some((s) => s === '..')) return null;
  return { bucket: rest.slice(0, slash), path };
}

/** Every photo of a Sourcing item, in order: image_url, then product_media (sort), then product_images (position). */
export async function sourcingPhotos(admin: Admin, sourcingProductId: string): Promise<Photo[]> {
  const [{ data: p }, { data: media }, { data: imgs }] = await Promise.all([
    admin.from('products').select('image_url').eq('id', sourcingProductId).maybeSingle(),
    admin.from('product_media').select('url, storage_path, kind, sort').eq('product_id', sourcingProductId).order('sort'),
    admin.from('product_images').select('url, storage_path, position').eq('product_id', sourcingProductId).order('position'),
  ]);
  const out: Photo[] = [];
  const add = (ph: Photo | null) => { if (ph && !out.some((o) => o.bucket === ph.bucket && o.path === ph.path)) out.push(ph); };
  add(storagePath(p?.image_url));
  for (const m of media ?? []) if ((m.kind ?? 'image') === 'image') add(m.storage_path ? { bucket: 'product-media', path: String(m.storage_path) } : storagePath(m.url));
  for (const m of imgs ?? []) add(m.storage_path ? { bucket: 'product-media', path: String(m.storage_path) } : storagePath(m.url));
  return out;
}

/** Download from storage (no HTTP fetch of arbitrary URLs) and run the manual-upload pipeline. */
export async function processPhoto(admin: Admin, photo: Photo): Promise<Processed | { error: string }> {
  const dl = await admin.storage.from(photo.bucket).download(photo.path);
  if (dl.error || !dl.data) return { error: `couldn't copy image from Sourcing: ${dl.error?.message ?? 'file not found'}` };
  const raw = Buffer.from(await dl.data.arrayBuffer());
  if (!raw.byteLength) return { error: "couldn't copy image from Sourcing: the file is empty" };
  const hash = createHash('sha256').update(raw).digest('hex');
  try {
    const mime = await detectImageMime(new Uint8Array(raw));
    // re-encode (strips EXIF / location / every metadata block — sharp keeps none unless asked); other formats → JPEG
    let img = sharp(raw, { failOn: 'error' }).rotate();
    let ext: Processed['ext'] = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const encode = (s: sharp.Sharp, q: number) => (ext === 'png' ? s.png({ compressionLevel: 9 }) : ext === 'webp' ? s.webp({ quality: q }) : s.jpeg({ quality: q, mozjpeg: true }));
    let out = await encode(img.clone(), 86).toBuffer();
    // oversized: shrink (longest side 2400 → 1600) and fall back to JPEG until it fits 5 MB
    for (const [side, q] of [[2400, 82], [1600, 78], [1200, 72]] as const) {
      if (out.byteLength <= MAX_BYTES) break;
      ext = 'jpg';
      img = sharp(raw, { failOn: 'error' }).rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true });
      out = await encode(img.clone(), q).toBuffer();
    }
    if (out.byteLength > MAX_BYTES) return { error: "couldn't copy image from Sourcing: still over 5 MB after compression" };
    return { photo, hash, bytes: out, ext, contentType: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' };
  } catch (e) {
    return { error: `couldn't copy image from Sourcing: ${(e as Error).message}` };
  }
}

/** The stored object for this photo: reused if any product already copied the same bytes, else uploaded once. */
export async function ensureObject(admin: Admin, p: Processed, userId: string | null): Promise<{ storage_key: string; public_url: string } | { error: string }> {
  const { data: existing } = await admin.from('dropship_image_objects').select('storage_key, public_url').eq('content_hash', p.hash).maybeSingle();
  if (existing) return existing as { storage_key: string; public_url: string };
  const key = `${randomUUID()}.${p.ext}`;
  const up = await admin.storage.from('dropship-media').upload(key, p.bytes, { contentType: p.contentType, upsert: false });
  if (up.error) return { error: `couldn't copy image from Sourcing: ${up.error.message}` };
  const public_url = admin.storage.from('dropship-media').getPublicUrl(key).data.publicUrl;
  const { error } = await admin.from('dropship_image_objects').insert({
    storage_key: key, public_url, content_hash: p.hash, output_hash: createHash('sha256').update(p.bytes).digest('hex'),
    bytes: p.bytes.byteLength, content_type: p.contentType, source_bucket: p.photo.bucket, source_path: p.photo.path, created_by: userId,
  });
  if (error) {
    // a concurrent run stored the same photo first: use that one, drop ours
    const { data: again } = await admin.from('dropship_image_objects').select('storage_key, public_url').eq('content_hash', p.hash).maybeSingle();
    await admin.storage.from('dropship-media').remove([key]);
    if (again) return again as { storage_key: string; public_url: string };
    return { error: `couldn't copy image from Sourcing: ${error.message}` };
  }
  return { storage_key: key, public_url };
}

export async function linkedSourcingProductId(admin: Admin, opts: { productId?: string; supplierProductId?: string }): Promise<string | null> {
  let spId = opts.supplierProductId ?? null;
  if (!spId && opts.productId) {
    const { data: v } = await admin.from('dropship_variants').select('supplier_product_id').eq('product_id', opts.productId)
      .not('supplier_product_id', 'is', null).order('sort').limit(1).maybeSingle();
    spId = v?.supplier_product_id ? String(v.supplier_product_id) : null;
  }
  if (!spId) return null;
  const { data: sp } = await admin.from('supplier_products').select('product_id').eq('id', spId).maybeSingle();
  return sp?.product_id ? String(sp.product_id) : null;
}

/** Core for an EXISTING product (on_demand, bulk). dryRun downloads + hashes + measures, but stores and changes nothing. */
export async function runForProduct(admin: Admin, productId: string, entry: EntryPoint, dryRun: boolean, userId: string): Promise<ImageRunResult> {
  const { data: prod } = await admin.from('dropship_products').select('id, model_no, images').eq('id', productId).maybeSingle();
  const base = { productId, modelNo: (prod?.model_no as string) ?? null, linked: false, sourcePhotos: 0, added: 0, alreadyPresent: 0,
    previouslyRemovedSkipped: 0, previouslyRemovedReadded: 0, overCap: 0, bytes: 0, failures: [] as string[], summary: '' };
  if (!prod) return { ...base, summary: 'Product not found.' };
  const srcId = await linkedSourcingProductId(admin, { productId });
  if (!srcId) return { ...base, summary: 'No linked Sourcing item.' };
  const photos = await sourcingPhotos(admin, srcId);
  const processed: Processed[] = [];
  const failures: string[] = [];
  for (const ph of photos) {
    const r = await processPhoto(admin, ph);
    if ('error' in r) failures.push(r.error); else processed.push(r);
  }
  const current = (prod.images as string[] | null) ?? [];
  const { data: copies } = await admin.from('dropship_image_copies').select('content_hash, public_url, removed_at').eq('product_id', productId);
  const { data: objs } = processed.length
    ? await admin.from('dropship_image_objects').select('content_hash, public_url').in('content_hash', processed.map((p) => p.hash))
    : { data: [] as { content_hash: string; public_url: string }[] };
  const objUrl = new Map((objs ?? []).map((o) => [o.content_hash, o.public_url]));
  const cands: Candidate[] = processed.map((p) => ({ hash: p.hash, sourcePath: `${p.photo.bucket}/${p.photo.path}`, bytes: p.bytes.byteLength, url: objUrl.get(p.hash) ?? null }));
  const plan = planImageAdd(current, cands, (copies ?? []).map((c) => ({ hash: c.content_hash, url: c.public_url, removed: Boolean(c.removed_at) })), entry);
  const result: ImageRunResult = {
    ...base, linked: true, sourcePhotos: photos.length, added: plan.add.length, alreadyPresent: plan.alreadyPresent.length,
    previouslyRemovedSkipped: plan.previouslyRemovedSkipped.length, previouslyRemovedReadded: plan.previouslyRemovedReadded.length,
    overCap: plan.overCap.length, bytes: plan.bytes, failures, summary: [planSummary(plan, photos.length), ...failures].join(' '),
  };
  if (dryRun || plan.add.length === 0) return { ...result, images: current };

  const appended: string[] = [];
  for (const c of plan.add) {
    const p = processed.find((x) => x.hash === c.hash)!;
    const obj = await ensureObject(admin, p, userId);
    if ('error' in obj) { failures.push(obj.error); continue; }
    const row = {
      product_id: productId, storage_key: obj.storage_key, public_url: obj.public_url, source_bucket: p.photo.bucket, source_path: p.photo.path,
      content_hash: p.hash, entry_point: entry, copied_by: userId, copied_at: new Date().toISOString(), needs_brand_review: true, removed_at: null, removed_by: null,
    };
    const { error } = await admin.from('dropship_image_copies').upsert(row, { onConflict: 'product_id,content_hash' });
    if (error) { failures.push(`couldn't record the copy: ${error.message}`); continue; }
    appended.push(obj.public_url);
  }
  // append only; the existing order (and so the primary image) never changes
  const next = [...current, ...appended.filter((u) => !current.includes(u))].slice(0, MAX_IMAGES);
  if (appended.length) {
    const { error } = await admin.from('dropship_products').update({ images: next, updated_at: new Date().toISOString() }).eq('id', productId);
    if (error) failures.push(`couldn't add the images to the product: ${error.message}`);
    await admin.from('audit_log').insert({ actor_id: userId, actor_kind: 'staff', action: 'dropship.images_copied_from_sourcing', entity: 'dropship_product',
      entity_id: productId, service: 'dropship', details: { entry_point: entry, added: appended, source: srcId, bytes: plan.bytes } });
  }
  return { ...result, added: appended.length, failures, summary: [planSummary({ ...plan, add: plan.add.slice(0, appended.length) }, photos.length), ...failures].join(' '), images: next };
}

/**
 * Called by the product save (service role): (1) images copied on link before the product existed get their copy row
 * (entry on_link, copied_by NULL = system, needs brand review); (2) copied images staff removed from the product are
 * marked removed, so automatic runs never bring them back.
 */
export async function syncImageCopiesOnSave(productId: string, images: string[], userId: string): Promise<void> {
  const admin = createAdminClient();
  const { data: copies } = await admin.from('dropship_image_copies').select('id, public_url, removed_at').eq('product_id', productId);
  const known = new Set((copies ?? []).map((c) => c.public_url));
  const gone = (copies ?? []).filter((c) => !c.removed_at && !images.includes(c.public_url)).map((c) => c.id);
  if (gone.length) await admin.from('dropship_image_copies').update({ removed_at: new Date().toISOString(), removed_by: userId }).in('id', gone);
  const fresh = images.filter((u) => !known.has(u));
  if (!fresh.length) return;
  const { data: objs } = await admin.from('dropship_image_objects').select('storage_key, public_url, content_hash, source_bucket, source_path').in('public_url', fresh);
  if (objs?.length) {
    await admin.from('dropship_image_copies').upsert(objs.map((o) => ({
      product_id: productId, storage_key: o.storage_key, public_url: o.public_url, source_bucket: o.source_bucket, source_path: o.source_path,
      content_hash: o.content_hash, entry_point: 'on_link', copied_by: null, needs_brand_review: true,
    })), { onConflict: 'product_id,content_hash', ignoreDuplicates: true });
  }
}


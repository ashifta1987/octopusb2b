import { apiRoute, isUuid } from '@/lib/api/handler';
import { PRODUCT_COLUMNS, publicProduct, publicFactories } from '@/lib/api/data';
import { json, problem } from '@/lib/api/problem';
import { usdPrice } from '@/lib/api/money';

/** GET /api/v1/products/{id|slug} — detail with price tiers, specs, media, tags and valid certificates. */
export const GET = apiRoute<{ id: string }>({ scopes: ['catalog:read'] }, async ({ ctx, params }) => {
  const idOrSlug = params.id;
  const { data: p } = await ctx.sb
    .from('products')
    .select(PRODUCT_COLUMNS)
    .eq(isUuid(idOrSlug) ? 'id' : 'slug', idOrSlug)
    .eq('status', 'live')
    .is('archived_at', null)
    .maybeSingle();
  if (!p) return problem(404, 'NOT_FOUND', 'Product not found.');

  const [tiers, specs, media, tags, certs, facs] = await Promise.all([
    // USD only (derived column, migration 347): API customers never see a stored CNY amount
    ctx.sb.from('price_tiers').select('min_qty, unit_price_usd_cents').eq('product_id', p.id).order('min_qty'),
    ctx.sb.from('product_specs').select('name, value').eq('product_id', p.id).order('sort'),
    ctx.sb.from('product_media').select('url, kind, alt').eq('product_id', p.id).order('sort'),
    ctx.sb.from('product_tags').select('tag:tags(name, slug, kind)').eq('product_id', p.id),
    ctx.sb.from('product_certificates').select('certificate:certificates(name, issuer, status, expires_at)').eq('product_id', p.id),
    publicFactories(ctx.sb, [p.supplier_id]),
  ]);

  return json({
    data: {
      ...publicProduct(p, facs.get(p.supplier_id)),
      price_tiers: (tiers.data ?? []).filter((t) => t.unit_price_usd_cents != null).map((t) => ({ min_qty: t.min_qty, unit_price: usdPrice(t.unit_price_usd_cents) })),
      specs: specs.data ?? [],
      media: media.data ?? [],
      tags: (tags.data ?? []).map((t) => t.tag).filter(Boolean),
      certificates: (certs.data ?? [])
        .map((c) => c.certificate as unknown as { name: string; issuer: string | null; status: string; expires_at: string | null } | null)
        .filter((c) => c && (c.status === 'verified' || c.status === 'expiring'))
        .map((c) => ({ name: c!.name, issuer: c!.issuer, expires_at: c!.expires_at })),
    },
  });
});

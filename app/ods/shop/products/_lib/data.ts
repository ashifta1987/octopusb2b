import 'server-only';
import { cacheLife, cacheTag } from 'next/cache';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { createAdminClient, createClient, createPublicClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth';
import { getCurrencyContext, toPlatform } from '@/lib/currency';
import { asCurrency, toCents } from '@/lib/format';
import { categoryPath, descendantIds, type Category } from '@/lib/content';
import { countryName as isoCountryName, provinceName } from '@/lib/factory-label';
import { stockTotals } from '@/lib/category-stock';
import { getStoreContent } from '@/components/store/currency';
import {
  getCategoryCounts,
  getGroupBuyTerms,
  getRecommendations,
  getServices,
  listOpenPools,
  listProducts,
  PAGE_SIZE,
  type ListFilters,
} from '@/components/store/data';
import { dropshipOn, getAccountContext, nowIso } from '@/lib/core/account';
import { parts } from '@/components/store/seo';
import { getShopViewer } from '@/lib/shop/data';
import { ROLE_REASON, shopCan, type ShopRole } from '@/lib/shop/shared';
import { poolSettings } from '@/components/store/pools/shared';
import { isPoolCardEnabled } from '@/lib/pool-card';
import { toSourcingCard } from '../../_lib/cards';
import { buildProductQuestions } from '../[slug]/_components/product-content';
import { PRODUCT_COLS, PRODUCT_FACTORY_COLS } from './columns';
import type { ProductFilterState } from './filters';
import type { PriceTier } from './price';
import { samplesAvailableFor } from './samples';
import type {
  ActorAddress,
  CategoryOption,
  CustomiseOption,
  OpenPoolSummary,
  ProductListVM,
  ProductPageVM,
  ProductQuestion,
  ShopActor,
} from './types';
import {
  extractCertifications,
  extractInTheBox,
  mergeSafeSpecs,
  parseSellingPoints,
  sanitiseSpecText,
  SHIPS_FROM,
} from './white-label';

export function currencyLabel(code: string): string {
  return code === 'USD' ? 'US$' : code;
}

export function unitNames(unit: string): { one: string; many: string } {
  const u = (unit || 'unit').trim().toLowerCase();
  if (u === 'pcs' || u === 'pc' || u === 'piece' || u === 'pieces') return { one: 'piece', many: 'pieces' };
  if (u.length > 2 && u.endsWith('s')) return { one: u.slice(0, -1), many: u };
  return { one: u, many: `${u}s` };
}

export const leadText = (days: number | null | undefined) => (days != null && days > 0 ? `${days} days` : 'Not set');

async function resolveActorManagerName(orgId: string | null | undefined): Promise<string | null> {
  if (!orgId) return null;
  try {
    const admin = createAdminClient();
    const { data: am } = await admin
      .from('account_managers')
      .select('staff_user_id')
      .eq('org_id', orgId)
      .order('is_primary', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!am?.staff_user_id) return null;
    const { data: prof } = await admin.from('profiles').select('full_name').eq('id', am.staff_user_id as string).maybeSingle();
    const n = typeof prof?.full_name === 'string' ? prof.full_name.trim() : '';
    return n || null;
  } catch {
    return null;
  }
}

async function loadOrgAddressesAndTerms(sb: Awaited<ReturnType<typeof createClient>>, orgId: string): Promise<{
  addresses: ActorAddress[];
  termsId: string | null;
}> {
  const [{ data: addr }, terms] = await Promise.all([
    sb.from('addresses').select('id, label, line1, city, country').eq('org_id', orgId).order('is_default', { ascending: false }).order('created_at'),
    getGroupBuyTerms().catch(() => null),
  ]);
  return {
    addresses: (addr ?? []).map((a) => ({
      id: a.id as string,
      label: (a.label as string | null) ?? null,
      line1: String(a.line1 ?? ''),
      city: String(a.city ?? ''),
      country: String(a.country ?? ''),
    })),
    termsId: terms?.id ?? null,
  };
}

/** Signed-in Shop viewer -> actor defaults + wallet/addresses/account manager. */
export async function getShopActor(): Promise<ShopActor> {
  const [v, { settings }, sb] = await Promise.all([getShopViewer(), getStoreContent(), createClient()]);
  const canAct = shopCan(v.role);
  const [{ addresses, termsId }, managerName, cardEnabled] = await Promise.all([
    loadOrgAddressesAndTerms(sb, v.org.id),
    resolveActorManagerName(v.org.id),
    isPoolCardEnabled(sb),
  ]);
  return {
    signedIn: true,
    orgId: v.org.id,
    canAct,
    reason: canAct ? null : ROLE_REASON,
    country: v.org.country ?? null,
    cartCount: v.quoteCount,
    walletAvailableCents: v.wallet ? Number(v.wallet.available_cents) : null,
    walletEnabled: settings.wallet_enabled !== false,
    cardEnabled,
    managerName,
    addresses,
    termsId,
    area: 'shop',
    privateDropship: canAct && dropshipOn(v.services.dropship),
  };
}

/** Public `/p/[slug]` viewer -> returns guest actor when anonymous, or full org actor when signed-in! */
export async function getPublicProductActor(): Promise<ShopActor> {
  const [s, { settings }] = await Promise.all([getSession().catch(() => null), getStoreContent()]);
  const walletEnabled = settings.wallet_enabled !== false;
  if (!s || s.isStaff || !s.org) {
    return {
      signedIn: false,
      orgId: null,
      canAct: true,
      reason: null,
      country: null,
      cartCount: 0,
      walletAvailableCents: null,
      walletEnabled,
      cardEnabled: false,
      managerName: null,
      addresses: [],
      termsId: null,
      area: 'public',
    };
  }
  const sb = await createClient();
  const [ctx, member, { addresses, termsId }, managerName, cardEnabled] = await Promise.all([
    getAccountContext(s.org.id),
    sb.from('org_members').select('member_role').eq('org_id', s.org.id).eq('user_id', s.userId).maybeSingle(),
    loadOrgAddressesAndTerms(sb, s.org.id),
    resolveActorManagerName(s.org.id),
    isPoolCardEnabled(sb),
  ]);
  const role = ((member.data?.member_role as string | undefined) ?? null) as ShopRole;
  const canAct = shopCan(role);
  return {
    signedIn: true,
    orgId: s.org.id,
    canAct,
    reason: canAct ? null : ROLE_REASON,
    country: s.org.country ?? null,
    cartCount: 0,
    walletAvailableCents: ctx.wallet ? Number(ctx.wallet.available_cents) : null,
    walletEnabled,
    cardEnabled,
    managerName,
    addresses,
    termsId,
    area: 'public',
  };
}

export async function loadCategories(): Promise<{ all: Category[]; options: CategoryOption[]; chips: CategoryOption[] }> {
  const [{ categories }, counts] = await Promise.all([getStoreContent(), getCategoryCounts()]);
  const totals = stockTotals(categories, counts);
  const opt = (c: Category): CategoryOption => ({ slug: c.slug, name: c.name, level: c.level, count: totals.get(c.id) ?? 0 });
  const level1 = categories.filter((c) => c.level === 1 && (totals.get(c.id) ?? 0) > 0).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const options: CategoryOption[] = [];
  for (const top of level1) {
    options.push(opt(top));
    categories
      .filter((c) => c.parent_id === top.id && (totals.get(c.id) ?? 0) > 0)
      .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))
      .forEach((c) => options.push(opt(c)));
  }
  const chips = level1.map(opt).sort((a, b) => b.count - a.count).slice(0, 10);
  return { all: categories, options, chips };
}

export async function loadProductList(s: ProductFilterState, categories: Category[]): Promise<ProductListVM> {
  const cat = s.category ? categories.find((c) => c.slug === s.category) ?? null : null;
  const tagSlugs = [s.custom ? 'customisable' : ''].filter(Boolean);
  const f: ListFilters = {
    q: s.q || undefined,
    categoryIds: cat ? descendantIds(categories, cat.id) : undefined,
    minCents: s.min != null ? toCents(s.min) : undefined,
    maxCents: s.max != null ? toCents(s.max) : undefined,
    moqMax: s.moq ?? undefined,
    leadMax: s.lead ?? undefined,
    verified: s.verified,
    inPool: s.pool,
    tagSlugs: tagSlugs.length ? tagSlugs : undefined,
    sort: s.sort,
    page: s.page,
  };
  const [{ items, total }, ctx] = await Promise.all([listProducts(f), getCurrencyContext()]);
  const now = Date.parse(nowIso());
  return {
    items: items.map((p) => toSourcingCard(p, { now })),
    total,
    page: s.page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    currency: currencyLabel(ctx.currency),
  };
}

type RawProduct = {
  id: string;
  slug: string;
  title: string;
  unit: string;
  moq: number;
  min_price_cents: number | null;
  currency: string | null;
  image_url: string | null;
  category_id: string | null;
  lead_time_days: number | null;
  description: string | null;
  incoterm: string | null;
  hs_code: string | null;
  qty_per_carton: string | null;
  net_weight: string | null;
  gross_weight: string | null;
  product_size_mm: string | null;
  colour_box_mm: string | null;
  carton_size_mm: string | null;
  octopus_dropship: boolean | null;
  ready_to_ship: boolean | null;
  seo_title: string | null;
  seo_description: string | null;
  pool_minimum_pledge: number | null;
  price_tiers: { min_qty: number; unit_price_cents: number; currency: string | null }[] | null;
  product_tags: { tags: { name: string; slug: string; kind: string } | { name: string; slug: string; kind: string }[] | null }[] | null;
  product_specs: { name: string; value: string; sort: number }[] | null;
  product_media: { url: string; alt: string | null; sort: number; kind: string }[] | null;
  product_certificates: { certificates: { id: string; name: string; issuer: string | null; status: string; expires_at: string | null } | null }[] | null;
};

/**
 * Live product by slug with platform currency conversion + buyer-safe logistics & supplier code ONLY.
 * Never returns supplier_id, supplier legal name, address, street city, factory_model, cost or margin.
 */
export async function loadProductRow(slug: string) {
  'use cache';
  cacheLife({ revalidate: 300 });
  cacheTag('products', `product:${slug}`, 'currency');
  if (!/^[a-z0-9-]{1,200}$/i.test(slug)) return null;
  const sb = createPublicClient();
  const { data } = await sb.from('products').select(PRODUCT_COLS).eq('slug', slug).eq('status', 'live').is('archived_at', null).maybeSingle();
  if (!data) return null;
  const raw = data as unknown as RawProduct;
  const [ctx, fac, place] = await Promise.all([
    getCurrencyContext(),
    sb.from('product_factory').select(PRODUCT_FACTORY_COLS).eq('product_id', raw.id).maybeSingle(),
    sb.from('product_factory').select('country, province').eq('product_id', raw.id).maybeSingle(),
  ]);

  let sellingPointsRaw: string | null = null;
  let specificationRaw: string | null = null;
  let hsIndicative = true;
  let factoryCode: string | null = null;
  let certs = (raw.product_certificates ?? [])
    .map((c) => c.certificates)
    .filter((c): c is NonNullable<typeof c> => !!c);

  try {
    const admin = createAdminClient();
    const { data: internal } = await admin
      .from('products')
      .select('supplier_id, hs_code_status, selling_points_raw, specification_raw')
      .eq('id', raw.id)
      .maybeSingle();
    sellingPointsRaw = (internal?.selling_points_raw as string | null) ?? null;
    specificationRaw = (internal?.specification_raw as string | null) ?? null;
    hsIndicative = (internal?.hs_code_status ?? 'suggested') !== 'confirmed';
    if (internal?.supplier_id) {
      const { data: sup } = await admin
        .from('suppliers')
        .select('code')
        .eq('id', internal.supplier_id as string)
        .is('archived_at', null)
        .maybeSingle();
      const c = typeof sup?.code === 'string' ? sup.code.trim() : '';
      factoryCode = c || null;
      if (!certs.length) {
        const { data: certIds } = await admin
          .from('certificates')
          .select('id')
          .eq('supplier_id', internal.supplier_id as string)
          .in('status', ['verified', 'expiring'])
          .limit(6);
        const ids = (certIds ?? []).map((x) => x.id as string);
        if (ids.length) {
          const { data: cRows } = await sb.from('certificates').select('id, name, issuer, status, expires_at').in('id', ids).limit(6);
          certs = (cRows ?? []) as typeof certs;
        }
      }
    }
  } catch {
    /* local preview without service role key keeps buyer-safe public defaults */
  }

  const source = asCurrency(raw.currency);
  const tiers: PriceTier[] = (raw.price_tiers ?? [])
    .map((t) => ({ minQty: t.min_qty, unitCents: toPlatform(ctx, t.unit_price_cents, t.currency ?? source) ?? 0 }))
    .sort((a, b) => a.minQty - b.minQty);

  const tagObjs = (raw.product_tags ?? []).flatMap((t) => (Array.isArray(t.tags) ? t.tags : t.tags ? [t.tags] : []));
  const tags = tagObjs.map((t) => t.slug);
  const certTags = tagObjs.filter((t) => t.kind === 'certification');
  const allMedia = [...(raw.product_media ?? [])].sort((a, b) => a.sort - b.sort);
  const images = allMedia.filter((m) => m.kind === 'image' && m.url);
  const video = allMedia.find((m) => m.kind === 'video' && m.url) ?? null;

  const mergedSpecs = mergeSafeSpecs(
    [...(raw.product_specs ?? [])].sort((a, b) => a.sort - b.sort).map(({ name, value }) => ({ name: String(name ?? ''), value: String(value ?? '') })),
    specificationRaw,
  );
  const sellingPoints = parseSellingPoints(sellingPointsRaw, raw.description, mergedSpecs);
  const inTheBox = extractInTheBox(specificationRaw, mergedSpecs);
  const certifications = extractCertifications({ certRows: certs, certTags, specs: mergedSpecs, specRaw: specificationRaw });

  return {
    id: raw.id,
    slug: raw.slug,
    title: raw.title,
    seoTitle: raw.seo_title,
    seoDescription: raw.seo_description,
    unit: raw.unit,
    moq: raw.moq,
    minPriceCents: toPlatform(ctx, raw.min_price_cents, source),
    currencyCode: ctx.currency,
    currency: currencyLabel(ctx.currency),
    categoryId: raw.category_id,
    leadDays: raw.lead_time_days,
    description: raw.description,
    sellingPoints,
    incoterm: raw.incoterm,
    hsCode: raw.hs_code,
    hsIndicative,
    packing: raw.qty_per_carton ? sanitiseSpecText(raw.qty_per_carton) : null,
    logistics: {
      productSizeMm: raw.product_size_mm ? sanitiseSpecText(raw.product_size_mm) : null,
      colourBoxMm: raw.colour_box_mm ? sanitiseSpecText(raw.colour_box_mm) : null,
      cartonSizeMm: raw.carton_size_mm ? sanitiseSpecText(raw.carton_size_mm) : null,
      qtyPerCarton: raw.qty_per_carton ? sanitiseSpecText(raw.qty_per_carton) : null,
      netWeight: raw.net_weight ? sanitiseSpecText(raw.net_weight) : null,
      grossWeight: raw.gross_weight ? sanitiseSpecText(raw.gross_weight) : null,
    },
    inTheBox,
    certifications,
    tiers,
    tags,
    verified: !!fac.data?.verified,
    factoryCode,
    factoryCountry: isoCountryName((place.data?.country as string | null) ?? 'CN') ?? 'China',
    factoryProvince: provinceName((place.data?.province as string | null) ?? null),
    factoryVideoUrl: video?.url ?? null,
    dropshipReady: !!raw.octopus_dropship,
    readyToShip: !!raw.ready_to_ship,
    poolMinPledge: raw.pool_minimum_pledge,
    specs: mergedSpecs,
    images: (images.length ? images.map((m) => ({ url: m.url, alt: m.alt })) : raw.image_url ? [{ url: raw.image_url, alt: null }] : []).slice(0, 1),
  };
}

const CUSTOMISE: Omit<CustomiseOption, 'minimum'>[] = [
  { value: 'Logo print', label: 'Logo print', description: 'Your logo printed, engraved or embossed on the product.' },
  { value: 'Retail box', label: 'Retail box', description: 'A colour box designed with your brand, barcodes and care instructions.' },
  { value: 'Custom colour', label: 'Custom colour', description: 'A colour matched to your Pantone code or physical sample.' },
  { value: 'Manual', label: 'Manual', description: 'Printed instruction leaflet or booklet in your market language.' },
  { value: 'Market certification', label: 'Market certification', description: 'Compliance testing or test reports required by your destination customs.' },
];

/** "Question | Answer" per line (content block shop.product.questions). */
export function parseQuestions(text: string | undefined): ProductQuestion[] {
  return (text ?? '')
    .split('\n')
    .map((l) => l.split('|').map((x) => x.trim()))
    .filter(([q, a]) => q && a)
    .map(([q, a]) => ({ q, a }));
}

export function summaryOf(description: string | null): string | null {
  const first = (description ?? '').trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ').trim();
  if (!first) return null;
  return first.length > 220 ? `${first.slice(0, 217).trimEnd()}…` : first;
}

export async function loadProductPage(
  slug: string,
  opts: { mode?: 'shop' | 'public'; withSimilar?: boolean } = {},
): Promise<ProductPageVM | null> {
  const mode = opts.mode ?? 'shop';
  const row = await loadProductRow(slug);
  if (!row) return null;
  const [{ categories, blocks, settings }, services, poolRes, similarRes] = await Promise.all([
    getStoreContent(),
    getServices(),
    listOpenPools({ productId: row.id, sort: 'closing', limit: 6 }).catch(() => ({ items: [], total: 0 })),
    opts.withSimilar !== false ? loadSimilarCards(row.id, row.categoryId).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
  ]);
  const u = unitNames(row.unit);
  const sample = services.sample;
  const rfq = services.rfq;
  const [, shipA, shipB] = parts(blocks, 'product.shipping', 'Shipping and customs|Quotes include Incoterm, port and lead time.|');
  const customisable = row.tags.includes('customisable');
  const samplesAvailable = samplesAvailableFor(row.tags, !!sample);
  const rules = poolSettings(settings);
  const path = categoryPath(categories, row.categoryId);
  const topCat = path[0] ?? null;
  const leafCat = path[path.length - 1] ?? null;
  const breadcrumbs =
    mode === 'public'
      ? [
          { label: 'Home', href: '/' },
          { label: 'Products', href: '/products' },
          ...path.map((c, i) => ({ label: c.name, href: `/c/${path.slice(0, i + 1).map((x) => x.slug).join('/')}` })),
          { label: row.title },
        ]
      : [
          { label: 'Shop', href: '/shop' },
          { label: 'Products', href: '/shop/products' },
          ...path.map((c) => ({ label: c.name, href: `/shop/products?category=${encodeURIComponent(c.slug)}` })),
          { label: row.title },
        ];

  const openPools: OpenPoolSummary[] = rules.enabled
    ? poolRes.items.map((p) => ({
        id: p.id,
        code: p.code,
        targetQty: p.target_qty,
        filledQty: p.filled_qty,
        minPledge: p.min_pledge,
        poolPriceCents: p.pool_price_minor ?? p.target_price_minor ?? null,
        depositPct: p.deposit_pct,
        buyers: p.buyers,
        deadlineAt: p.deadline_at,
      }))
    : [];

  const cmsQuestions = parseQuestions(blocks['shop.product.questions']);
  const questions = buildProductQuestions({
    title: row.title,
    moq: row.moq,
    unit: u.one,
    unitPlural: u.many,
    incoterm: row.incoterm ?? 'FOB',
    leadDays: row.leadDays,
    hsCode: row.hsCode,
    samplesAvailable,
    sampleCents: sample ? sample.priceCents : null,
    currency: row.currency,
    cmsQuestions,
  });

  const similar = similarRes.items;

  const validTiers = row.tiers.filter((t) => t.unitCents > 0);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: summaryOf(row.description),
    description: row.description,
    sellingPoints: row.sellingPoints,
    images: row.images.map((m, i) => ({
      src: m.url,
      alt: m.alt?.trim() || `${row.title} product photograph${i > 0 ? ` ${i + 1}` : ''}`,
      unoptimized: !isOptimizableImage(m.url),
    })),
    verified: row.verified,
    factoryCode: row.factoryCode,
    factoryCountry: row.factoryCountry || SHIPS_FROM,
    factoryProvince: row.factoryProvince,
    factoryVideoUrl: row.factoryVideoUrl,
    inTheBox: row.inTheBox,
    certifications: row.certifications,
    logistics: row.logistics,
    customisable,
    samplesAvailable,
    dropshipReady: row.dropshipReady,
    readyToShip: row.readyToShip,
    unit: u.one,
    unitPlural: u.many,
    moq: row.moq,
    leadDays: row.leadDays,
    tiers: validTiers,
    currency: row.currency,
    currencyCode: row.currencyCode,
    rfqFeeCents: rfq && rfq.priceCents > 0 ? rfq.priceCents : null,
    sampleCents: sample ? sample.priceCents : null,
    shipsFrom: row.factoryProvince ? `${row.factoryCountry} (${row.factoryProvince})` : SHIPS_FROM,
    shippingEstimate: null,
    shippingNotes: [shipA, shipB].filter(Boolean),
    incoterm: row.incoterm,
    hsCode: row.hsCode,
    hsIndicative: row.hsIndicative,
    packing: row.packing,
    specs: row.specs,
    breadcrumbs,
    categoryId: row.categoryId,
    categoryName: leafCat?.name ?? topCat?.name ?? null,
    categorySlug: leafCat?.slug ?? topCat?.slug ?? null,
    pool: openPools[0] ? { code: openPools[0].code } : null,
    poolMinPledge: row.poolMinPledge,
    openPools,
    poolRules: rules,
    customise: CUSTOMISE.map((c) => ({ ...c, minimum: customisable ? 'Minimum confirmed in your quote' : 'Available on request via RFQ' })),
    questions,
    similar,
  };
}

export async function loadSimilarCards(productId: string, categoryId: string | null) {
  'use cache';
  cacheLife({ revalidate: 300 });
  cacheTag('products', 'currency');
  const recs = await getRecommendations(productId, categoryId, 8);
  const now = Date.parse(nowIso());
  return { items: recs.filter((p) => p.id !== productId).slice(0, 6).map((p) => toSourcingCard(p, { now })) };
}

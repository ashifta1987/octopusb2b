// ODS T9 · /office/dropship (Dropship products & HS review, Part 7.6). Replaces T8 re-export.
// Same guard (requireDropshipStaff(false)), same reads, same Support (!canSeeCosts) white-label stripping, same bulkArchiveDropshipProducts action.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipStaff } from '@/lib/dropship-staff';
import { dropshipSettings } from '@/lib/dropship';
import { createClient } from '@/lib/supabase/server';
import { hiddenColumnsByIds } from '@/components/backoffice/hidden-columns';
import { bulkArchiveDropshipProducts, type PublishChecklistResult } from '@/app/office/dropship/actions';
import type { DropshipOrgOption, ReviewProductPayload } from '@/app/office/dropship/catalog-review-drawer';
import { sanitizeCatalogReviewForRole } from './_lib/dropship-core';
import { CatalogScreen, type CatalogProductRow } from './_components/catalog-screen';

export const metadata = { title: 'Dropshipping catalogue · Back office' };

type SP = { q?: string; status?: string; supplier?: string; view?: string; review?: string };

type SourcingLinkRow = {
  variant_id: string; product_id: string; supplier_product_id: string | null; sourcing_product_id: string | null;
  sourcing_sku: string | null; sourcing_title: string | null; supplier_id: string | null; supplier_code: string | null;
  supplier_name: string | null; supplier_verified: boolean; supplier_model: string | null; unit_cost_cents: number | null;
};

type ItemMasterRow = {
  id: string; hs_code: string | null; hs_code_source: string | null; hs_verified: boolean; origin_country: string | null;
  weight_g: number | null; box_l_cm: number | null; box_w_cm: number | null; box_h_cm: number | null;
  has_battery: boolean; has_liquid: boolean; has_magnet: boolean; has_powder: boolean; is_fragile: boolean; needs_data: boolean;
};

export default function OdsDropshipCatalogPage({ searchParams }: { searchParams: Promise<SP> }) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading Dropshipping catalogue…" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<SP> }) {
  const staff = await requireDropshipStaff(false);
  const sp = await searchParams;
  const sb = await createClient();

  const [
    cfg,
    prodsRes,
    varsRes,
    itemsRes,
    routesRes,
    supsRes,
    linksRes,
    wsRes,
    rateCardsRes,
    feeVerRes,
    dutyVerRes,
    orgsRes,
  ] = await Promise.all([
    dropshipSettings(),
    sb
      .from('dropship_products')
      .select('id, model_no, title, category, images, weight_g, min_order_qty, product_price_cents, source_type, fulfilment_type, visible_to_org_id, origin_country, status, needs_review, needs_review_reason, is_test, updated_at')
      .order('updated_at', { ascending: false }),
    sb.from('dropship_variants').select('id, product_id, item_id, price_adjust_cents, sort').order('sort', { ascending: true }),
    sb.from('item_master').select('id, hs_code, hs_code_source, hs_verified, origin_country, weight_g, box_l_cm, box_w_cm, box_h_cm, has_battery, has_liquid, has_magnet, has_powder, is_fragile, needs_data'),
    sb.from('dropship_routes').select('product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_shipping_cents, est_duties_cents, is_active').order('destination_country', { ascending: true }).order('shipping_method', { ascending: true }),
    staff.canSeeCosts ? sb.from('suppliers').select('id, code, legal_name, verified').is('archived_at', null).order('code') : Promise.resolve({ data: null }),
    staff.canSeeCosts ? sb.rpc('dropship_sourcing_links') : Promise.resolve({ data: null }),
    sb.from('warehouse_stock').select('item_id, on_hand_qty, reserved_qty'),
    staff.canSeeCosts ? sb.from('shipping_rate_cards').select('country, method, base_cents, per_100g_cents, step_g, volumetric_divisor, max_weight_g').eq('active', true) : Promise.resolve({ data: [] }),
    sb.from('fee_versions').select('pick_pack_first_cents, packaging_cents').eq('status', 'active').limit(1).maybeSingle(),
    sb.from('duty_rate_versions').select('id').eq('status', 'active').limit(1).maybeSingle(),
    sb.from('company_services').select('org_id').eq('service', 'dropship').eq('status', 'on'),
  ]);

  const activeDutyEntriesRes = dutyVerRes.data?.id
    ? await sb.from('duty_rate_entries').select('country, hs_prefix, duty_bp, tax_bp, de_minimis_cents, de_minimis_applies_to').eq('version_id', dutyVerRes.data.id)
    : { data: [] };

  const enabledOrgIds = (orgsRes.data ?? []).map((r) => String(r.org_id));
  const orgNamesRes = enabledOrgIds.length ? await sb.from('organizations').select('id, name').in('id', enabledOrgIds).order('name') : { data: [] };
  const dropshipOrgs: DropshipOrgOption[] = (orgNamesRes.data ?? []).map((o) => ({ id: String(o.id), name: String(o.name) }));

  const sups = (supsRes.data ?? []) as { id: string; code: string; legal_name: string; verified: boolean }[];

  const linksByProd = new Map<string, SourcingLinkRow[]>();
  for (const row of (linksRes.data ?? []) as SourcingLinkRow[]) {
    const pid = String(row.product_id);
    const list = linksByProd.get(pid) ?? [];
    list.push(row);
    linksByProd.set(pid, list);
  }

  const itemById = new Map<string, ItemMasterRow>();
  for (const im of (itemsRes.data ?? []) as ItemMasterRow[]) itemById.set(String(im.id), im);

  const wsByItem = new Map<string, { on_hand_qty: number; reserved_qty: number }>();
  for (const w of wsRes.data ?? []) {
    const prev = wsByItem.get(String(w.item_id));
    wsByItem.set(String(w.item_id), {
      on_hand_qty: (prev?.on_hand_qty ?? 0) + Number(w.on_hand_qty ?? 0),
      reserved_qty: (prev?.reserved_qty ?? 0) + Number(w.reserved_qty ?? 0),
    });
  }

  const varSupMap = staff.canSeeCosts
    ? await hiddenColumnsByIds<{ id: string; supplier_product_id: string | null }>('dropship_variants', (varsRes.data ?? []).map((v) => String(v.id)), 'supplier_product_id')
    : new Map<string, { id: string; supplier_product_id: string | null }>();

  const varsByProd = new Map<string, { id: string; item_id: string; supplier_product_id: string | null }[]>();
  for (const v of varsRes.data ?? []) {
    const pid = String(v.product_id);
    const list = varsByProd.get(pid) ?? [];
    list.push({ id: String(v.id), item_id: String(v.item_id), supplier_product_id: staff.canSeeCosts ? (varSupMap.get(String(v.id))?.supplier_product_id ?? null) : null });
    varsByProd.set(pid, list);
  }

  const routesByProd = new Map<string, { countries: Set<string>; activeCount: number; rows: { destination_country: string; shipping_method: string; incoterm: 'DDP' | 'DAP'; landed_price_cents: number; est_shipping_cents: number; est_duties_cents: number; is_active: boolean }[] }>();
  for (const r of routesRes.data ?? []) {
    const pid = String(r.product_id);
    const cur = routesByProd.get(pid) ?? { countries: new Set<string>(), activeCount: 0, rows: [] };
    const country = String(r.destination_country).trim();
    if (r.is_active) {
      cur.countries.add(country);
      cur.activeCount++;
    }
    cur.rows.push({
      destination_country: country,
      shipping_method: String(r.shipping_method),
      incoterm: (r.incoterm === 'DAP' ? 'DAP' : 'DDP') as 'DDP' | 'DAP',
      landed_price_cents: Number(r.landed_price_cents ?? 0),
      est_shipping_cents: Number(r.est_shipping_cents ?? 0),
      est_duties_cents: Number(r.est_duties_cents ?? 0),
      is_active: Boolean(r.is_active),
    });
    routesByProd.set(pid, cur);
  }

  const allProds = prodsRes.data ?? [];
  const prodMeta = new Map<string, { primaryIm: ItemMasterRow | undefined; needsHsReview: boolean; needsData: boolean; supplierPaused: boolean; flags: string[] }>();
  let hsReviewCount = 0;
  let missingDataCount = 0;
  let draftCount = 0;
  let supplierPausedCount = 0;

  for (const p of allProds) {
    const pid = String(p.id);
    const pVars = varsByProd.get(pid) ?? [];
    const ims = pVars.map((v) => itemById.get(v.item_id)).filter((x): x is ItemMasterRow => !!x);
    const primaryIm = ims[0];
    const needsHsReview = p.status !== 'archived' && (Boolean(p.needs_review) || ims.length === 0 || ims.some((im) => !im.hs_code || !im.hs_verified));
    const needsData = p.status !== 'archived' && (ims.length === 0 || ims.some((im) => Boolean(im.needs_data)) || (p.images ?? []).length === 0);
    const pLinks = linksByProd.get(pid) ?? [];
    const supplierPaused = p.status === 'active' && pLinks.some((l) => l.supplier_product_id && !l.supplier_verified);
    if (needsHsReview) hsReviewCount++;
    if (needsData) missingDataCount++;
    if (p.status === 'draft') draftCount++;
    if (supplierPaused) supplierPausedCount++;
    const flags: string[] = [];
    if (ims.some((im) => im.has_battery)) flags.push('Battery');
    if (ims.some((im) => im.has_liquid)) flags.push('Liquid');
    if (ims.some((im) => im.has_magnet)) flags.push('Magnet');
    if (ims.some((im) => im.has_powder)) flags.push('Powder');
    if (ims.some((im) => im.is_fragile)) flags.push('Fragile');
    prodMeta.set(pid, { primaryIm, needsHsReview, needsData, supplierPaused, flags });
  }

  const q = (sp.q ?? '').trim().toLowerCase();
  const statusFilter = ['draft', 'active', 'archived'].includes(sp.status ?? '') ? sp.status! : '';
  const viewChip = ['hs_review', 'missing_data', 'drafts'].includes(sp.view ?? '') ? sp.view! : '';
  const supplierFilter = staff.canSeeCosts && sp.supplier ? sp.supplier : '';

  const filtered = allProds.filter((p) => {
    const pid = String(p.id);
    const meta = prodMeta.get(pid);
    if (viewChip === 'hs_review' && !meta?.needsHsReview) return false;
    if (viewChip === 'missing_data' && !meta?.needsData) return false;
    if (viewChip === 'drafts' && p.status !== 'draft') return false;
    if (statusFilter && p.status !== statusFilter) return false;
    if (supplierFilter && !(linksByProd.get(pid) ?? []).some((l) => l.supplier_id === supplierFilter)) return false;
    if (q) {
      const match =
        String(p.title ?? '').toLowerCase().includes(q) ||
        String(p.model_no ?? '').toLowerCase().includes(q) ||
        String(p.category ?? '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const rows: CatalogProductRow[] = filtered.map((p) => {
    const id = String(p.id);
    const meta = prodMeta.get(id);
    const im = meta?.primaryIm;
    const rtInfo = routesByProd.get(id);
    const countries = rtInfo && rtInfo.countries.size > 0 ? [...rtInfo.countries].sort().join(', ') : 'None';
    const primaryLink = staff.canSeeCosts ? (linksByProd.get(id) ?? []).find((l) => l.supplier_product_id) ?? null : null;
    const stockText = p.fulfilment_type === 'fast_ship'
      ? `3PL: ${(varsByProd.get(id) ?? []).reduce((sum, v) => {
          const ws = wsByItem.get(v.item_id);
          return sum + Math.max(0, (ws?.on_hand_qty ?? 0) - (ws?.reserved_qty ?? 0));
        }, 0)} avail`
      : 'Extended';
    return {
      id,
      model_no: String(p.model_no),
      title: String(p.title),
      category: p.category ? String(p.category) : null,
      status: String(p.status),
      fulfilment_type: String(p.fulfilment_type),
      source_type: String(p.source_type),
      visible_to_org_id: p.visible_to_org_id ? String(p.visible_to_org_id) : null,
      is_test: Boolean(p.is_test),
      hs_code: im?.hs_code ? String(im.hs_code) : null,
      hs_code_source: im?.hs_code_source ? String(im.hs_code_source) : null,
      needsHsReview: Boolean(meta?.needsHsReview),
      needsData: Boolean(meta?.needsData),
      flags: meta?.flags ?? [],
      stockText,
      routeSummary: rtInfo?.activeCount ? `${rtInfo.activeCount} (${countries})` : '0 routes',
      supplierLabel: staff.canSeeCosts && primaryLink?.supplier_code ? `${primaryLink.supplier_code} · ${primaryLink.supplier_name}` : null,
      sourcingSku: staff.canSeeCosts ? (primaryLink?.sourcing_sku ?? null) : null,
      unitCostCents: staff.canSeeCosts && primaryLink?.unit_cost_cents != null ? Number(primaryLink.unit_cost_cents) : null,
    };
  });

  const selectedProd =
    filtered.find((r) => String(r.id) === sp.review) ??
    filtered.find((r) => prodMeta.get(String(r.id))?.needsHsReview) ??
    filtered[0] ??
    null;

  let reviewPayload: ReviewProductPayload | null = null;
  if (selectedProd) {
    const selId = String(selectedProd.id);
    const selMeta = prodMeta.get(selId);
    const selIm = selMeta?.primaryIm;
    const selPrimaryLink = staff.canSeeCosts ? (linksByProd.get(selId) ?? []).find((l) => l.supplier_product_id) ?? null : null;
    const { data: chkRaw } = await sb.rpc('get_dropship_publish_checklist', { p_product_id: selId });
    const checklist: PublishChecklistResult = (chkRaw as PublishChecklistResult | null) ?? { ok: false, ready: false, blockers: [], warnings: [], checks: [] };

    const rcMap = new Map<string, { base_cents: number; per_100g_cents: number; step_g: number; volumetric_divisor: number }>();
    for (const rc of rateCardsRes.data ?? []) {
      const k = `${String(rc.country).trim()}:${String(rc.method)}`;
      if (!rcMap.has(k)) {
        rcMap.set(k, { base_cents: Number(rc.base_cents), per_100g_cents: Number(rc.per_100g_cents), step_g: Number(rc.step_g || 100), volumetric_divisor: Number(rc.volumetric_divisor || 5000) });
      }
    }

    const processingCents = feeVerRes.data ? Number(feeVerRes.data.pick_pack_first_cents) + Number(feeVerRes.data.packaging_cents) : null;
    const lookupDutyEntry = (country: string, hsRaw: string | null) => {
      const digits = String(hsRaw ?? '').replace(/[^0-9]/g, '');
      const candidates = (activeDutyEntriesRes.data ?? []).filter((e) => {
        if (String(e.country).trim() !== country) return false;
        if (!e.hs_prefix) return true;
        const pref = String(e.hs_prefix).replace(/[^0-9]/g, '');
        return digits.length > 0 && digits.startsWith(pref);
      });
      if (!candidates.length) return null;
      candidates.sort((a, b) => String(b.hs_prefix ?? '').replace(/[^0-9]/g, '').length - String(a.hs_prefix ?? '').replace(/[^0-9]/g, '').length);
      return candidates[0];
    };

    const selRoutes = routesByProd.get(selId)?.rows ?? [];
    const unitPurchaseCost = staff.canSeeCosts && selPrimaryLink?.unit_cost_cents != null ? Number(selPrimaryLink.unit_cost_cents) : 0;
    const catMinBp = selectedProd.category && cfg.categoryMinMarginBp[String(selectedProd.category)] != null ? cfg.categoryMinMarginBp[String(selectedProd.category)] : cfg.minMarginBp;

    const routesSplit = selRoutes.map((rt) => {
      const rc = rcMap.get(`${rt.destination_country}:${rt.shipping_method}`);
      let billedWeightG: number | null = null;
      if (rc && selIm?.weight_g && selIm?.box_l_cm && selIm?.box_w_cm && selIm?.box_h_cm) {
        const volG = Math.ceil(((Number(selIm.box_l_cm) * Number(selIm.box_w_cm) * Number(selIm.box_h_cm)) / rc.volumetric_divisor) * 1000);
        billedWeightG = Math.ceil(Math.max(Number(selIm.weight_g), volG) / rc.step_g) * rc.step_g;
      }
      const shippingCents = rc && billedWeightG != null ? rc.base_cents + Math.round(billedWeightG / rc.step_g) * rc.per_100g_cents : null;
      const productCents = selectedProd.product_price_cents != null
        ? Number(selectedProd.product_price_cents)
        : Math.max(0, rt.landed_price_cents - rt.est_shipping_cents - rt.est_duties_cents);

      let dutiesStatus: 'known' | 'missing' | 'dap' = 'known';
      let dutiesCents: number | null = 0;
      if (rt.incoterm === 'DAP') {
        dutiesStatus = 'dap';
        dutiesCents = 0;
      } else {
        const de = lookupDutyEntry(rt.destination_country, selIm?.hs_code ?? null);
        if (!de) {
          dutiesStatus = 'missing';
          dutiesCents = null;
        } else {
          const dutyBp = Number(de.duty_bp ?? 0);
          const taxBp = Number(de.tax_bp ?? 0);
          const deMin = Number(de.de_minimis_cents ?? 0);
          const appliesTo = String(de.de_minimis_applies_to ?? 'duty');
          dutiesCents = productCents <= deMin
            ? (appliesTo === 'duty_and_tax' ? 0 : Math.round((productCents * taxBp) / 10000))
            : Math.round((productCents * (dutyBp + taxBp)) / 10000);
        }
      }

      const landedCents = processingCents != null && shippingCents != null && dutiesCents != null ? productCents + processingCents + shippingCents + dutiesCents : null;
      const ourCostCents = staff.canSeeCosts && processingCents != null && shippingCents != null ? unitPurchaseCost + processingCents + shippingCents + (dutiesCents ?? 0) : null;
      const marginPct = staff.canSeeCosts && landedCents != null && landedCents > 0 && ourCostCents != null ? ((landedCents - ourCostCents) / landedCents) * 100 : null;

      return {
        country: rt.destination_country,
        method: rt.shipping_method,
        incoterm: rt.incoterm,
        product_cents: productCents,
        processing_cents: processingCents,
        shipping_cents: shippingCents,
        duties_cents: dutiesCents,
        duties_status: dutiesStatus,
        landed_cents: landedCents,
        our_cost_cents: staff.canSeeCosts ? ourCostCents : null,
        margin_pct: staff.canSeeCosts ? marginPct : null,
        margin_below_min: marginPct != null ? marginPct * 100 < catMinBp : false,
      };
    });

    reviewPayload = sanitizeCatalogReviewForRole({
      id: selId,
      model_no: String(selectedProd.model_no),
      title: String(selectedProd.title),
      status: (selectedProd.status as 'draft' | 'active' | 'archived') ?? 'draft',
      needs_review: Boolean(selectedProd.needs_review),
      needs_review_reason: selectedProd.needs_review_reason ? String(selectedProd.needs_review_reason) : null,
      sourcing_sku: staff.canSeeCosts ? selPrimaryLink?.sourcing_sku ?? null : null,
      hs_code: selIm?.hs_code ? String(selIm.hs_code) : '',
      origin_country: selIm?.origin_country ? String(selIm.origin_country).trim() : selectedProd.origin_country ? String(selectedProd.origin_country).trim() : '',
      hs_verified: Boolean(selIm?.hs_verified),
      has_battery: Boolean(selIm?.has_battery),
      has_liquid: Boolean(selIm?.has_liquid),
      has_magnet: Boolean(selIm?.has_magnet),
      has_powder: Boolean(selIm?.has_powder),
      visible_to_org_id: selectedProd.visible_to_org_id ? String(selectedProd.visible_to_org_id) : null,
      checklist,
      routesSplit,
    }, staff.canSeeCosts);
  }

  return (
    <CatalogScreen
      canEdit={staff.canEdit}
      canSeeCosts={staff.canSeeCosts}
      isSupportOnly={staff.isSupportOnly}
      supplierPausedCount={supplierPausedCount}
      counts={{ all: allProds.length, hsReview: hsReviewCount, missingData: missingDataCount, drafts: draftCount }}
      filters={{ q: sp.q ?? '', status: statusFilter, supplier: supplierFilter, view: viewChip }}
      suppliers={staff.canSeeCosts ? sups.map((s) => ({ id: s.id, code: s.code, legal_name: s.legal_name })) : []}
      rows={rows}
      selectedReview={reviewPayload}
      orgs={dropshipOrgs}
      bulkArchiveAction={bulkArchiveDropshipProducts}
    />
  );
}

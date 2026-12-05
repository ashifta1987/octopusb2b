// 298 · /office/dropship/private-pools/[id] — one merchant's private stock pool: quote (with the approval outcome and the fee
// schedule in force), stock purchase, linking the private product, status, and on-hand stock owned by the merchant.
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import { PoolDetail, type PoolDetailData } from '../_components/pool-detail';

export const metadata = { title: 'Private stock · Back office' };

type Params = Promise<{ id: string }>;

export default function PrivatePoolDetailPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<Skeleton lines={8} label="Loading private stock…" />}>
      <Content params={params} />
    </Suspense>
  );
}

const one = <T,>(x: unknown) => ((Array.isArray(x) ? x[0] : x) as T | null | undefined) ?? null;
const num = (x: unknown) => (x == null ? null : Number(x));

async function Content({ params }: { params: Params }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const access = await requireDropshipV2Staff(false, `/office/dropship/private-pools/${id}`);
  const sb = await createClient();
  const { data: pool, error } = await sb.from('private_pools')
    // explicit columns: the draft quote (pending_quote) is not readable by signed-in users — staff read it through pp_pending_quote
    .select('id, code, merchant_id, variant_id, sourcing_product_id, status, requested_qty, wants_branding, target_market, request_note, agreed_unit_cost_cents, agreed_qty, brand_project_id, moq_pool_id, exclusive, storage_free_until, created_by, created_at, updated_at, closed_at, assigned_to, due_at, storage_free_days, storage_terms, abandonment_clause, fee_version_id, quote_note, quoted_at, quoted_by, approval_id, organizations(name), products(title, slug)')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`Could not load this private stock pool: ${error.message}`);
  if (!pool) notFound();
  const merchantId = pool.merchant_id as string;

  const [approval, fees, purchases, products, stock, people, pending] = await Promise.all([
    sb.from('approvals').select('id, status, approver, amount_cents, note, decided_at, created_at')
      .eq('ref_type', 'private_pool').eq('ref_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    sb.rpc('list_fee_versions'),
    sb.from('stock_purchases').select('id, qty, unit_cost_cents, total_cents, invoice_id, paid_at, title_transferred_at, created_at, documents(number, status)')
      .eq('private_pool_id', id).order('created_at', { ascending: false }),
    sb.from('dropship_products').select('id, title, model_no, status, dropship_variants(id, model_no, options, pool_kind)')
      .eq('visible_to_org_id', merchantId).order('created_at', { ascending: false }).limit(50),
    pool.variant_id
      ? sb.from('variant_stock').select('warehouse_code, on_hand, reserved, available, owner_kind').eq('variant_id', pool.variant_id as string).eq('owner_kind', 'merchant')
      : Promise.resolve({ data: [] as never[] }),
    sb.from('profiles').select('id, full_name').in('id', [pool.assigned_to, pool.quoted_by, pool.created_by].filter(Boolean) as string[]),
    sb.rpc('pp_pending_quote', { p_pool: id }),
  ]);
  // a quote waiting for approval: staff see (and can re-send) the draft; the merchant sees nothing until it is approved
  type Draft = { unit_cost_cents?: number; qty?: number; free_days?: number; storage_terms?: string | null; abandonment?: string; note?: string | null };
  const draft = (pending.data ?? null) as Draft | null;

  type Fee = { id: string; version: number; status: string; pick_pack_first_cents: number | null; pick_pack_extra_cents: number | null;
    packaging_cents: number | null; storage_per_cbm_day_cents: number | null; return_handling_cents: number | null; effective_from: string | null };
  const feeRows = ((fees.data ?? []) as Fee[]);
  const fee = feeRows.find((f) => f.id === pool.fee_version_id) ?? feeRows.find((f) => f.status === 'active') ?? null;
  const nameOf = new Map(((people.data ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? 'Staff']));

  const data: PoolDetailData = {
    id,
    code: pool.code as string,
    status: pool.status as string,
    merchant: one<{ name?: string }>(pool.organizations)?.name ?? 'Merchant',
    product: one<{ title?: string; slug?: string }>(pool.products)?.title ?? null,
    productSlug: one<{ title?: string; slug?: string }>(pool.products)?.slug ?? null,
    requestedQty: num(pool.requested_qty),
    wantsBranding: Boolean(pool.wants_branding),
    targetMarket: (pool.target_market as string | null) ?? null,
    requestNote: (pool.request_note as string | null) ?? null,
    agreedUnitCostCents: draft ? num(draft.unit_cost_cents) : num(pool.agreed_unit_cost_cents),
    agreedQty: draft ? num(draft.qty) : num(pool.agreed_qty),
    storageFreeDays: draft ? num(draft.free_days) : num(pool.storage_free_days),
    storageTerms: draft ? draft.storage_terms ?? null : (pool.storage_terms as string | null) ?? null,
    abandonmentClause: draft ? draft.abandonment ?? null : (pool.abandonment_clause as string | null) ?? null,
    quoteNote: draft ? draft.note ?? null : (pool.quote_note as string | null) ?? null,
    quotedAt: (pool.quoted_at as string | null) ?? null,
    quotedBy: pool.quoted_by ? nameOf.get(pool.quoted_by as string) ?? 'Staff' : null,
    storageFreeUntil: (pool.storage_free_until as string | null) ?? null,
    dueAt: (pool.due_at as string | null) ?? null,
    createdAt: pool.created_at as string,
    assignedTo: pool.assigned_to ? nameOf.get(pool.assigned_to as string) ?? 'Staff' : null,
    variantId: (pool.variant_id as string | null) ?? null,
    approval: approval.data
      ? { status: approval.data.status as string, approver: approval.data.approver as string, amountCents: num(approval.data.amount_cents), note: (approval.data.note as string | null) ?? null }
      : null,
    fee: fee
      ? {
        version: fee.version, status: fee.status, effectiveFrom: fee.effective_from,
        pickPackFirstCents: num(fee.pick_pack_first_cents), pickPackExtraCents: num(fee.pick_pack_extra_cents), packagingCents: num(fee.packaging_cents),
        storagePerCbmDayCents: num(fee.storage_per_cbm_day_cents), returnHandlingCents: num(fee.return_handling_cents),
      }
      : null,
    purchases: (purchases.data ?? []).map((p) => ({
      id: p.id as string, qty: Number(p.qty), unitCostCents: Number(p.unit_cost_cents), totalCents: Number(p.total_cents),
      invoiceNumber: one<{ number?: string }>(p.documents)?.number ?? null, invoiceStatus: one<{ status?: string }>(p.documents)?.status ?? null,
      paidAt: (p.paid_at as string | null) ?? null, titleAt: (p.title_transferred_at as string | null) ?? null,
    })),
    candidates: (products.data ?? []).flatMap((p) =>
      ((p.dropship_variants ?? []) as { id: string; model_no: string | null; options: Record<string, string> | null; pool_kind: string | null }[]).map((v) => ({
        variantId: v.id, productId: p.id as string, title: (p.title as string | null) ?? 'Untitled', productStatus: p.status as string,
        modelNo: v.model_no ?? (p.model_no as string | null) ?? '', options: v.options ? Object.values(v.options).filter(Boolean).join(' / ') : '',
        poolKind: v.pool_kind ?? 'public',
      }))),
    stock: ((stock.data ?? []) as { warehouse_code: string; on_hand: number; reserved: number; available: number }[]).map((s) => ({
      warehouse: s.warehouse_code, onHand: Number(s.on_hand), reserved: Number(s.reserved), available: Number(s.available),
    })),
  };

  return <PoolDetail data={data} canEdit={access.canEdit} />;
}

/**
 * ODS & classic `/account/pools` + `/account/pools/[id]` — pure logic and view-model helpers (unit-tested).
 * Zero server-only or React imports so both server loaders and Vitest can share them.
 */
import type { StepStatus } from '@octopus/ui/selection-logic';
import { COUNTRY_NAMES, humanize, money } from '@/lib/format';

export type RawPledgeRow = {
  id: string;
  pool_id: string;
  org_id: string;
  qty: number;
  status: string;
  deposit_minor: number;
  balance_minor: number | null;
  currency: string;
  pay_source: string;
  joined_at: string;
  paid_at: string | null;
  confirmed_at: string | null;
  withdrawn_at: string | null;
  defaulted_at: string | null;
  variant: string | null;
  max_unit_price_minor: number | null;
  rollover_next: boolean | null;
  address_id: string | null;
  order_id: string | null;
  pools: {
    code: string;
    status: string;
    deadline_at: string;
    target_qty: number;
    filled_qty: number;
    pool_price_minor: number | null;
    final_price_minor: number | null;
    balance_due_at: string | null;
    product_id: string;
    products: { title: string; slug: string; unit: string | null } | null;
  } | null;
  addresses: {
    label: string | null;
    line1: string;
    city: string | null;
    postal_code: string | null;
    country: string;
  } | null;
  orders: {
    code: string;
    total_cents: number;
    paid_cents: number;
    status: string;
  } | null;
};

export type PledgeVM = {
  id: string;
  poolId: string;
  poolCode: string;
  poolStatus: string;
  productTitle: string;
  productSlug: string;
  productUnit: string;
  qty: number;
  variant: string | null;
  variantText: string;
  maxUnitPriceMinor: number | null;
  targetPriceText: string;
  rolloverNext: boolean;
  rolloverText: string;
  addressShort: string;
  addressFull: string;
  depositMinor: number;
  balanceMinor: number | null;
  unpaidMinor: number;
  currency: string;
  paySource: string;
  paySourceText: string;
  status: string;
  statusLabel: string;
  joinedAt: string;
  paidAt: string | null;
  confirmedAt: string | null;
  withdrawnAt: string | null;
  defaultedAt: string | null;
  deadlineAt: string;
  balanceDueAt: string | null;
  targetQty: number;
  filledQty: number;
  poolPriceMinor: number | null;
  finalPriceMinor: number | null;
  orderId: string | null;
  orderCode: string | null;
  orderTotalMinor: number | null;
  orderPaidMinor: number | null;
  orderStatus: string | null;
  active: boolean;
};

export const PLEDGE_STATUS_LABEL: Record<string, string> = {
  pending: 'Deposit pending',
  paid: 'Deposit paid',
  confirmed: 'Balance paid',
  withdrawn: 'Withdrawn / refunded',
  defaulted: 'Defaulted',
};

export const ACTIVE_PLEDGE_STATUSES = ['pending', 'paid', 'confirmed', 'shipped'] as const;

export function formatVariantDisplay(variant: string | null | undefined): string {
  const v = variant?.trim();
  return v ? v : 'Not provided';
}

export function formatShortAddress(addr: RawPledgeRow['addresses']): string {
  if (!addr) return 'Not provided yet';
  const line = [addr.label || addr.line1, addr.city, addr.country].filter(Boolean).join(' · ');
  return line || 'Not provided yet';
}

export function formatFullAddress(addr: RawPledgeRow['addresses']): string {
  if (!addr) return 'Not provided yet';
  const country = COUNTRY_NAMES[addr.country] ?? addr.country;
  const parts = [addr.label, addr.line1, addr.city, addr.postal_code, country].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Not provided yet';
}

export function formatTargetPriceDisplay(minor: number | null | undefined, currency: string): string {
  return minor != null ? money(Number(minor), currency) : 'Any pooled factory tier';
}

export function formatRolloverDisplay(rollover: boolean | null | undefined): string {
  return rollover ? 'Roll into the next pool if this one misses its deadline' : 'Refund deposit if pool misses deadline';
}

export function toPledgeVM(r: RawPledgeRow): PledgeVM {
  const pool = r.pools;
  const prod = pool?.products;
  const ord = r.orders;
  const currency = (r.currency || 'USD').trim() || 'USD';
  const orderTotalMinor = ord?.total_cents != null ? Number(ord.total_cents) : null;
  const orderPaidMinor = ord?.paid_cents != null ? Number(ord.paid_cents) : null;
  const unpaidMinor = r.order_id && orderTotalMinor != null && orderPaidMinor != null ? Math.max(0, orderTotalMinor - orderPaidMinor) : 0;
  const maxUnitPriceMinor = r.max_unit_price_minor != null ? Number(r.max_unit_price_minor) : null;
  const rolloverNext = Boolean(r.rollover_next);
  const variant = r.variant?.trim() ? r.variant.trim() : null;
  return {
    id: r.id,
    poolId: r.pool_id,
    poolCode: pool?.code ?? '—',
    poolStatus: pool?.status ?? 'open',
    productTitle: prod?.title ?? 'Product',
    productSlug: prod?.slug ?? '',
    productUnit: prod?.unit ?? 'pcs',
    qty: Number(r.qty),
    variant,
    variantText: formatVariantDisplay(variant),
    maxUnitPriceMinor,
    targetPriceText: formatTargetPriceDisplay(maxUnitPriceMinor, currency),
    rolloverNext,
    rolloverText: formatRolloverDisplay(rolloverNext),
    addressShort: formatShortAddress(r.addresses),
    addressFull: formatFullAddress(r.addresses),
    depositMinor: Number(r.deposit_minor ?? 0),
    balanceMinor: r.balance_minor != null ? Number(r.balance_minor) : null,
    unpaidMinor,
    currency,
    paySource: r.pay_source,
    paySourceText: r.pay_source === 'wallet' ? 'Wallet' : 'Bank transfer',
    status: r.status,
    statusLabel: PLEDGE_STATUS_LABEL[r.status] ?? humanize(r.status),
    joinedAt: r.joined_at,
    paidAt: r.paid_at,
    confirmedAt: r.confirmed_at,
    withdrawnAt: r.withdrawn_at,
    defaultedAt: r.defaulted_at,
    deadlineAt: pool?.deadline_at ?? r.joined_at,
    balanceDueAt: pool?.balance_due_at ?? null,
    targetQty: Number(pool?.target_qty ?? 0),
    filledQty: Number(pool?.filled_qty ?? 0),
    poolPriceMinor: pool?.pool_price_minor != null ? Number(pool.pool_price_minor) : null,
    finalPriceMinor: pool?.final_price_minor != null ? Number(pool.final_price_minor) : null,
    orderId: r.order_id,
    orderCode: ord?.code ?? null,
    orderTotalMinor,
    orderPaidMinor,
    orderStatus: ord?.status ?? null,
    active: (ACTIVE_PLEDGE_STATUSES as readonly string[]).includes(r.status),
  };
}

export function filterPledges(all: PledgeVM[], filter?: string): PledgeVM[] {
  if (filter === 'active') return all.filter((r) => r.active);
  if (filter === 'closed') return all.filter((r) => !r.active);
  return all;
}

export const PLEDGE_STEPS = [
  ['pledged', 'Pledged'],
  ['deposit', 'Deposit paid'],
  ['filled', 'Pool filled'],
  ['order', 'Order confirmed'],
] as const;

export function pledgeSteps(p: PledgeVM): { id: string; label: string; status: StepStatus }[] {
  const closedBad = p.status === 'withdrawn' || p.status === 'defaulted' || p.poolStatus === 'expired' || p.poolStatus === 'cancelled';
  if (closedBad) {
    return [
      { id: 'pledged', label: 'Pledged', status: 'done' },
      { id: 'deposit', label: 'Deposit paid', status: p.paidAt ? 'done' : 'error' },
      { id: 'filled', label: 'Pool filled', status: p.orderId ? 'done' : 'error' },
      { id: 'order', label: 'Order confirmed', status: 'upcoming' },
    ];
  }
  const current =
    p.status === 'confirmed'
      ? 4
      : p.orderId || p.poolStatus !== 'open'
        ? 3
        : p.status === 'paid'
          ? 2
          : 1;
  return PLEDGE_STEPS.map(([id, label], i) => ({
    id,
    label,
    status: i < current ? 'done' : i === current ? 'current' : 'upcoming',
  }));
}

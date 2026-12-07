import type { QueueItem } from '@/lib/core/work-queue';

/**
 * Private stock pools (migrations 297 / 298): shared, pure helpers for the shop request drawer, the staff screens
 * (/office/dropship/private-pools), the merchant page (/account/dropship/private-stock) and the staff work queue.
 * No server-only imports: safe in client components and unit tests.
 */
export type PoolStatus = 'requested' | 'quoted' | 'paid' | 'in_production' | 'stocked' | 'closing' | 'closed';

/** Staff wording (short). */
export const POOL_STATUS_STAFF: Record<PoolStatus, string> = {
  requested: 'Requested',
  quoted: 'Quoted',
  paid: 'Paid',
  in_production: 'In production',
  stocked: 'In stock',
  closing: 'Closing',
  closed: 'Closed',
};

/** Merchant wording: plain words, what is happening and what they do next. */
export const POOL_STATUS_MERCHANT: Record<PoolStatus, string> = {
  requested: 'We are preparing your quote',
  quoted: 'Your quote is ready',
  paid: 'Paid — the stock is yours, we are ordering it',
  in_production: 'Being made',
  stocked: 'In our warehouse, ready to sell',
  closing: 'Closing — selling the last units',
  closed: 'Closed',
};

export type PillTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export const POOL_STATUS_TONE: Record<PoolStatus, PillTone> = {
  requested: 'warning',
  quoted: 'info',
  paid: 'info',
  in_production: 'info',
  stocked: 'success',
  closing: 'warning',
  closed: 'neutral',
};

export const poolStatusOf = (s: string | null | undefined): PoolStatus =>
  (s && s in POOL_STATUS_STAFF ? (s as PoolStatus) : 'requested');

/** The staff work-queue statuses: a new request needs a quote; a paid pool needs ordering + its private product linked. */
export const POOL_QUEUE_STATUSES: PoolStatus[] = ['requested', 'paid'];

/** "CODE: plain sentence" from a database exception → the plain sentence (or a friendly fallback for bare codes). */
export function poolError(message: string | null | undefined): string {
  const m = (message ?? '').trim();
  const hit = m.match(/^([A-Z][A-Z0-9_]+)(?::\s*([\s\S]*))?$/);
  const code = hit?.[1] ?? '';
  const rest = (hit?.[2] ?? '').trim();
  if (rest) return rest.charAt(0).toUpperCase() + rest.slice(1);
  switch (code) {
    case 'FORBIDDEN': return 'You don’t have permission to do this. Dropshipping staff who can edit do this step.';
    case 'NOT_FOUND': return 'This request was not found.';
    case 'NOT_APPROVED': return 'Private dropshipping is for companies approved for dropshipping.';
    case 'DROPSHIP_PAUSED': return 'Dropshipping is paused for your company. Contact support to reopen it.';
    case 'DROPSHIP_NOT_ENABLED': return 'Dropshipping is not switched on for your company.';
    default: return m || 'Something went wrong. Please try again.';
  }
}

/** Whole US dollars and cents typed by staff ("12", "12.5", "12.50") → cents; null when not a positive amount. */
export function dollarsToCents(v: string): number | null {
  const s = v.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return c > 0 ? c : null;
}

export type PoolQueueRow = {
  id: string; code: string; status: string; requested_qty: number | null; agreed_qty: number | null;
  wants_branding: boolean | null; approval_id: string | null; due_at: string | null; created_at: string;
  assigned_to: string | null; organizations?: unknown; products?: unknown;
};

const one = <T,>(x: unknown) => ((Array.isArray(x) ? x[0] : x) as T | null | undefined) ?? null;
const ago = (iso: string, now: number) => {
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 36e5));
  return h < 1 ? 'just now' : h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
};

/**
 * One private pool → one staff work-queue row. Same semantics as an RFQ row: due = `due_at` (late when due by the end
 * of today), age from `created_at`, service Dropshipping; `owner` is the owner-approval flag (approvals only), never set here.
 */
export function privatePoolQueueItem(r: PoolQueueRow, endOfToday: number, now = Date.now()): QueueItem {
  const status = poolStatusOf(r.status);
  const qty = r.agreed_qty ?? r.requested_qty;
  const product = one<{ title?: string }>(r.products)?.title ?? 'Private stock';
  const customer = one<{ name?: string }>(r.organizations)?.name ?? 'Customer';
  const needed = status === 'paid'
    ? 'Paid, the stock is the merchant’s. Order it, link the private product and mark it In production.'
    : r.approval_id
      ? 'Quote sent for approval (above the approval limit). Waiting for the owner or manager.'
      : `New private dropshipping request${r.wants_branding ? ' with branding' : ''}. Quote the unit cost, storage terms and abandonment clause.`;
  const due = r.due_at ?? null;
  return {
    key: `pp-${r.id}`,
    customer,
    service: 'dropship',
    ref: r.code,
    item: `Private stock · ${product}${qty ? ` · ${Number(qty).toLocaleString('en-US')} units` : ''}`,
    needed,
    due,
    dueLabel: due ? new Date(due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'No deadline',
    late: !!due && Date.parse(due) <= endOfToday,
    age: `New ${ago(r.created_at, now)}`,
    href: `/office/dropship/private-pools/${r.id}`,
    cta: status === 'paid' ? 'Link product' : 'Open request',
    primary: false,
    owner: false,
  };
}

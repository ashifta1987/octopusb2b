// ODS T9 · Pure helpers for Dropship staff screens (Part A). No React, no server imports.
import { COUNTRY_NAMES, money } from '@/lib/format';

export type PillTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export const usdOrUnknown = (cents: number | null | undefined, unknown = 'Not set'): string =>
  cents == null ? unknown : money(Number(cents), 'USD');

export const pctOrUnknown = (bp: number | null | undefined, unknown = 'Not known yet'): string =>
  bp == null ? unknown : `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;

export const countryName = (code: string | null | undefined): string => {
  if (!code) return '—';
  const c = code.trim().toUpperCase();
  return COUNTRY_NAMES[c] ?? c;
};

export function hsSourceLabel(src: string | null): string {
  if (src === 'sheet') return 'Supplier data';
  if (src === 'ai' || src === 'rule') return 'Suggested automatically';
  if (src === 'manual') return 'Staff';
  return 'Not set';
}

export function productStatusTone(status: string, needsReview: boolean): { label: string; tone: PillTone } {
  if (needsReview) return { label: 'Needs review', tone: 'warning' };
  if (status === 'active') return { label: 'Checked', tone: 'success' };
  if (status === 'archived') return { label: 'Archived', tone: 'neutral' };
  return { label: 'Draft', tone: 'neutral' };
}

export type RequestBucket = 'new' | 'quoting' | 'quoted' | 'accepted' | 'declined' | 'closed';

export const REQUEST_BUCKET_MAP: Record<string, RequestBucket> = {
  submitted: 'new',
  assigned: 'quoting',
  quoting: 'quoting',
  quoted: 'quoted',
  accepted: 'accepted',
  cancelled: 'declined',
  expired: 'closed',
  draft: 'closed',
};

export const REQUEST_BUCKET_LABEL: Record<RequestBucket, string> = {
  new: 'New',
  quoting: 'Quoting',
  quoted: 'Quoted',
  accepted: 'Accepted',
  declined: 'Declined',
  closed: 'Closed',
};

export const REQUEST_BUCKET_TONE: Record<RequestBucket, PillTone> = {
  new: 'info',
  quoting: 'warning',
  quoted: 'success',
  accepted: 'success',
  declined: 'danger',
  closed: 'neutral',
};

export function requestBucketOf(rfqStatus: string): RequestBucket {
  return REQUEST_BUCKET_MAP[rfqStatus] ?? 'closed';
}

export function waitingDuration(fromIso: string, nowMs = Date.now()): string {
  const h = Math.max(0, Math.round((nowMs - new Date(fromIso).getTime()) / 3_600_000));
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'}`;
}

export function notesFromRequestDetails(details: string | null): string | null {
  if (!details) return null;
  const lines = details
    .split('\n')
    .filter((l) => l.trim() && !/^\[Dropship product request\]|^(Category|Reference link|Expected orders\/month|Ship to|Branding requested):/.test(l));
  return lines.length ? lines.join('\n') : null;
}

export const DUTY_ENTRY_TONE: Record<string, PillTone> = {
  confirmed: 'success',
  verify: 'warning',
  needs_data: 'danger',
};

export const DUTY_ENTRY_LABEL: Record<string, string> = {
  confirmed: 'Confirmed',
  verify: 'Verify',
  needs_data: 'Needs data',
};

export const FEE_STATUS_TONE: Record<string, PillTone> = {
  active: 'success',
  pending_approval: 'warning',
  withdrawn: 'neutral',
  rejected: 'danger',
  superseded: 'neutral',
};

export const FEE_STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  pending_approval: 'Waiting for approval',
  withdrawn: 'Withdrawn',
  rejected: 'Rejected',
  superseded: 'Replaced',
};

export const MARKUP_STATUS_TONE: Record<string, { label: string; tone: PillTone }> = {
  approved: { label: 'Approved', tone: 'success' },
  seeded: { label: 'Owner decision', tone: 'info' },
  rejected: { label: 'Rejected', tone: 'danger' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

export function merchantStatusBadge(dropshipStatus: 'on' | 'paused' | 'off', walletCashCents: number): { label: string; tone: PillTone } {
  if (dropshipStatus === 'paused') return { label: 'Paused', tone: 'warning' };
  if (dropshipStatus === 'off') return { label: 'Closed', tone: 'danger' };
  if (walletCashCents < 2000) return { label: 'Low wallet', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

export function problemSla(dueIso: string | null, nowMs = Date.now()): { text: string; tone: PillTone } {
  if (!dueIso) return { text: '—', tone: 'neutral' };
  const h = Math.round((new Date(dueIso).getTime() - nowMs) / 36e5);
  if (h < 0) return { text: `Late by ${-h} h`, tone: 'danger' };
  if (h < 24) return { text: `${h} h left`, tone: h < 4 ? 'warning' : 'success' };
  return { text: `${Math.round(h / 24)} days left`, tone: 'success' };
}

/** White-label strip helper: removes staff-only sourcing fields when !canSeeCosts. */
export function sanitizeCatalogReviewForRole<T extends {
  sourcing_sku: string | null;
  routesSplit: { our_cost_cents: number | null; margin_pct: number | null }[];
}>(payload: T, canSeeCosts: boolean): T {
  if (canSeeCosts) return payload;
  return {
    ...payload,
    sourcing_sku: null,
    routesSplit: payload.routesSplit.map((r) => ({
      ...r,
      our_cost_cents: null,
      margin_pct: null,
    })),
  };
}

export function dsToneFromLegacy(tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral'): PillTone {
  if (tone === 'ok') return 'success';
  if (tone === 'warn') return 'warning';
  if (tone === 'bad') return 'danger';
  return tone;
}

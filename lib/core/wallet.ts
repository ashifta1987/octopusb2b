import 'server-only';
import { createAdminClient } from '@/lib/supabase/server';

/**
 * ADDON-41 shared wallet operations (server only). Money moves only through these, on top of the double-entry ledger:
 * hold → capture | release, refund after capture. Each call is idempotent on its reference and audited in the database.
 * The database functions are callable by the service role only; callers check the user's rights first.
 */
export type Service = 'sourcing' | 'dropship' | 'warehouse' | 'brand';

export class WalletError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

function fail(e: { message: string }): never {
  const code = e.message.split(':')[0].trim();
  throw new WalletError(code, code === 'INSUFFICIENT_FUNDS' ? 'Not enough in the wallet.' : e.message);
}

export async function placeHold(input: { orgId: string; amountCents: number; service: Service; refType: string; refId: string; expiresAt?: Date }) {
  const { data, error } = await createAdminClient().rpc('place_hold', {
    p_org: input.orgId, p_amount_cents: input.amountCents, p_service: input.service, p_ref_type: input.refType, p_ref_id: input.refId,
    p_expires_at: input.expiresAt?.toISOString() ?? null,
  });
  if (error) fail(error);
  return data as string;
}

export async function captureHold(holdId: string, opts: { stream?: string; amountCents?: number } = {}) {
  const { error } = await createAdminClient().rpc('capture_hold', { p_hold: holdId, p_stream: opts.stream ?? null, p_amount_cents: opts.amountCents ?? null });
  if (error) fail(error);
}

export async function releaseHold(holdId: string, reason?: string) {
  const { error } = await createAdminClient().rpc('release_hold', { p_hold: holdId, p_reason: reason ?? null, p_expired: false });
  if (error) fail(error);
}

export async function refund(holdId: string, amountCents: number, reason: string, idempotencyKey: string) {
  const { error } = await createAdminClient().rpc('refund_capture', { p_hold: holdId, p_amount_cents: amountCents, p_reason: reason, p_idem: idempotencyKey });
  if (error) fail(error);
}

export async function expireHolds() {
  const { data, error } = await createAdminClient().rpc('expire_holds');
  if (error) fail(error);
  return Number(data ?? 0);
}

/** Multi-currency hold reservation (PV2-B migration 323). */
export async function reserveWalletHold(input: {
  orgId: string;
  amountMinor: number;
  currency: string;
  service: Service;
  refType: string;
  refId: string;
  expiresAt?: Date;
  billableEventId?: string;
}) {
  const { data, error } = await createAdminClient().rpc('reserve_wallet_hold', {
    p_org: input.orgId,
    p_amount_minor: input.amountMinor,
    p_currency: input.currency,
    p_service: input.service,
    p_ref_type: input.refType,
    p_ref_id: input.refId,
    p_expires_at: input.expiresAt?.toISOString() ?? null,
    p_billable_event_id: input.billableEventId ?? null,
  });
  if (error) fail(error);
  return data as Record<string, unknown>;
}

/** Exact-once full or partial hold capture (PV2-B migration 323). */
export async function captureWalletHold(holdId: string, opts: { stream?: string; amountMinor?: number } = {}) {
  const { data, error } = await createAdminClient().rpc('capture_wallet_hold', {
    p_hold: holdId,
    p_stream: opts.stream ?? null,
    p_amount_minor: opts.amountMinor ?? null,
  });
  if (error) fail(error);
  return data as Record<string, unknown>;
}

/** Release any unused open holds for a cancelled reference (PV2-B migration 323). */
export async function cancelWalletHolds(input: {
  orgId: string;
  service: Service;
  refType: string;
  refId: string;
  reason?: string;
}) {
  const { data, error } = await createAdminClient().rpc('cancel_wallet_holds', {
    p_org: input.orgId,
    p_service: input.service,
    p_ref_type: input.refType,
    p_ref_id: input.refId,
    p_reason: input.reason ?? 'cancelled',
  });
  if (error) fail(error);
  return Number(data ?? 0);
}

/** Charge a billable event with duplicate detection & failed_charges recording (PV2-B migration 323). */
export async function chargeBillableEvent(input: {
  eventKey: string;
  orgId: string;
  currency: string;
  serviceCode: string;
  amountMinor: number | null;
  mode?: 'explicit' | 'autopay';
  refType?: string;
  refId?: string;
  memo?: string;
  kind?: string;
  stream?: string;
  divisionId?: string;
}) {
  const { data, error } = await createAdminClient().rpc('wallet_charge_billable_event', {
    p_event_key: input.eventKey,
    p_org: input.orgId,
    p_currency: input.currency,
    p_service_code: input.serviceCode,
    p_amount_minor: input.amountMinor,
    p_mode: input.mode ?? 'explicit',
    p_ref_type: input.refType ?? null,
    p_ref_id: input.refId ?? null,
    p_memo: input.memo ?? null,
    p_kind: input.kind ?? 'usage',
    p_stream: input.stream ?? null,
    p_division_id: input.divisionId ?? null,
  });
  if (error) fail(error);
  return data as Record<string, unknown>;
}

/** Refund a billable event with duplicate/over-refund surfacing (PV2-B migration 323). */
export async function refundBillableEvent(input: {
  eventKey: string;
  amountMinor: number;
  refundKey?: string;
  reason?: string;
}) {
  const { data, error } = await createAdminClient().rpc('refund_wallet_billable_event', {
    p_event_key: input.eventKey,
    p_amount_minor: input.amountMinor,
    p_refund_key: input.refundKey ?? null,
    p_reason: input.reason ?? null,
  });
  if (error) fail(error);
  return data as Record<string, unknown>;
}

/** Run read-only daily wallet & subledger reconciliation (PV2-B migration 323). */
export async function runDailyWalletReconciliation(source: 'cron' | 'manual' = 'manual') {
  const { data, error } = await createAdminClient().rpc('run_daily_wallet_reconciliation', {
    p_trigger_source: source,
  });
  if (error) fail(error);
  return data as Record<string, unknown>;
}


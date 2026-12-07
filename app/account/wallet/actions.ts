'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth';
import { mapDbError } from '@/lib/format';
import { parseOptionalLimitMinor } from '@/lib/core/wallet-helpers';
import type { ActionResult } from '@/components/account/data';

const Transfer = z.object({
  amountCents: z.number().int().min(100, 'Minimum transfer is 1.00').max(100_000_000, 'For transfers above 1,000,000 please contact your account manager'),
  slipPath: z.string().min(10).max(300),
  bankRef: z.string().trim().max(80).optional(),
});

async function sendBankTransfer(
  rpcName: 'submit_bank_transfer' | 'submit_dropship_bank_transfer',
  input: { amountCents: number; slipPath: string; bankRef?: string },
  paths: string[],
): Promise<ActionResult> {
  const p = Transfer.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Check the form' };
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!p.data.slipPath.startsWith(`${s.org.id}/`)) return { ok: false, error: mapDbError({ message: 'SLIP_REQUIRED' }) };
  const sb = await createClient();
  const { error } = await sb.rpc(rpcName, { p_amount_cents: p.data.amountCents, p_slip_path: p.data.slipPath, p_bank_ref: p.data.bankRef || null });
  if (error) return { ok: false, error: mapDbError(error) };
  for (const path of paths) revalidatePath(path);
  return { ok: true };
}

/** ADDON-41 rule 5: wallet top-ups are bank transfers. The customer uploads the slip; finance confirms in Admin. */
export async function submitTransfer(input: { amountCents: number; slipPath: string; bankRef?: string }): Promise<ActionResult> {
  return sendBankTransfer('submit_bank_transfer', input, ['/account/wallet', '/account']);
}

/** Dropship wallet top-up: same bank transfer flow, DB-enforced KYC verification before submission. */
export async function submitDropshipTransfer(input: { amountCents: number; slipPath: string; bankRef?: string }): Promise<ActionResult> {
  return sendBankTransfer('submit_dropship_bank_transfer', input, ['/account/dropship/wallet', '/account/wallet', '/account']);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function revalidateWalletPaths() {
  revalidatePath('/account/wallet');
  revalidatePath('/account/dropship/wallet');
  revalidatePath('/account/ledger');
  revalidatePath('/account/invoices');
  revalidatePath('/account');
}

export async function createMandateAction(input: {
  serviceCode: string;
  currency: string;
  termsVersion: string;
  acceptedTerms: boolean;
  perTransactionLimit?: string;
  periodLimit?: string;
  period?: string;
  expiresAt?: string;
  storeConnectionId?: string;
  approvedPriceVersion?: string;
}): Promise<ActionResult<{ id?: string }>> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!input.acceptedTerms) return { ok: false, error: mapDbError({ message: 'TERMS_ACCEPTANCE_REQUIRED' }) };
  const svc = input.serviceCode.trim();
  const cur = input.currency.trim().toUpperCase();
  const terms = input.termsVersion.trim();
  if (!svc) return { ok: false, error: 'Choose a service.' };
  if (cur !== 'USD' && cur !== 'CNY') return { ok: false, error: 'Unsupported currency.' };
  if (!terms) return { ok: false, error: 'A published terms version is required.' };

  const perTx = parseOptionalLimitMinor(input.perTransactionLimit);
  if (!perTx.ok) return { ok: false, error: perTx.error };
  const perPeriod = parseOptionalLimitMinor(input.periodLimit);
  if (!perPeriod.ok) return { ok: false, error: perPeriod.error };

  const periodClean = input.period?.trim().toLowerCase() || null;
  if (perPeriod.minor != null && !['daily', 'weekly', 'monthly'].includes(periodClean ?? '')) {
    return { ok: false, error: 'Select daily, weekly, or monthly when setting a period limit.' };
  }

  let expiresIso: string | null = null;
  if (input.expiresAt?.trim()) {
    const dt = new Date(input.expiresAt.trim());
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
      return { ok: false, error: 'Expiry date must be in the future.' };
    }
    expiresIso = dt.toISOString();
  }

  const storeConnId = input.storeConnectionId?.trim() || null;
  if (storeConnId && !UUID_RE.test(storeConnId)) {
    return { ok: false, error: 'Invalid store connection.' };
  }

  const sb = await createClient();
  const { data, error } = await sb.rpc('create_mandate', {
    p_service_code: svc,
    p_currency: cur,
    p_terms_version: terms,
    p_accepted_terms: true,
    p_per_transaction_limit_minor: perTx.minor,
    p_period_limit_minor: perPeriod.minor,
    p_period: perPeriod.minor != null ? periodClean : null,
    p_expires_at: expiresIso,
    p_store_connection_id: storeConnId,
    p_approved_price_version: input.approvedPriceVersion?.trim() || null,
    p_org_id: s.org.id,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidateWalletPaths();
  const res = data as { id?: string } | null;
  return { ok: true, data: { id: res?.id } };
}

export async function revokeMandateAction(mandateId: string, reason?: string): Promise<ActionResult> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!UUID_RE.test(mandateId)) return { ok: false, error: 'Mandate not found.' };
  const sb = await createClient();
  const { error } = await sb.rpc('revoke_mandate', {
    p_mandate_id: mandateId,
    p_reason: reason?.trim().slice(0, 500) || null,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidateWalletPaths();
  return { ok: true };
}

export async function setLowBalanceAlertAction(input: {
  currency: string;
  thresholdMajor: string;
  disable?: boolean;
}): Promise<ActionResult> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  const cur = input.currency.trim().toUpperCase();
  if (cur !== 'USD' && cur !== 'CNY') return { ok: false, error: 'Unsupported currency.' };

  let minor: number | null = null;
  if (!input.disable) {
    const parsed = parseOptionalLimitMinor(input.thresholdMajor);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    minor = parsed.minor;
  }

  const sb = await createClient();
  const { error } = await sb.rpc('set_wallet_low_balance_threshold', {
    p_currency: cur,
    p_threshold_minor: minor,
    p_org_id: s.org.id,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidateWalletPaths();
  return { ok: true };
}

export async function retryFailedChargeAction(
  failedChargeId: string,
  asExplicit = true,
): Promise<ActionResult<{ retried?: boolean; code?: string }>> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!UUID_RE.test(failedChargeId)) return { ok: false, error: 'Failed charge not found.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('retry_failed_charge', {
    p_failed_charge_id: failedChargeId,
    p_as_explicit: asExplicit,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  const res = data as { ok?: boolean; code?: string; message?: string } | null;
  revalidateWalletPaths();
  if (res && res.ok === false) {
    return {
      ok: false,
      error: mapDbError({ message: res.code ? `${res.code}: ${res.message ?? ''}` : (res.message ?? 'Payment failed') }),
    };
  }
  return { ok: true, data: { retried: true } };
}

export async function withdrawPledgeHoldAction(pledgeId: string): Promise<ActionResult> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!UUID_RE.test(pledgeId)) return { ok: false, error: 'Pledge not found.' };
  const sb = await createClient();
  const { error } = await sb.rpc('withdraw_pledge', { p_pledge: pledgeId });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidateWalletPaths();
  revalidatePath('/account/pools');
  return { ok: true };
}

export async function disputeEscrowHoldAction(holdId: string, reason: string): Promise<ActionResult> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return { ok: false, error: mapDbError({ message: 'NO_ORG' }) };
  if (!UUID_RE.test(holdId)) return { ok: false, error: 'Hold not found.' };
  const clean = reason.trim();
  if (clean.length < 3) return { ok: false, error: 'Enter a brief reason (at least 3 characters).' };
  const sb = await createClient();
  const { error } = await sb.rpc('open_escrow_dispute', { p_hold_id: holdId, p_reason: clean.slice(0, 1000) });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidateWalletPaths();
  revalidatePath('/account/orders');
  return { ok: true };
}

'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { can, getSession } from '@/lib/auth';
import { mapDbError } from '@/lib/format';
import { fail, ok, type Result } from '@/components/backoffice/server-utils';
import { isTransferReason, OTHER_TEXT_MAX } from '@/lib/core/transfer-reason';
import { markStaffApprovalExecuted, requestStaffApproval, staffApprovalReady } from '@/lib/office/approvals';
import { runTwoPersonPayment } from '@/app/ods/office/accounts/invoices/_lib/invoice-core';

/** ADDON-41 41-B staff actions. Every change goes through a database function that checks the right and writes the audit row. */
const dollars = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.round(n * 100) : null; };
const pct = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? '').trim()); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const err = (e: { message?: string } | null) => fail(mapDbError(e));

async function staff() {
  const s = await getSession();
  if (!s?.isStaff || s.aal !== 'aal2') return null;
  return s;
}

export async function decideApproval(id: string, decision: 'approved' | 'declined', note: string): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const sb = await createClient();
  const { error } = await sb.rpc('decide_approval', { p_id: id, p_decision: decision, p_note: note.trim() || null });
  if (error) return err(error);
  revalidatePath('/admin'); revalidatePath('/admin/approvals');
  return ok(undefined, decision === 'approved' ? 'Approved' : 'Declined');
}

export async function saveManagerLimits(fd: FormData): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const manager = String(fd.get('manager') ?? '');
  const amount = dollars(fd.get('max_amount'));
  const margin = pct(fd.get('min_margin'));
  if (!z.string().uuid().safeParse(manager).success) return fail('Choose an account manager.');
  if (amount == null || amount < 0) return fail('Enter the amount limit in US dollars.');
  if (margin == null || margin < 0 || margin > 100) return fail('Enter a minimum margin between 0 and 100 %.');
  const sb = await createClient();
  const { error } = await sb.rpc('set_manager_limits', { p_manager: manager, p_max_amount_cents: amount, p_min_margin_pct: margin });
  if (error) return err(error);
  revalidatePath('/admin/approvals'); revalidatePath('/admin');
  return ok(undefined, 'Limits saved');
}

export async function saveCustomerLimits(orgId: string, fd: FormData): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const order = dollars(fd.get('max_order')); const month = dollars(fd.get('max_month')); const margin = pct(fd.get('min_margin'));
  if (margin != null && (margin < 0 || margin > 100)) return fail('Enter a minimum margin between 0 and 100 %.');
  const sb = await createClient();
  const { error } = await sb.rpc('set_customer_limits', { p_org: orgId, p_max_order_cents: order, p_max_month_cents: month, p_min_margin_pct: margin });
  if (error) return err(error);
  revalidatePath(`/admin/customers/${orgId}`);
  return ok(undefined, 'Customer limits saved');
}

export async function setService(orgId: string, fd: FormData): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const service = String(fd.get('service') ?? '');
  const rawStatus = String(fd.get('status') ?? '');
  const status = service === 'dropship' && rawStatus === 'trial' ? 'on' : rawStatus;
  const plan = String(fd.get('plan') ?? '').trim() || null;
  if (!['sourcing', 'dropship', 'warehouse', 'brand'].includes(service) || !['off', 'trial', 'on', 'paused'].includes(status)) return fail('Choose a service and a status.');
  const sb = await createClient();
  const { error } = await sb.rpc('set_company_service', { p_org: orgId, p_service: service, p_status: status, p_plan: plan });
  if (error) return err(error);
  revalidatePath(`/admin/customers/${orgId}`);
  return ok(undefined, 'Service updated');
}

export async function saveCustomerDropshipMarkets(orgId: string, fd: FormData): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const raw = String(fd.get('countries') ?? '');
  const countries = raw
    .split(/[\s,]+/)
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  const lock = fd.get('locked_by_staff') === 'on' || fd.get('locked_by_staff') === 'true';
  if (!countries.length || countries.some((c) => !/^[A-Z]{2}$/.test(c))) {
    return fail('Enter at least one 2-letter ISO country code (e.g. AE, GB).');
  }
  const sb = await createClient();
  const { error } = await sb.rpc('set_dropship_markets', {
    p_countries: [...new Set(countries)],
    p_org_id: orgId,
    p_lock: lock,
  });
  if (error) return err(error);
  revalidatePath(`/admin/customers/${orgId}`);
  return ok(undefined, lock ? 'Selling countries saved and locked' : 'Selling countries saved');
}

export async function assignManager(orgId: string, fd: FormData): Promise<Result> {
  const s = await staff();
  if (!s) return fail('Please sign in again.');
  const staffUser = String(fd.get('manager') ?? '');
  if (!z.string().uuid().safeParse(staffUser).success) return fail('Choose an account manager.');
  const sb = await createClient();
  const { error } = await sb.rpc('reassign_account_manager', { p_org: orgId, p_staff: staffUser, p_reason: 'Assigned in Admin › Customers' });
  if (error) return err(error);
  revalidatePath(`/admin/customers/${orgId}`); revalidatePath('/admin');
  return ok(undefined, 'Account manager assigned');
}

export async function confirmTransfer(id: string, fd: FormData): Promise<Result> {
  const s = await staff();
  if (!s) return fail('Please sign in again.');
  if (!can(s, 'wallet', 'approve')) return fail('You do not have permission to do this.');
  const received = dollars(fd.get('received'));
  const bankRef = String(fd.get('bank_ref') ?? '').trim();
  const note = String(fd.get('note') ?? '').trim();                 // internal note: staff only
  const reason = String(fd.get('reason') ?? '').trim();             // shown to the customer (migration 202)
  const reasonText = String(fd.get('reason_text') ?? '').trim();
  const claimed = Number(fd.get('claimed') ?? 0);
  if (received == null || received <= 0) return fail('Enter the amount that actually arrived, in US dollars.');
  if (!bankRef) return fail('Enter the bank reference from the statement.');
  const differs = received !== claimed;
  if (differs && !isTransferReason(reason)) return fail('The amount received differs from the claim: choose the reason shown to the customer.');
  if (differs && reason === 'other' && !reasonText) return fail('For "Other", type the short text the customer sees.');
  if (differs && reason === 'other' && reasonText.length > OTHER_TEXT_MAX) return fail(`Keep the text for the customer to ${OTHER_TEXT_MAX} characters.`);
  const sb = await createClient();
  const { data: fresh } = await sb.rpc('mfa_fresh');
  if (fresh === false) return fail(mapDbError({ message: 'STEP_UP_REQUIRED' }));
  const { data: topup } = await sb.from('wallet_topups').select('id, org_id, currency, reference, status').eq('id', id).maybeSingle();
  if (!topup || topup.status !== 'pending') return fail('This transfer is no longer waiting.');
  const currency = String(topup.currency ?? 'USD').trim() || 'USD';
  const outcome = await runTwoPersonPayment({
    ready: () => staffApprovalReady({ kind: 'payment', refType: 'wallet_topup', refId: id, amountMinor: received }),
    request: () => requestStaffApproval({
      kind: 'payment', amountMinor: received, currency, refType: 'wallet_topup', refId: id, orgId: topup.org_id as string | null,
      reason: `Confirm bank transfer ${topup.reference ?? ''} · bank reference ${bankRef}`.replace(/\s+/g, ' '),
      details: { topup_id: id, reference: topup.reference, claimed_minor: claimed, received_minor: received, bank_ref: bankRef },
    }),
    execute: async () => {
      const { error } = await sb.rpc('confirm_bank_transfer', {
        p_topup: id, p_amount_received_cents: received, p_bank_ref: bankRef, p_note: note || null,
        p_reason: differs ? reason : null, p_reason_text: differs && reason === 'other' ? reasonText : null,
      });
      return error ? { ok: false, error: mapDbError(error) } : { ok: true, message: 'Confirmed. The wallet is credited and a receipt was issued.' };
    },
    markExecuted: (a) => markStaffApprovalExecuted(a),
  });
  revalidatePath('/admin/finance/transfers'); revalidatePath('/admin');
  if (outcome.kind === 'saved') return ok(undefined, outcome.message);
  return fail(outcome.message);
}

export async function rejectTransfer(id: string, reason: string): Promise<Result> {
  if (!(await staff())) return fail('Please sign in again.');
  const sb = await createClient();
  const { error } = await sb.rpc('reject_bank_transfer', { p_topup: id, p_reason: reason });
  if (error) return err(error);
  revalidatePath('/admin/finance/transfers'); revalidatePath('/admin');
  return ok(undefined, 'Rejected. The customer sees the reason.');
}


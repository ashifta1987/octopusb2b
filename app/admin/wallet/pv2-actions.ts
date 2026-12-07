'use server';

import { revalidatePath } from 'next/cache';
import { can } from '@/lib/auth';
import { guard, fail, failAt, ok, requireFresh, type Result } from '@/components/admin/server';
import { parsePositiveAmountMinor } from '@/lib/core/wallet-helpers';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function revalidateWalletFinancePaths() {
  revalidatePath('/admin/wallet');
  revalidatePath('/admin/finance');
  revalidatePath('/admin/finance/holds');
  revalidatePath('/admin/finance/receivables');
  revalidatePath('/admin/finance/transfers');
  revalidatePath('/admin/finance/credit');
  revalidatePath('/admin/finance/saas');
  revalidatePath('/admin/finance/cost-centres');
  revalidatePath('/account/wallet');
  revalidatePath('/account/dropship/wallet');
  revalidatePath('/account/ledger');
  revalidatePath('/account/invoices');
}

export async function toggleNewDebitsEnabledAction(enabled: boolean, reason: string): Promise<Result> {
  const g = await guard('wallet', 'view');
  if ('error' in g) return g.error;
  if (!g.s.isAdmin) return fail('FORBIDDEN');

  const cleanReason = reason.trim();
  if (cleanReason.length < 3) {
    return fail('Enter a reason of at least 3 characters.');
  }

  const stale = await requireFresh(g.sb, '/admin/wallet');
  if (stale) return stale;

  const { error } = await g.sb.rpc('admin_set_new_debits_enabled', {
    p_enabled: enabled,
    p_reason: cleanReason,
  });
  if (error) return failAt(error, '/admin/wallet');

  revalidateWalletFinancePaths();
  return ok(enabled ? 'New debits resumed' : 'Emergency stop enabled — new debits paused');
}

export async function runDailyWalletReconciliationAction(): Promise<Result> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;

  const { data, error } = await g.sb.rpc('run_daily_wallet_reconciliation', { p_trigger_source: 'manual' });
  if (error) return fail(error);

  const res = data as { status?: string; discrepancy_count?: number; skipped?: boolean; reason?: string } | null;
  revalidatePath('/admin/wallet');
  revalidatePath('/admin/finance/receivables');

  if (res?.skipped) return fail(`Reconciliation skipped: ${res.reason ?? 'already running'}`);
  const count = Number(res?.discrepancy_count ?? 0);
  return ok(
    count === 0
      ? 'Daily reconciliation completed: 0 discrepancies found'
      : `Daily reconciliation completed: ${count} discrepancy(ies) found`,
  );
}

export async function detectWalletDuplicatesAction(): Promise<Result> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;

  const { data, error } = await g.sb.rpc('detect_wallet_duplicates');
  if (error) return fail(error);

  const count = Number((data as { duplicates_surfaced?: number } | null)?.duplicates_surfaced ?? 0);
  revalidatePath('/admin/wallet');
  return ok(`Duplicate scan completed: ${count} issue(s) surfaced`);
}

export async function retryFinanceFailedChargeAction(failedChargeId: string): Promise<Result> {
  const g = await guard('finance', 'approve');
  if ('error' in g) return g.error;
  if (!UUID_RE.test(failedChargeId)) return fail('NOT_FOUND');

  const stale = await requireFresh(g.sb, '/admin/wallet');
  if (stale) return stale;

  const { data, error } = await g.sb.rpc('retry_failed_charge', {
    p_failed_charge_id: failedChargeId,
    p_as_explicit: false,
  });
  if (error) return failAt(error, '/admin/wallet');

  const res = data as { ok?: boolean; code?: string; message?: string } | null;
  revalidateWalletFinancePaths();
  if (res && res.ok === false) {
    return fail(res.code ? `${res.code}: ${res.message ?? ''}` : (res.message ?? 'Retry failed'));
  }
  return ok('Failed charge retried and settled');
}

export async function requestWalletAdjustmentAction(input: {
  orgId: string;
  currency: string;
  direction: 'credit' | 'debit';
  amountMajor: string;
  reason: string;
}): Promise<Result> {
  const g = await guard('wallet', 'view');
  if ('error' in g) return g.error;
  const allowed =
    g.s.isAdmin ||
    can(g.s, 'finance', 'create') ||
    can(g.s, 'finance', 'edit') ||
    can(g.s, 'finance', 'approve');
  if (!allowed) return fail('FORBIDDEN');

  if (!UUID_RE.test(input.orgId)) return fail('Choose a customer organization.');
  const cur = input.currency.trim().toUpperCase();
  if (cur !== 'USD' && cur !== 'CNY') return fail('Choose USD or CNY.');
  if (input.direction !== 'credit' && input.direction !== 'debit') return fail('Choose credit or debit.');
  const parsed = parsePositiveAmountMinor(input.amountMajor);
  if (!parsed.ok) return fail(parsed.error);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 1000) {
    return fail('Reason must be between 5 and 1000 characters.');
  }

  const stale = await requireFresh(g.sb, '/admin/wallet');
  if (stale) return stale;

  const { data, error } = await g.sb.rpc('request_wallet_adjustment', {
    p_org: input.orgId,
    p_amount_minor: parsed.minor,
    p_currency: cur,
    p_direction: input.direction,
    p_reason: reason,
  });
  if (error) return failAt(error, '/admin/wallet');

  const res = data as { code?: string; old_balance_minor?: number } | null;
  revalidateWalletFinancePaths();
  return ok(
    `Adjustment ${res?.code ?? ''} requested (current balance ${(Number(res?.old_balance_minor ?? 0) / 100).toFixed(2)} ${cur}). Awaiting independent Finance/Admin approval.`,
  );
}

export async function decideWalletAdjustmentAction(input: {
  adjustmentId: string;
  approve: boolean;
  note?: string;
}): Promise<Result> {
  const g = await guard('finance', 'approve');
  if ('error' in g) return g.error;
  if (!UUID_RE.test(input.adjustmentId)) return fail('NOT_FOUND');

  const note = input.note?.trim() || null;
  if (!input.approve && (!note || note.length < 3)) {
    return fail('Provide a rejection note of at least 3 characters.');
  }

  const stale = await requireFresh(g.sb, '/admin/wallet');
  if (stale) return stale;

  const { data, error } = await g.sb.rpc('decide_wallet_adjustment', {
    p_adjustment_id: input.adjustmentId,
    p_approve: input.approve,
    p_note: note,
  });
  if (error) return failAt(error, '/admin/wallet');

  const res = data as {
    code?: string;
    status?: string;
    currency?: string;
    old_balance_minor?: number | null;
    new_balance_minor?: number | null;
  } | null;
  revalidateWalletFinancePaths();

  if (!input.approve) {
    return ok(`Adjustment ${res?.code ?? ''} rejected.`);
  }
  const cur = res?.currency ?? '';
  const before = res?.old_balance_minor != null ? `${(Number(res.old_balance_minor) / 100).toFixed(2)} ${cur}` : '—';
  const after = res?.new_balance_minor != null ? `${(Number(res.new_balance_minor) / 100).toFixed(2)} ${cur}` : '—';
  return ok(`Adjustment ${res?.code ?? ''} approved & executed (balance: ${before} → ${after}).`);
}

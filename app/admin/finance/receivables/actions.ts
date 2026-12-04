'use server';

import { revalidatePath } from 'next/cache';
import { can, requireStaff } from '@/lib/auth';
import { createAdminClient, createClient } from '@/lib/supabase/server';

export async function runPaymentReconciliationAction(): Promise<{
  ok: boolean;
  checked?: number;
  alertsRaised?: number;
  error?: string;
}> {
  await requireStaff('finance', 'view', '/admin/finance/receivables');
  const sb = await createClient();
  const { data, error } = await sb.rpc('run_payment_reconciliation');
  if (error) return { ok: false, error: error.message };
  revalidatePath('/admin/finance/receivables');
  const res = data as { checked?: number; alerts_raised?: number };
  return {
    ok: true,
    checked: Number(res?.checked ?? 0),
    alertsRaised: Number(res?.alerts_raised ?? 0),
  };
}

export async function runCreditAndSaasOverdueCheckAction(): Promise<{
  ok: boolean;
  remindersSent?: number;
  orgsBlocked?: number;
  saasSuspended?: number;
  expiredPledges?: number;
  error?: string;
}> {
  const s = await requireStaff('finance', 'view', '/admin/finance/receivables');
  // This job blocks customers and suspends SaaS accounts, so viewing finance is not enough: it needs finance approve or edit.
  if (!can(s, 'finance', 'approve') && !can(s, 'finance', 'edit')) {
    return { ok: false, error: 'You need Finance approve or edit permission to run the overdue check.' };
  }
  // Migration 277 revokes this system job from signed-in users; staff run it through the service role after the check above.
  const sb = createAdminClient();
  const { data, error } = await sb.rpc('run_credit_and_saas_overdue_check');
  // Record who ran it, when (created_at) and what it did — including a failed run. Same service-role connection as the
  // job (bypasses RLS, so the row is not filtered). A failed audit write is never silent: it is logged and shown to staff.
  const { error: auditError } = await sb.from('audit_log').insert({
    actor_id: s.userId,
    action: 'finance.overdue_check_run',
    entity: 'finance',
    entity_id: null,
    details: error ? { ok: false, error: error.message } : { ok: true, result: data },
  });
  if (auditError) {
    console.error('finance.overdue_check_run audit write failed', auditError.message);
  }
  if (error) return { ok: false, error: error.message };
  if (auditError) {
    revalidatePath('/admin/finance/receivables');
    revalidatePath('/admin/finance/credit');
    return { ok: false, error: `The overdue check ran, but its audit record could not be saved: ${auditError.message}` };
  }
  revalidatePath('/admin/finance/receivables');
  revalidatePath('/admin/finance/credit');
  const res = data as {
    reminders_sent?: number;
    orgs_overdue_blocked?: number;
    saas_suspended?: number;
    expired_pledges?: number;
  };
  return {
    ok: true,
    remindersSent: Number(res?.reminders_sent ?? 0),
    orgsBlocked: Number(res?.orgs_overdue_blocked ?? 0),
    saasSuspended: Number(res?.saas_suspended ?? 0),
    expiredPledges: Number(res?.expired_pledges ?? 0),
  };
}

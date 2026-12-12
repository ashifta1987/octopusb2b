'use server';
import { revalidatePath } from 'next/cache';
import { getSession, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { EntryResult, EntryValues } from '../_shared/new-entry-drawer';

const PAGE = '/office/accounts/periods';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;

/** Migration 398 not applied yet — say so plainly instead of leaking a Postgres error. */
const notInstalled = (raw: string) =>
  /does not exist|could not find the function|schema cache/i.test(raw)
    ? { ok: false as const, error: 'Accounting periods are not switched on yet on this database — migration 398 has not been applied.' }
    : null;

type Guard = { ok: true; sb: Awaited<ReturnType<typeof createClient>> } | { ok: false; denied: EntryResult };

async function guard(): Promise<Guard> {
  const s = await getSession();
  if (!s) return { ok: false, denied: { ok: false, error: 'Please sign in again.' } };
  if (!s.isStaff || s.aal !== 'aal2') return { ok: false, denied: { ok: false, error: 'Only Octopus staff signed in with their 2-step code can do this.' } };
  if (!can(s, 'finance', 'approve')) return { ok: false, denied: { ok: false, error: 'Opening and closing periods needs the Finance approve permission.' } };
  return { ok: true, sb: await createClient() };
}

export async function openPeriodAction(values: EntryValues): Promise<EntryResult> {
  const g = await guard();
  if (!g.ok) return g.denied;
  const entity = String(values.entity ?? '').trim();
  const label = String(values.label ?? '').trim();
  const from = String(values.starts_on ?? '').trim();
  const to = String(values.ends_on ?? '').trim();
  if (!UUID.test(entity)) return { ok: false, error: 'Choose the legal entity this period belongs to.' };
  if (label.length < 2) return { ok: false, error: 'Name the period (for example “Dec 2026”).' };
  if (!DATE.test(from) || !DATE.test(to)) return { ok: false, error: 'Enter both dates.' };
  if (to < from) return { ok: false, error: 'The end date cannot be before the start date.' };

  const { error } = await g.sb.rpc('open_accounting_period', { p_entity: entity, p_label: label, p_starts_on: from, p_ends_on: to });
  if (error) {
    const raw = error.message ?? '';
    const ni = notInstalled(raw);
    if (ni) return ni;
    if (raw.includes('PERIOD_OVERLAPS')) return { ok: false, error: 'This entity already has a period covering those dates.' };
    if (raw.includes('FORBIDDEN')) return { ok: false, error: 'Only Finance approvers can open a period.' };
    return { ok: false, error: 'We couldn’t open the period.' };
  }
  revalidatePath(PAGE);
  return { ok: true, message: `Period ${label} opened` };
}

export async function closePeriodAction(periodId: string): Promise<EntryResult> {
  const g = await guard();
  if (!g.ok) return g.denied;
  if (!UUID.test(String(periodId ?? ''))) return { ok: false, error: 'Period not found.' };
  const { error } = await g.sb.rpc('close_accounting_period', { p_period: periodId });
  if (error) {
    const raw = error.message ?? '';
    const ni = notInstalled(raw);
    if (ni) return ni;
    if (raw.includes('PERIOD_ALREADY_CLOSED')) return { ok: false, error: 'That period is already closed.' };
    return { ok: false, error: 'We couldn’t close the period.' };
  }
  revalidatePath(PAGE);
  return { ok: true, message: 'Period closed. Nothing can be posted into it until it is reopened.' };
}

export async function reopenPeriodAction(values: EntryValues): Promise<EntryResult> {
  const g = await guard();
  if (!g.ok) return g.denied;
  const id = String(values.period_id ?? '').trim();
  const reason = String(values.reason ?? '').trim();
  if (!UUID.test(id)) return { ok: false, error: 'Period not found.' };
  if (reason.length < 5) return { ok: false, error: 'Say why this period is being reopened (5 characters or more).' };
  const { error } = await g.sb.rpc('reopen_accounting_period', { p_period: id, p_reason: reason });
  if (error) {
    const raw = error.message ?? '';
    const ni = notInstalled(raw);
    if (ni) return ni;
    if (raw.includes('PERIOD_NOT_CLOSED')) return { ok: false, error: 'That period is not closed.' };
    return { ok: false, error: 'We couldn’t reopen the period.' };
  }
  revalidatePath(PAGE);
  return { ok: true, message: 'Period reopened. The reason is on the audit trail.' };
}

'use server';
import { revalidatePath } from 'next/cache';
import { getSession, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { MAX_JOURNAL_LINES, journalPayload, validateJournal, type ManualJournalInput, type ManualJournalOutcome } from './_lib/manual-journal-core';

const PAGE = '/office/accounts/ledger';

/**
 * "New journal entry" drawer → Post entry. Goes through office_post_manual_journal (migration 397), the one narrow
 * door for a hand-written journal: it requires finance:approve, checks one side per line and writes an audit row,
 * then hands the entries to post_journal, which refuses anything that does not balance within each currency.
 * post_journal itself stays private — nothing here can post to the ledger any other way.
 */
export async function postManualJournalAction(input: ManualJournalInput): Promise<ManualJournalOutcome> {
  const s = await getSession();
  if (!s) return { kind: 'error', message: 'Please sign in again.' };
  if (!s.isStaff || s.aal !== 'aal2') return { kind: 'error', message: 'Only Octopus staff signed in with their 2-step code can do this.' };
  if (!can(s, 'finance', 'approve')) return { kind: 'error', message: 'Posting a journal by hand needs the Finance approve permission.' };

  if (!s.isAdmin) return { kind: 'error', message: 'Only an administrator can post directly.' };
  if (!input?.division) return { kind: 'error', message: 'Choose a division before posting.' };
  const clean: ManualJournalInput = {
    memo: String(input?.memo ?? '').trim(),
    reference: String(input?.reference ?? '').trim(),
    lines: Array.isArray(input?.lines)
      ? input.lines.slice(0, MAX_JOURNAL_LINES).map((l) => ({ accountId: String(l?.accountId ?? ''), debit: String(l?.debit ?? ''), credit: String(l?.credit ?? '') }))
      : [],
  };

  const sb = await createClient();
  // The account's currency decides which side of the balance a line falls on, so it is read here rather than trusted
  // from the browser.
  const ids = [...new Set(clean.lines.map((l) => l.accountId.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))];
  const { data: accounts } = ids.length ? await sb.from('ledger_accounts').select('id, currency').in('id', ids) : { data: [] };
  const currency = new Map((accounts ?? []).map((a) => [a.id as string, String(a.currency ?? 'USD').trim()]));
  if (ids.some((id) => !currency.has(id))) return { kind: 'error', message: 'One of the accounts no longer exists. Reload the page and try again.' };

  const errs = validateJournal(clean, (id) => currency.get(id));
  const first = errs.memo ?? errs.reference ?? errs.form ?? Object.values(errs.lines)[0];
  if (first) return { kind: 'error', message: first };

  const { data: journalId, error } = await sb.rpc('office_post_manual_journal', { p_memo: clean.memo, p_entries: journalPayload(clean.lines).map(l => ({ ...l, division: input.division })), p_ref: clean.reference || null });
  if (error || !journalId) {
    const raw = String(error?.message ?? '');
    if (raw.includes('FORBIDDEN')) return { kind: 'error', message: 'Posting a journal by hand needs the Finance approve permission.' };
    if (raw.includes('LEDGER_UNBALANCED')) return { kind: 'error', message: 'Debits and credits must match in every currency. Nothing was posted.' };
    if (raw.includes('UNKNOWN_ACCOUNT')) return { kind: 'error', message: 'One of the accounts no longer exists. Reload the page and try again.' };
    if (raw.includes('BAD_LINE')) return { kind: 'error', message: 'Each line takes a debit or a credit, never both, and never a negative figure.' };
    if (raw.includes('NEEDS_TWO_LINES')) return { kind: 'error', message: 'A journal needs at least two lines.' };
    if (/permission denied for function|does not exist/i.test(raw)) return { kind: 'error', message: 'Manual journals are not switched on yet on this database — migration 397 has not been applied.' };
    return { kind: 'error', message: 'We couldn’t post the entry. Nothing was saved — please try again.' };
  }

  const { data: j } = await sb.from('journals').select('number').eq('id', journalId as string).maybeSingle();
  revalidatePath(PAGE);
  revalidatePath('/admin/finance');
  return { kind: 'saved', id: journalId as string, number: (j?.number as string | null) ?? null, message: j?.number ? `Journal ${j.number} posted` : 'Journal posted' };
}

// ODS T9 · Back Office › Accounts › Ledger — "New journal entry" (manual journal).
// Pure helpers only (no I/O), shared by the drawer and the server action. The database checks all of this again:
// office_post_manual_journal (migration 397) requires finance:approve and one side per line, and post_journal itself
// raises LEDGER_UNBALANCED unless debits equal credits within each currency.

export type JournalLine = { accountId: string; debit: string; credit: string };
export type ManualJournalInput = { division?: string; memo: string; reference: string; lines: JournalLine[] };
export type ManualJournalErrors = { memo?: string; reference?: string; form?: string; lines: Record<number, string> };

export type ManualJournalOutcome =
  | { kind: 'saved'; id: string; number: string | null; message: string }
  | { kind: 'error'; message: string };

export const MAX_JOURNAL_LINES = 40;
export const EMPTY_JOURNAL_LINE: JournalLine = { accountId: '', debit: '', credit: '' };
export const emptyJournal = (): ManualJournalInput => ({ memo: '', reference: '', lines: [{ ...EMPTY_JOURNAL_LINE }, { ...EMPTY_JOURNAL_LINE }] });

/** A row counts once it names an account or carries a figure; a wholly blank row is ignored. */
export const journalLineUsed = (l: JournalLine) => Boolean(l.accountId.trim() || l.debit.trim() || l.credit.trim());

const num = (raw: string) => Number(String(raw ?? '').replace(/,/g, '').trim());
const minor = (raw: string) => (String(raw ?? '').trim() === '' ? 0 : Math.round(num(raw) * 100));

/** Debit and credit of one line in minor units. NaN when a figure is not a number. */
export function lineSides(l: JournalLine): { debit: number; credit: number } {
  return { debit: minor(l.debit), credit: minor(l.credit) };
}

/** Totals per currency, so the drawer can show what is still out before anything is sent. */
export function totalsByCurrency(lines: JournalLine[], currencyOf: (accountId: string) => string | undefined): Record<string, { debit: number; credit: number }> {
  const out: Record<string, { debit: number; credit: number }> = {};
  for (const l of lines) {
    if (!journalLineUsed(l)) continue;
    const cur = currencyOf(l.accountId) ?? 'USD';
    const { debit, credit } = lineSides(l);
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) continue;
    out[cur] ??= { debit: 0, credit: 0 };
    out[cur].debit += debit;
    out[cur].credit += credit;
  }
  return out;
}

/** Currencies that do not balance, with how far out they are (credit − debit). Empty = ready to post. */
export function outOfBalance(totals: Record<string, { debit: number; credit: number }>): { currency: string; by: number }[] {
  return Object.entries(totals)
    .filter(([, t]) => t.debit !== t.credit)
    .map(([currency, t]) => ({ currency, by: t.credit - t.debit }));
}

export function validateJournal(input: ManualJournalInput, currencyOf: (accountId: string) => string | undefined): ManualJournalErrors {
  const e: ManualJournalErrors = { lines: {} };
  const memo = input.memo.trim();
  if (memo.length < 3) e.memo = 'Say what this entry is for (3 characters or more).';
  else if (memo.length > 200) e.memo = 'Use 200 characters or fewer.';
  if (input.reference.trim().length > 80) e.reference = 'Use 80 characters or fewer.';

  const used = input.lines.filter(journalLineUsed);
  if (used.length < 2) e.form = 'A journal needs at least two lines: what is debited and what is credited.';
  if (input.lines.length > MAX_JOURNAL_LINES) e.form = `Use ${MAX_JOURNAL_LINES} lines or fewer.`;

  input.lines.forEach((l, i) => {
    if (!journalLineUsed(l)) return;
    if (!l.accountId.trim()) {
      e.lines[i] = 'Choose the account.';
      return;
    }
    const { debit, credit } = lineSides(l);
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) e.lines[i] = 'Enter a figure.';
    else if (debit < 0 || credit < 0) e.lines[i] = 'Figures cannot be negative.';
    else if (debit > 0 && credit > 0) e.lines[i] = 'One side per line: a debit or a credit, not both.';
    else if (debit === 0 && credit === 0) e.lines[i] = 'Enter a debit or a credit.';
  });

  if (!e.form && Object.keys(e.lines).length === 0) {
    const off = outOfBalance(totalsByCurrency(input.lines, currencyOf));
    if (off.length) {
      const say = off.map((o) => `${o.currency} is out by ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(o.by) / 100)}`).join(', ');
      e.form = `Debits and credits must match in every currency — ${say}.`;
    }
  }
  return e;
}

export const hasJournalErrors = (e: ManualJournalErrors) => Boolean(e.memo || e.reference || e.form || Object.keys(e.lines).length);

/** The p_entries payload: one object per row in use, in the shape post_journal reads. */
export function journalPayload(lines: JournalLine[]) {
  return lines.filter(journalLineUsed).map((l) => {
    const { debit, credit } = lineSides(l);
    return { account: l.accountId.trim(), debit, credit };
  });
}

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyJournal,
  hasJournalErrors,
  journalLineUsed,
  journalPayload,
  lineSides,
  outOfBalance,
  totalsByCurrency,
  validateJournal,
  type ManualJournalInput,
} from '../../app/ods/office/accounts/ledger/_lib/manual-journal-core';

const USD = '11111111-1111-1111-1111-111111111111';
const USD2 = '22222222-2222-2222-2222-222222222222';
const CNY = '33333333-3333-3333-3333-333333333333';
const currencyOf = (id: string) => ({ [USD]: 'USD', [USD2]: 'USD', [CNY]: 'CNY' })[id];

const balanced = (over: Partial<ManualJournalInput> = {}): ManualJournalInput => ({
  ...emptyJournal(),
  memo: 'Opening balance · bank account',
  lines: [
    { accountId: USD, debit: '1000.00', credit: '' },
    { accountId: USD2, debit: '', credit: '1000.00' },
  ],
  ...over,
});

describe('line sides', () => {
  it('reads one side per line in minor units, blank meaning nothing', () => {
    expect(lineSides({ accountId: USD, debit: '12.34', credit: '' })).toEqual({ debit: 1234, credit: 0 });
    expect(lineSides({ accountId: USD, debit: '', credit: '1,000' })).toEqual({ debit: 0, credit: 100_000 });
  });

  it('counts a row once it names an account or carries a figure', () => {
    expect(journalLineUsed({ accountId: '', debit: '', credit: '' })).toBe(false);
    expect(journalLineUsed({ accountId: USD, debit: '', credit: '' })).toBe(true);
    expect(journalLineUsed({ accountId: '', debit: '5', credit: '' })).toBe(true);
  });
});

describe('balancing', () => {
  it('totals each currency separately', () => {
    const totals = totalsByCurrency(
      [
        { accountId: USD, debit: '100', credit: '' },
        { accountId: USD2, debit: '', credit: '100' },
        { accountId: CNY, debit: '700', credit: '' },
      ],
      currencyOf,
    );
    expect(totals).toEqual({ USD: { debit: 10_000, credit: 10_000 }, CNY: { debit: 70_000, credit: 0 } });
  });

  it('reports only the currencies that are out, and by how much', () => {
    expect(outOfBalance({ USD: { debit: 10_000, credit: 10_000 } })).toEqual([]);
    expect(outOfBalance({ USD: { debit: 10_000, credit: 9_000 } })).toEqual([{ currency: 'USD', by: -1_000 }]);
  });

  it('does not let one currency cover another', () => {
    // 100 USD debit against 700 CNY credit nets to zero only if you ignore currency — it must still fail
    const e = validateJournal(balanced({ lines: [{ accountId: USD, debit: '100', credit: '' }, { accountId: CNY, debit: '', credit: '700' }] }), currencyOf);
    expect(e.form).toMatch(/every currency/i);
  });
});

describe('validateJournal', () => {
  it('passes a balanced two-line entry', () => {
    expect(hasJournalErrors(validateJournal(balanced(), currencyOf))).toBe(false);
  });

  it('needs a memo and at least two lines', () => {
    expect(validateJournal(balanced({ memo: 'ab' }), currencyOf).memo).toBeTruthy();
    expect(validateJournal(balanced({ lines: [{ accountId: USD, debit: '10', credit: '' }] }), currencyOf).form).toBeTruthy();
  });

  it('refuses a line with both sides, a negative figure, or no account', () => {
    expect(validateJournal(balanced({ lines: [{ accountId: USD, debit: '10', credit: '10' }, { accountId: USD2, debit: '', credit: '10' }] }), currencyOf).lines[0]).toMatch(/one side/i);
    expect(validateJournal(balanced({ lines: [{ accountId: USD, debit: '-10', credit: '' }, { accountId: USD2, debit: '', credit: '-10' }] }), currencyOf).lines[0]).toMatch(/negative/i);
    expect(validateJournal(balanced({ lines: [{ accountId: '', debit: '10', credit: '' }, { accountId: USD2, debit: '', credit: '10' }] }), currencyOf).lines[0]).toMatch(/account/i);
  });

  it('refuses an unbalanced entry and says how far out it is', () => {
    const e = validateJournal(balanced({ lines: [{ accountId: USD, debit: '1000', credit: '' }, { accountId: USD2, debit: '', credit: '900' }] }), currencyOf);
    expect(e.form).toContain('100.00');
  });
});

describe('payload for post_journal', () => {
  it('sends account, debit and credit per row in use', () => {
    expect(journalPayload(balanced().lines)).toEqual([
      { account: USD, debit: 100_000, credit: 0 },
      { account: USD2, debit: 0, credit: 100_000 },
    ]);
  });
});

describe('static guards', () => {
  const root = join(__dirname, '..', '..');
  const read = (p: string) => readFileSync(join(root, p), 'utf8');

  it('posting goes through the wrapper RPC behind finance:approve, never post_journal or a table write', () => {
    const src = read('app/ods/office/accounts/ledger/actions.ts');
    expect(src).toContain("can(s, 'finance', 'approve')");
    expect(src).toContain("rpc('office_post_manual_journal'");
    expect(src).not.toContain("rpc('post_journal'");
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });

  it('migration 20261213010000 grants the wrapper and leaves post_journal private', () => {
    const sql = read('supabase/migrations/20261213010000_manual_journal.sql');
    expect(sql).toContain('grant execute on function public.office_post_manual_journal(text, jsonb, text) to authenticated');
    expect(sql).toContain("can('finance', 'approve')");
    expect(sql).not.toMatch(/grant execute on function public\.post_journal/);
    // additive only: no RLS policy or existing object altered
    expect(sql).not.toMatch(/drop (table|policy)|alter policy/i);
  });
});

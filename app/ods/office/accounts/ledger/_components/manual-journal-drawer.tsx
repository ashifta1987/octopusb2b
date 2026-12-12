'use client';

import { useMemo, useState, useTransition } from 'react';
import { Plus, Save, Trash2, X } from 'lucide-react';
import { Button, IconButton, Kbd } from '@octopus/ui/components/button';
import { Drawer } from '@octopus/ui/components/drawer';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Money } from '@octopus/ui/components/money';
import { cx } from '@octopus/ui/cx';
import { currencyPrefix } from '../../_shared/accounts-core';
import {
  EMPTY_JOURNAL_LINE,
  MAX_JOURNAL_LINES,
  emptyJournal,
  hasJournalErrors,
  journalLineUsed,
  outOfBalance,
  totalsByCurrency,
  validateJournal,
  type ManualJournalErrors,
  type ManualJournalInput,
  type ManualJournalOutcome,
} from '../_lib/manual-journal-core';

export type JournalAccountOption = { id: string; label: string; kind: string; currency: string };

export type ManualJournalDrawerProps = {
  accounts: JournalAccountOption[];
  onClose: () => void;
  onSave: (input: ManualJournalInput) => Promise<ManualJournalOutcome>;
  onSaved?: () => void;
  /** fixtures */
  initial?: Partial<ManualJournalInput>;
};

function Note({ tone, children }: { tone: 'danger' | 'success' | 'info' | 'warning'; children: React.ReactNode }) {
  const t = {
    danger: 'border-ods-danger/30 bg-ods-danger-tint text-ods-danger',
    success: 'border-ods-success/30 bg-ods-success-tint text-ods-success',
    info: 'border-ods-blue/30 bg-ods-info-tint text-ods-info',
    warning: 'border-ods-warning/30 bg-ods-warning-tint text-ods-warning',
  }[tone];
  return (
    <div role="status" className={cx('rounded-ods-control border px-3 py-2 text-ods-small font-medium', t)}>
      {children}
    </div>
  );
}

const fig = (minor: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(minor) / 100);

/**
 * ODS T9 · Accounts › Ledger — "New journal entry". A hand-written double-entry journal for the corrections and
 * openings no automatic path covers. Debits and credits must match within each currency; the running difference is
 * shown as you type, and the database refuses an unbalanced journal even if this screen were bypassed.
 */
export function ManualJournalDrawer({ accounts, onClose, onSave, onSaved, initial }: ManualJournalDrawerProps) {
  const [form, setForm] = useState<ManualJournalInput>({ ...emptyJournal(), ...initial });
  const [touched, setTouched] = useState(false);
  const [outcome, setOutcome] = useState<ManualJournalOutcome | null>(null);
  const [pending, start] = useTransition();
  const saved = outcome?.kind === 'saved';

  const currencyOf = useMemo(() => {
    const m = new Map(accounts.map((a) => [a.id, a.currency]));
    return (id: string) => m.get(id);
  }, [accounts]);

  const errs: ManualJournalErrors = useMemo(() => validateJournal(form, currencyOf), [form, currencyOf]);
  const show = touched ? errs : { lines: {} as Record<number, string> };
  const totals = totalsByCurrency(form.lines, currencyOf);
  const off = outOfBalance(totals);
  const dirty = !saved && (form.memo !== '' || form.lines.some(journalLineUsed));

  const set = (patch: Partial<ManualJournalInput>) => {
    setForm((f) => ({ ...f, ...patch }));
    setOutcome(null);
  };
  const setLine = (i: number, patch: Partial<ManualJournalInput['lines'][number]>) => {
    setForm((f) => ({ ...f, lines: f.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
    setOutcome(null);
  };
  const addLine = () => setForm((f) => (f.lines.length >= MAX_JOURNAL_LINES ? f : { ...f, lines: [...f.lines, { ...EMPTY_JOURNAL_LINE }] }));
  const removeLine = (i: number) => setForm((f) => ({ ...f, lines: f.lines.length <= 2 ? f.lines.map((l, n) => (n === i ? { ...EMPTY_JOURNAL_LINE } : l)) : f.lines.filter((_, n) => n !== i) }));

  const save = () => {
    setTouched(true);
    if (saved || pending || hasJournalErrors(errs)) return;
    start(async () => {
      const r = await onSave(form);
      setOutcome(r);
      if (r.kind === 'saved') onSaved?.();
    });
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width={460}
      data-testid="manual-journal-drawer"
      title="New journal entry"
      description="A hand-written double-entry journal. Debits and credits must match."
      dirty={dirty}
      onSave={save}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            intent="success"
            appearance="solid"
            iconStart={Save}
            onClick={save}
            loading={pending}
            loadingText="Posting…"
            disabled={saved}
            disabledReason={saved ? 'This entry is posted.' : undefined}
            data-testid="post-journal"
          >
            Post entry
          </Button>
          <Button variant="secondary" intent="secondary" appearance="outline" iconStart={X} onClick={onClose}>
            {saved ? 'Close' : 'Cancel'}
          </Button>
          <span className="ms-auto hidden items-center gap-1 text-ods-small text-ods-slate ods-tablet:inline-flex">
            Post <Kbd>Ctrl</Kbd> <Kbd>S</Kbd> · Close <Kbd>Esc</Kbd>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pt-2">
        <Note tone="warning">A journal posted here goes straight to the ledger and cannot be deleted — a mistake is corrected with a second, reversing entry.</Note>

        <Field label="What this entry is for" required hint="Shown as the journal memo on every line." error={show.memo}>
          <Input value={form.memo} onChange={(e) => set({ memo: e.target.value })} maxLength={200} placeholder="e.g. Opening balance · bank account" disabled={saved} />
        </Field>

        <Field label="Division" required>
          <select className="w-full rounded border p-2" required disabled={saved} value={form.division ?? ''} onChange={e=>set({division:e.target.value})}>
            <option value="">Choose division</option>
            <option value="DS">Dropshipping</option><option value="MMB">Make My Brand</option>
            <option value="SRC">Product Sourcing</option><option value="POOL">MOQ Pools</option>
            <option value="TK">Turnkey Projects</option><option value="3PL">3PL &amp; Shipping</option>
          </select>
        </Field>
        <Field label="Your reference" optional error={show.reference}>
          <Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} maxLength={80} placeholder="e.g. JV-2026-12" disabled={saved} />
        </Field>

        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-1 text-ods-small font-semibold text-ods-navy">Lines</legend>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {form.lines.map((l, i) => (
              <li key={i} className="rounded-ods-control border border-ods-line p-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <Field label={`Line ${i + 1} account`} error={show.lines[i]}>
                      <Select value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })} placeholder="Choose an account…" disabled={saved}>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.label} · {a.currency}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <IconButton icon={Trash2} label={`Clear line ${i + 1}`} intent="secondary" tooltipSide="start" onClick={() => removeLine(i)} disabled={saved} />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Field label="Debit">
                    <Input value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value, credit: e.target.value.trim() ? '' : l.credit })} inputMode="decimal" className="font-mono" placeholder="0.00" disabled={saved} />
                  </Field>
                  <Field label="Credit">
                    <Input value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value, debit: e.target.value.trim() ? '' : l.debit })} inputMode="decimal" className="font-mono" placeholder="0.00" disabled={saved} />
                  </Field>
                </div>
              </li>
            ))}
          </ul>
          <Button
            variant="ghost"
            intent="secondary"
            appearance="ghost"
            size="sm"
            iconStart={Plus}
            onClick={addLine}
            disabled={saved || form.lines.length >= MAX_JOURNAL_LINES}
            disabledReason={form.lines.length >= MAX_JOURNAL_LINES ? `Up to ${MAX_JOURNAL_LINES} lines.` : undefined}
            className="mt-2"
          >
            Add line
          </Button>
        </fieldset>

        <div className="border-t border-ods-line pt-2" data-testid="journal-totals">
          {Object.entries(totals).length === 0 ? (
            <p className="m-0 text-ods-small text-ods-slate">Choose accounts and enter the figures to see the totals.</p>
          ) : (
            Object.entries(totals).map(([cur, t]) => (
              <div key={cur} className="flex items-baseline justify-between gap-2 text-ods-small">
                <span className="text-ods-slate">{cur} debits / credits</span>
                <span className={cx('font-mono font-semibold', t.debit === t.credit ? 'text-ods-navy' : 'text-ods-warning')}>
                  <Money amount={t.debit / 100} currency={currencyPrefix(cur)} /> / <Money amount={t.credit / 100} currency={currencyPrefix(cur)} />
                </span>
              </div>
            ))
          )}
        </div>

        {off.length ? (
          <Note tone="warning">
            Not balanced yet — {off.map((o) => `${o.currency} out by ${fig(o.by)}`).join(', ')}. {off.some((o) => o.by > 0) ? 'There are more credits than debits.' : 'There are more debits than credits.'}
          </Note>
        ) : Object.keys(totals).length ? (
          <Note tone="info">Balanced. Ready to post.</Note>
        ) : null}

        {touched && errs.form && !off.length ? <Note tone="danger">{errs.form}</Note> : null}
        {outcome?.kind === 'error' ? <Note tone="danger">{outcome.message}</Note> : null}
        {outcome?.kind === 'saved' ? <Note tone="success">{outcome.message}. It is now in the ledger.</Note> : null}
      </div>
    </Drawer>
  );
}

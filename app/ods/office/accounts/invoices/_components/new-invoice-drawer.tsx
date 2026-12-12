'use client';

import { useMemo, useState, useTransition } from 'react';
import { Plus, Save, Trash2, X } from 'lucide-react';
import { Button, IconButton, Kbd } from '@octopus/ui/components/button';
import { Drawer } from '@octopus/ui/components/drawer';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Money } from '@octopus/ui/components/money';
import { cx } from '@octopus/ui/cx';
import {
  EMPTY_LINE,
  INVOICE_CURRENCIES,
  INVOICE_SERVICES,
  MAX_LINES,
  emptyInvoice,
  hasErrors,
  lineMinor,
  lineUsed,
  subtotalMinor,
  validateInvoice,
  type NewInvoiceErrors,
  type NewInvoiceInput,
  type NewInvoiceOutcome,
} from '../_lib/new-invoice-core';

export type InvoiceCustomer = { id: string; name: string; country: string | null };

export type NewInvoiceDrawerProps = {
  customers: InvoiceCustomer[];
  onClose: () => void;
  onSave: (input: NewInvoiceInput) => Promise<NewInvoiceOutcome>;
  /** after the invoice is issued (refresh the list) */
  onSaved?: () => void;
  /** fixtures */
  initial?: Partial<NewInvoiceInput>;
};

const currencyPrefix = (c: string) => ({ USD: 'US$', CNY: 'CN¥', HKD: 'HK$' } as Record<string, string>)[c] ?? c;

function Note({ tone, children }: { tone: 'danger' | 'success' | 'info'; children: React.ReactNode }) {
  const t = {
    danger: 'border-ods-danger/30 bg-ods-danger-tint text-ods-danger',
    success: 'border-ods-success/30 bg-ods-success-tint text-ods-success',
    info: 'border-ods-blue/30 bg-ods-info-tint text-ods-info',
  }[tone];
  return (
    <div role="status" className={cx('rounded-ods-control border px-3 py-2 text-ods-small font-medium', t)}>
      {children}
    </div>
  );
}

/**
 * ODS T9 · Back Office › Accounts › Invoices — "New invoice". Issues a manual service proforma through
 * createInvoiceAction → RPC issue_service_proforma: no order and no quote needed, for service fees, storage, handling
 * and anything else billed outside an order. The RPC adds the document number, the VAT line where the legal entity
 * charges it, and the receivable journal.
 */
export function NewInvoiceDrawer({ customers, onClose, onSave, onSaved, initial }: NewInvoiceDrawerProps) {
  const [form, setForm] = useState<NewInvoiceInput>({ ...emptyInvoice(), ...initial });
  const [touched, setTouched] = useState(false);
  const [outcome, setOutcome] = useState<NewInvoiceOutcome | null>(null);
  const [pending, start] = useTransition();
  const saved = outcome?.kind === 'saved';

  const errs: NewInvoiceErrors = useMemo(() => validateInvoice(form), [form]);
  const show = touched ? errs : { lines: {} as Record<number, string> };
  const subtotal = subtotalMinor(form.lines);
  const dirty = !saved && (form.orgId !== '' || form.title !== '' || form.lines.some(lineUsed));

  const set = (patch: Partial<NewInvoiceInput>) => {
    setForm((f) => ({ ...f, ...patch }));
    setOutcome(null);
  };
  const setLine = (i: number, patch: Partial<NewInvoiceInput['lines'][number]>) => {
    setForm((f) => ({ ...f, lines: f.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
    setOutcome(null);
  };
  const addLine = () => setForm((f) => (f.lines.length >= MAX_LINES ? f : { ...f, lines: [...f.lines, { ...EMPTY_LINE }] }));
  const removeLine = (i: number) => setForm((f) => ({ ...f, lines: f.lines.length === 1 ? [{ ...EMPTY_LINE }] : f.lines.filter((_, n) => n !== i) }));

  const save = () => {
    setTouched(true);
    if (saved || pending || hasErrors(errs)) return;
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
      data-testid="new-invoice-drawer"
      title="New invoice"
      description="A proforma invoice billed directly to a customer — no order needed."
      dirty={dirty}
      onSave={save}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button intent="success" appearance="solid" iconStart={Save} onClick={save} loading={pending} loadingText="Issuing…" disabled={saved} disabledReason={saved ? 'This invoice is issued.' : undefined} data-testid="save-invoice">
            Issue invoice
          </Button>
          <Button variant="secondary" intent="secondary" appearance="outline" iconStart={X} onClick={onClose}>
            {saved ? 'Close' : 'Cancel'}
          </Button>
          <span className="ms-auto hidden items-center gap-1 text-ods-small text-ods-slate ods-tablet:inline-flex">
            Issue <Kbd>Ctrl</Kbd> <Kbd>S</Kbd> · Close <Kbd>Esc</Kbd>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pt-2">
        <Field label="Customer" required error={show.orgId}>
                      <Select value={form.orgId} onChange={(e) => set({ orgId: e.target.value })} placeholder="Choose a customer…" disabled={saved}>
              {customers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.country ? ` · ${o.country}` : ''}
                </option>
              ))}
            </Select>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Service" required error={show.service}>
                          <Select value={form.service} onChange={(e) => set({ service: e.target.value })} disabled={saved}>
                {INVOICE_SERVICES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
          </Field>
          <Field label="Currency" required error={show.currency}>
                          <Select value={form.currency} onChange={(e) => set({ currency: e.target.value })} disabled={saved}>
                {INVOICE_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </Select>
          </Field>
        </div>

        <Field label="Title" required hint="What this invoice is for, as the customer will read it." error={show.title}>
          <Input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={120} placeholder="e.g. Storage and handling · November" disabled={saved} />
        </Field>

        <Field label="Your reference" optional hint="Shown on the document and in the ledger memo. Defaults to the title.">
          <Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} maxLength={80} placeholder="e.g. SF-2026-114" disabled={saved} />
        </Field>

        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-1 text-ods-small font-semibold text-ods-navy">Lines</legend>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {form.lines.map((l, i) => {
              const minor = lineUsed(l) ? lineMinor(l) : 0;
              return (
                <li key={i} className="rounded-ods-control border border-ods-line p-2">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <Field label={`Line ${i + 1} description`} error={show.lines[i]}>
                        <Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} maxLength={200} placeholder="e.g. Pallet storage, 4 pallets" disabled={saved} />
                      </Field>
                    </div>
                    <IconButton icon={Trash2} label={`Remove line ${i + 1}`} intent="secondary" tooltipSide="start" onClick={() => removeLine(i)} disabled={saved} />
                  </div>
                  <div className="mt-2 grid grid-cols-[80px_minmax(0,1fr)_auto] items-end gap-2">
                    <Field label="Qty"><Input value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} inputMode="decimal" className="font-mono" disabled={saved} /></Field>
                    <Field label={`Unit price (${form.currency})`}>
                      <Input value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} inputMode="decimal" className="font-mono" placeholder="0.00" disabled={saved} />
                    </Field>
                    <span className="pb-2 text-ods-small font-semibold text-ods-navy">
                      {Number.isFinite(minor) ? <Money amount={minor / 100} currency={currencyPrefix(form.currency)} /> : '—'}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          <Button variant="ghost" intent="secondary" appearance="ghost" size="sm" iconStart={Plus} onClick={addLine} disabled={saved || form.lines.length >= MAX_LINES} disabledReason={form.lines.length >= MAX_LINES ? `Up to ${MAX_LINES} lines.` : undefined} className="mt-2">
            Add line
          </Button>
        </fieldset>

        <div className="flex items-baseline justify-between border-t border-ods-line pt-2">
          <span className="text-ods-small text-ods-slate">Subtotal</span>
          <span className="text-ods-body font-bold text-ods-navy" data-testid="new-invoice-subtotal">
            {Number.isFinite(subtotal) ? <Money amount={subtotal / 100} currency={currencyPrefix(form.currency)} /> : '—'}
          </span>
        </div>
        <p className="m-0 text-ods-small text-ods-slate">VAT is added automatically where the issuing company charges it. The invoice is issued as awaiting payment, then shows up for Record payment like any other.</p>

        {touched && errs.form ? <Note tone="danger">{errs.form}</Note> : null}
        {outcome?.kind === 'error' ? <Note tone="danger">{outcome.message}</Note> : null}
        {outcome?.kind === 'saved' ? <Note tone="success">{outcome.message}. It is now in the list.</Note> : null}
      </div>
    </Drawer>
  );
}

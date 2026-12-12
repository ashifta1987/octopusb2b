'use client';

import { useMemo, useState, useTransition, type ReactNode } from 'react';
import { Save, X } from 'lucide-react';
import { Button, Kbd } from '@octopus/ui/components/button';
import { Drawer } from '@octopus/ui/components/drawer';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { cx } from '@octopus/ui/cx';

export type EntryOption = { value: string; label: string };
export type EntryField =
  | { kind: 'select'; id: string; label: string; required?: boolean; hint?: ReactNode; placeholder?: string; options: EntryOption[]; emptyText?: string }
  | { kind: 'text'; id: string; label: string; required?: boolean; hint?: ReactNode; placeholder?: string; maxLength?: number; mono?: boolean }
  | { kind: 'amount'; id: string; label: string; required?: boolean; hint?: ReactNode; placeholder?: string }
  | { kind: 'textarea'; id: string; label: string; required?: boolean; hint?: ReactNode; maxLength?: number; rows?: number };

export type EntryValues = Record<string, string>;
export type EntryResult = { ok: true; message?: string } | { ok: false; error: string; redirect?: string };

export type NewEntryDrawerProps = {
  title: string;
  description?: ReactNode;
  fields: EntryField[];
  initial?: EntryValues;
  /** Field id → message. Empty object = valid. */
  validate: (values: EntryValues) => Record<string, string>;
  onSave: (values: EntryValues) => Promise<EntryResult>;
  onClose: () => void;
  onSaved?: () => void;
  saveLabel: string;
  savingLabel: string;
  /** Standing note under the form (approval rules, what happens next). */
  note?: ReactNode;
  'data-testid'?: string;
};

function Note({ tone, children }: { tone: 'danger' | 'success' | 'info'; children: ReactNode }) {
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
 * ODS T9 · Accounts — one small "add" form in a drawer, shared by the Accounts pages. The page supplies the fields,
 * the checks and the server action; nothing here knows what is being created. Errors come back from the action, so
 * the server rules (permission, step-up 2FA, maker–checker) stay the ones that decide.
 */
export function NewEntryDrawer({ title, description, fields, initial, validate, onSave, onClose, onSaved, saveLabel, savingLabel, note, ...rest }: NewEntryDrawerProps) {
  const [values, setValues] = useState<EntryValues>(() => ({ ...Object.fromEntries(fields.map((f) => [f.id, ''])), ...initial }));
  const [touched, setTouched] = useState(false);
  const [result, setResult] = useState<EntryResult | null>(null);
  const [pending, start] = useTransition();
  const saved = result?.ok === true;

  const errs = useMemo(() => validate(values), [values, validate]);
  const show = touched ? errs : {};
  const dirty = !saved && fields.some((f) => (values[f.id] ?? '') !== (initial?.[f.id] ?? ''));

  const set = (id: string, v: string) => {
    setValues((x) => ({ ...x, [id]: v }));
    setResult(null);
  };

  const save = () => {
    setTouched(true);
    if (saved || pending || Object.keys(errs).length) return;
    start(async () => {
      const r = await onSave(values);
      setResult(r);
      if (!r.ok && r.redirect) window.location.href = r.redirect;
      else if (r.ok) onSaved?.();
    });
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width={460}
      data-testid={rest['data-testid']}
      title={title}
      description={description}
      dirty={dirty}
      onSave={save}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button intent="success" appearance="solid" iconStart={Save} onClick={save} loading={pending} loadingText={savingLabel} disabled={saved} disabledReason={saved ? 'This is saved.' : undefined} data-testid="save-entry">
            {saveLabel}
          </Button>
          <Button variant="secondary" intent="secondary" appearance="outline" iconStart={X} onClick={onClose}>
            {saved ? 'Close' : 'Cancel'}
          </Button>
          <span className="ms-auto hidden items-center gap-1 text-ods-small text-ods-slate ods-tablet:inline-flex">
            Save <Kbd>Ctrl</Kbd> <Kbd>S</Kbd> · Close <Kbd>Esc</Kbd>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pt-2">
        {fields.map((f) => (
          <Field key={f.id} label={f.label} required={f.required} optional={!f.required} hint={f.hint} error={show[f.id]}>
            {f.kind === 'select' ? (
              <Select value={values[f.id] ?? ''} onChange={(e) => set(f.id, e.target.value)} placeholder={f.placeholder} disabled={saved || f.options.length === 0}>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : f.kind === 'textarea' ? (
              <Textarea value={values[f.id] ?? ''} onChange={(e) => set(f.id, e.target.value)} maxLength={f.maxLength} rows={f.rows ?? 3} showCount disabled={saved} />
            ) : (
              <Input
                value={values[f.id] ?? ''}
                onChange={(e) => set(f.id, e.target.value)}
                maxLength={f.kind === 'text' ? f.maxLength : undefined}
                placeholder={f.placeholder}
                inputMode={f.kind === 'amount' ? 'decimal' : undefined}
                className={f.kind === 'amount' || (f.kind === 'text' && f.mono) ? 'font-mono' : undefined}
                disabled={saved}
              />
            )}
          </Field>
        ))}
        {fields.some((f) => f.kind === 'select' && f.options.length === 0) ? (
          <Note tone="info">{fields.find((f) => f.kind === 'select' && f.options.length === 0)?.kind === 'select' ? (fields.find((f) => f.kind === 'select' && f.options.length === 0) as Extract<EntryField, { kind: 'select' }>).emptyText ?? 'There is nothing to choose from yet.' : null}</Note>
        ) : null}
        {note ? <p className="m-0 text-ods-small text-ods-slate">{note}</p> : null}
        {result && !result.ok ? <Note tone="danger">{result.error === 'STEP_UP_REQUIRED' ? 'Enter your 2-step code again to save this.' : result.error}</Note> : null}
        {result?.ok ? <Note tone="success">{result.message ?? 'Saved.'}</Note> : null}
      </div>
    </Drawer>
  );
}

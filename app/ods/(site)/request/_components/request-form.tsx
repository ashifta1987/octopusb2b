'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { buttonClass } from '@octopus/ui/styles';
import { localTodayIso } from '@/lib/brand-projects';
import { money, withCurrency } from '@/lib/format';
import { COUNTRY_OPTIONS, REQUEST_FIELDS, requestSchema, type Field as RequestFieldCfg, type RequestType, type RequestValues } from '@/components/store/request-schema';
import { OdsConfirmCharge } from '../../_components/confirm-charge-modal';

const subscribeNoop = () => () => {};
const getClientToday = () => localTodayIso();
const getServerToday = () => '';

type Props = {
  type: RequestType;
  action: (type: string, values: RequestValues, productId: string | null, idem: string) => Promise<{ ok: boolean; error?: string; redirect?: string }>;
  defaults: RequestValues;
  productId: string | null;
  feeCents: number;
  feeLabel: string;
  serviceName: string;
  balanceCents: number | null;
  creditCents?: number;
  walletEnabled: boolean;
  currency: string;
  mode: 'ready' | 'guest' | 'no-org';
  loginHref: string;
};

const FOLLOW: Partial<Record<RequestType, string>> = {
  sourcing: 'Sourcing',
  sample: 'Sourcing',
  qc: 'Sourcing',
  certification: 'Sourcing',
  'factory-audit': 'Sourcing',
  dropship: 'Dropshipping',
};

/**
 * ODS Request Center form: uses ODS Field/Input/Textarea/Select + OdsConfirmCharge modal,
 * preserves React Hook Form + requestSchema validation, `#rq-*` IDs, guest `sessionStorage` draft retention,
 * `fee-row`, `fee-text`, `signin-to-submit`.
 */
export function OdsRequestForm({
  type,
  action,
  defaults,
  productId,
  feeCents,
  feeLabel,
  serviceName,
  balanceCents,
  creditCents = 0,
  walletEnabled,
  currency,
  mode,
  loginHref,
}: Props) {
  const router = useRouter();
  const sections = REQUEST_FIELDS[type];
  const minDate = useSyncExternalStore(subscribeNoop, getClientToday, getServerToday);
  const initial = useMemo(() => {
    const v: RequestValues = {};
    sections.forEach((s) => s.fields.forEach((f) => (v[f.name] = defaults[f.name] ?? '')));
    return v;
  }, [sections, defaults]);

  const {
    register,
    trigger,
    getValues,
    reset,
    formState: { errors },
  } = useForm<RequestValues>({
    resolver: (values, ctx, opts) => zodResolver(requestSchema(type, minDate || localTodayIso()))(values, ctx, opts),
    defaultValues: initial,
    mode: 'onTouched',
  });

  const draftKey = `octopus:request:${type}`;
  useEffect(() => {
    if (mode !== 'ready') return;
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      sessionStorage.removeItem(draftKey);
      const saved = JSON.parse(raw) as RequestValues;
      const merged: RequestValues = { ...initial };
      Object.keys(merged).forEach((k) => {
        if (typeof saved[k] === 'string' && saved[k]) merged[k] = saved[k];
      });
      reset(merged);
    } catch {
      /* storage unavailable */
    }
  }, [mode, draftKey, initial, reset]);

  const saveDraft = () => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(getValues()));
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (mode !== 'guest') return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest('a[href^="/login"], a[href^="/signup"]');
      if (a) {
        try {
          sessionStorage.setItem(draftKey, JSON.stringify(getValues()));
        } catch {
          /* ignore */
        }
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [mode, draftKey, getValues]);

  const [idem] = useState(() =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const disabled = mode !== 'ready';
  const submitLabel =
    type === 'sourcing'
      ? feeCents > 0
        ? 'Pay and submit RFQ'
        : 'Submit RFQ'
      : type === 'dropship'
        ? 'Start dropship setup'
        : feeCents > 0
          ? 'Pay and submit request'
          : 'Submit request';

  const onConfirm = async () => {
    const valid = await trigger();
    if (!valid) {
      const checked = requestSchema(type, minDate || localTodayIso()).safeParse(getValues());
      const pastErr = !checked.success
        ? checked.error.issues.find((i) => i.message === 'You cannot submit a request for a date in the past.')?.message
        : undefined;
      return { ok: false, error: pastErr ?? 'Please complete the highlighted fields, then try again.' };
    }
    const r = await action(type, getValues(), productId, idem);
    if (r.ok && r.redirect) {
      router.push(r.redirect);
      return { ok: true };
    }
    return { ok: false, error: r.error ?? 'Could not submit the request.' };
  };

  return (
    <form noValidate onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-8" aria-describedby={disabled ? 'req-locked' : undefined}>
      <fieldset disabled={mode === 'no-org'} className="m-0 flex flex-col gap-8 border-0 p-0 disabled:opacity-70">
        {sections.map((s) => (
          <div key={s.title}>
            <h2 className="mb-4 flex items-center gap-4 text-ods-h2 font-bold text-ods-navy">
              {s.title}
              <span className="h-px flex-1 bg-ods-line" aria-hidden="true" />
            </h2>
            <div className="grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
              {s.fields.map((f) => (
                <OdsFieldInput
                  key={f.name}
                  f={{ ...f, label: withCurrency(f.label, currency) }}
                  reg={register(f.name)}
                  error={errors[f.name]?.message as string | undefined}
                  minDate={f.kind === 'date' ? minDate || undefined : undefined}
                />
              ))}
            </div>
          </div>
        ))}
      </fieldset>

      <div className="flex flex-col gap-5 border-t border-ods-line pt-6">
        <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-ods-pad-card">
          <h3 className="m-0 text-ods-body font-semibold text-ods-navy">Fees for this request</h3>
          <div className="mt-2 flex justify-between text-ods-table" data-testid="fee-row">
            <span className="text-ods-slate">{serviceName}</span>
            <span className="font-semibold text-ods-navy tabular-nums">{feeCents > 0 ? money(feeCents, currency) : 'Free'}</span>
          </div>
          {feeCents > 0 ? (
            <div className="mt-3 flex items-baseline justify-between border-t border-ods-line pt-3">
              <span className="font-semibold text-ods-navy">Pay now</span>
              <span className="text-ods-h1 font-bold text-ods-navy tabular-nums">{money(feeCents, currency)}</span>
            </div>
          ) : null}
          <p className="m-0 mt-1 text-ods-small text-ods-slate" data-testid="fee-text">
            {feeLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="m-0 max-w-sm text-ods-small text-ods-slate">
            You get a reference number right away and can follow the request in My account › {FOLLOW[type] ?? 'Sourcing'}.
          </p>
          {mode === 'ready' ? (
            <OdsConfirmCharge
              label={submitLabel}
              title={`Confirm ${serviceName.toLowerCase()}`}
              priceCents={feeCents}
              balanceCents={balanceCents}
              creditCents={creditCents}
              currency={currency}
              walletEnabled={walletEnabled && feeCents > 0}
              onConfirm={onConfirm}
            />
          ) : null}
          {mode === 'guest' ? (
            <Link href={loginHref} onClick={saveDraft} className={buttonClass('primary')} data-testid="signin-to-submit">
              Sign in to submit
            </Link>
          ) : null}
          {mode === 'no-org' ? (
            <Link href="/welcome/setup" className={buttonClass('primary')}>
              Complete company profile
            </Link>
          ) : null}
        </div>
      </div>
    </form>
  );
}

function OdsFieldInput({ f, reg, error, minDate }: { f: RequestFieldCfg; reg: UseFormRegisterReturn; error?: string; minDate?: string }) {
  const id = `rq-${f.name}`;
  return (
    <div className={f.full ? 'ods-tablet:col-span-2 ods-desktop:col-span-3' : ''}>
      <Field id={id} label={f.label} required={f.required} hint={!error ? f.hint : undefined} error={error}>
        {f.kind === 'textarea' ? (
          <Textarea {...reg} rows={4} placeholder={f.placeholder} />
        ) : f.kind === 'select' || f.kind === 'country' ? (
          <Select {...reg}>
            <option value="">{f.kind === 'country' ? 'Select country' : 'Select…'}</option>
            {f.kind === 'country'
              ? COUNTRY_OPTIONS.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))
              : f.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
          </Select>
        ) : (
          <Input
            {...reg}
            type={f.kind === 'date' ? 'date' : 'text'}
            min={f.kind === 'date' ? minDate : undefined}
            inputMode={f.kind === 'int' ? 'numeric' : f.kind === 'money' ? 'decimal' : undefined}
            placeholder={f.placeholder}
          />
        )}
      </Field>
    </div>
  );
}

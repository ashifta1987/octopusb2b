'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { submitApplicationAction } from '@/app/(store)/3pl/apply/actions';
import type { ApplyDefaults } from '@/app/(store)/3pl/apply/apply-client';

const CHANNELS = ['Shopify', 'WooCommerce', 'TikTok Shop', 'eBay', 'Amazon', 'Octopus Dropship', 'Wholesale', 'Other'];
const BANDS: [string, string][] = [
  ['under_100', 'Under 100'],
  ['100_500', '100–500'],
  ['500_2000', '500–2,000'],
  ['over_2000', 'Over 2,000'],
];
const ROUTES: [string, string][] = [
  ['octopus_b2b', 'Sourced through Octopus B2B'],
  ['make_my_brand', 'Made with Make My Brand'],
  ['own_supplier', 'From my own supplier'],
  ['mixed', 'A mix of these'],
];

/**
 * ODS 3PL account application (`/3pl/apply`). Uses ODS Card/Field/Input/Select/Checkbox/Button,
 * keeps `submitApplicationAction`, honeypot `website` field, exact accessible labels including `*`
 * so `w1-warehouse.spec.ts` passes cleanly on both themes, and keeps `wh-apply*` testids.
 */
export function OdsApplyClient({
  warehouses,
  defaults,
}: {
  warehouses: { code: string; name: string; city: string }[];
  defaults?: ApplyDefaults | null;
}) {
  const [tab, setTab] = useState<'apply' | 'signin'>('apply');
  const [f, setF] = useState({
    company: defaults?.company ?? '',
    contactName: defaults?.contactName ?? '',
    email: defaults?.email ?? '',
    phone: defaults?.phone ?? '',
    country: defaults?.country ?? '',
    sells: '',
    ordersBand: '',
    stockRoute: '',
    preferredWarehouse: warehouses[0]?.code ?? '',
    website: '',
  });
  const [channels, setChannels] = useState<string[]>([]);
  const [bat, setBat] = useState(false);
  const [liq, setLiq] = useState(false);
  const [done, setDone] = useState<{ code: string; sds: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim());
  const missing = [
    !f.company.trim() && 'company',
    !f.contactName.trim() && 'your name',
    !emailOk && 'a valid work email',
    !f.sells.trim() && 'what you sell',
    !f.ordersBand && 'orders a month',
    !f.stockRoute && 'how stock reaches us',
  ].filter(Boolean) as string[];

  return (
    <Card className="mx-auto max-w-[660px] overflow-hidden" bodyClassName="p-0" data-testid="wh-apply">
      <div role="tablist" aria-label="Apply or sign in" className="grid grid-cols-2 border-b border-ods-line">
        {(['apply', 'signin'] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            id={`tab-${t}`}
            onClick={() => setTab(t)}
            className={cx(
              'min-h-12 text-ods-body font-semibold transition-colors',
              tab === t ? 'border-b-2 border-ods-blue bg-ods-surface text-ods-navy' : 'bg-ods-canvas text-ods-slate hover:text-ods-navy',
            )}
          >
            {t === 'apply' ? 'Apply for an account' : 'Sign in'}
          </button>
        ))}
      </div>

      {tab === 'apply' ? (
        <div role="tabpanel" id="panel-apply" aria-labelledby="tab-apply" className="p-ods-pad-card ods-tablet:p-8">
          {done ? (
            <div role="status" className="flex flex-col gap-3" data-testid="wh-apply-done">
              <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">Application sent</h2>
              <p className="m-0 text-ods-body text-ods-text">
                Your reference is <strong className="font-mono text-ods-navy" data-testid="wh-apply-code">{done.code}</strong>. We reply within one working day.
              </p>
              {done.sds ? (
                <p className="m-0 text-ods-body text-ods-text">
                  Because you ship batteries or liquids, please have the safety data sheet (SDS) for each product ready. We ask for it when we review your application.
                </p>
              ) : null}
              <div className="pt-2">
                <Link href="/services/warehouse" className={buttonClass('secondary')}>
                  Back to Octopus 3PL
                </Link>
              </div>
            </div>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (missing.length > 0 || pending) return;
                start(async () => {
                  const r = await submitApplicationAction({ ...f, channels, hasBatteries: bat, hasLiquids: liq });
                  if (!r.ok) {
                    setErr(r.error ?? 'Could not send the application.');
                    return;
                  }
                  setErr(null);
                  setDone({ code: r.code!, sds: Boolean(r.sds) });
                });
              }}
            >
              <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">Apply for an account</h2>

              <Field
                label={
                  <>
                    Company <span className="text-ods-danger">*</span>
                  </>
                }
              >
                <Input value={f.company} onChange={set('company')} autoComplete="organization" required />
              </Field>

              <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-2">
                <Field
                  label={
                    <>
                      Your name <span className="text-ods-danger">*</span>
                    </>
                  }
                >
                  <Input value={f.contactName} onChange={set('contactName')} autoComplete="name" required />
                </Field>
                <Field
                  label={
                    <>
                      Work email <span className="text-ods-danger">*</span>
                    </>
                  }
                  hint="Your company address, not Gmail or Yahoo."
                  error={f.email !== '' && !emailOk ? 'Enter a valid work email address.' : undefined}
                >
                  <Input type="email" value={f.email} onChange={set('email')} autoComplete="email" required />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-2">
                <Field label="Phone">
                  <Input value={f.phone} onChange={set('phone')} autoComplete="tel" />
                </Field>
                <Field label="Country (2 letters)">
                  <Input value={f.country} onChange={set('country')} maxLength={2} autoComplete="country" />
                </Field>
              </div>

              <Field
                label={
                  <>
                    What you sell <span className="text-ods-danger">*</span>
                  </>
                }
              >
                <Textarea rows={3} value={f.sells} onChange={set('sells')} required />
              </Field>

              <Field
                label={
                  <>
                    Orders a month <span className="text-ods-danger">*</span>
                  </>
                }
              >
                <Select value={f.ordersBand} onChange={set('ordersBand')} required>
                  <option value="">Choose</option>
                  {BANDS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>

              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Sales channels</legend>
                <div className="flex flex-wrap gap-2">
                  {CHANNELS.map((c) => {
                    const checked = channels.includes(c);
                    return (
                      <label
                        key={c}
                        className={cx(
                          'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-ods-pill border px-3.5 text-ods-small font-medium',
                          checked ? 'border-ods-blue bg-ods-blue-tint text-ods-navy' : 'border-ods-line-strong bg-ods-surface text-ods-text',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => setChannels(e.target.checked ? [...channels, c] : channels.filter((x) => x !== c))}
                          className="size-4 accent-ods-blue"
                        />
                        {c}
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <Field
                label={
                  <>
                    How stock reaches us <span className="text-ods-danger">*</span>
                  </>
                }
              >
                <Select value={f.stockRoute} onChange={set('stockRoute')} required>
                  <option value="">Choose</option>
                  {ROUTES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>

              {warehouses.length > 1 ? (
                <Field label="Preferred warehouse">
                  <Select value={f.preferredWarehouse} onChange={set('preferredWarehouse')}>
                    {warehouses.map((w) => (
                      <option key={w.code} value={w.code}>
                        {w.name} ({w.city})
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

              <fieldset className="m-0 flex flex-wrap gap-4 border-0 p-0">
                <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Dangerous goods</legend>
                <Checkbox label="My products contain batteries" checked={bat} onCheckedChange={setBat} />
                <Checkbox label="My products contain liquids" checked={liq} onCheckedChange={setLiq} />
              </fieldset>

              {bat || liq ? (
                <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy" data-testid="wh-apply-sds">
                  We need the safety data sheet (SDS) for each product with batteries or liquids before we can store or ship it.
                </p>
              ) : null}

              {/* honeypot */}
              <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
                <label htmlFor="wh-apply-website">Website</label>
                <input id="wh-apply-website" tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} />
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={missing.length > 0}
                  loading={pending}
                  loadingText="Sending…"
                  aria-describedby={missing.length ? 'send-why' : undefined}
                  data-testid="wh-apply-send"
                >
                  Send application
                </Button>
                {missing.length > 0 ? (
                  <span id="send-why" className="text-ods-small text-ods-slate">
                    Still needed: {missing.join(', ')}
                  </span>
                ) : null}
              </div>

              {err ? (
                <p role="alert" className="m-0 text-ods-small font-medium text-ods-danger" data-testid="wh-apply-error">
                  {err}
                </p>
              ) : null}
            </form>
          )}
        </div>
      ) : (
        <div role="tabpanel" id="panel-signin" aria-labelledby="tab-signin" className="flex flex-col gap-3 p-ods-pad-card ods-tablet:p-8">
          <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">Sign in</h2>
          <p className="m-0 text-ods-body text-ods-text">Clients sign in to the warehouse portal with their Octopus account.</p>
          <Link href="/login?next=%2Faccount%2Fwarehouse" className={buttonClass('primary', 'md', true)}>
            Sign in to the client portal
          </Link>
          <Link href="/staff/login?next=%2Foffice%2Fwarehouse" className="inline-flex min-h-11 items-center text-ods-small font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
            Staff sign in
          </Link>
        </div>
      )}
    </Card>
  );
}

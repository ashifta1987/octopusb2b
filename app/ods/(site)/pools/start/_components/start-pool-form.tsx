'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { RadioCards } from '@octopus/ui/components/radio-cards';
import { cx } from '@octopus/ui/cx';
import { COUNTRY_NAMES, money } from '@/lib/format';
import { startSchema } from '@/components/store/pools/schema';
import { priceAt, type PoolTier } from '@/components/store/pools/shared';
import type { AddressOpt } from '@/components/store/pools/join-form';
import { startPool } from '@/app/(store)/pool/actions';
import { OdsConfirmCharge } from '../../../_components/confirm-charge-modal';

const fmt = (n: number) => n.toLocaleString('en-US');

export type StartPoolProps = {
  product: { id: string; title: string; unit: string; unitOne: string; moq: number; tiers: PoolTier[]; currency: string };
  rules: { minDays: number; maxDays: number; defaultDays: number; depositPct: number; minPledge: number; maxBuyers: number };
  addresses: AddressOpt[];
  walletEnabled: boolean;
  cardEnabled?: boolean;
  walletBalance: number;
  walletCredit?: number;
  company: string;
};

/**
 * ODS Start a pool form (`/pools/start`): uses ODS Card/Field/Input/Select/RadioCards/Checkbox/Modal
 * and calls the exact existing `startPool` action.
 */
export function OdsStartPoolForm({ product: pr, rules, addresses, walletEnabled, cardEnabled = false, walletBalance, walletCredit = 0, company }: StartPoolProps) {
  const router = useRouter();
  const picks = [...new Set([pr.moq, ...pr.tiers.map((t) => t.min_qty).filter((q) => q >= pr.moq)])].sort((a, b) => a - b).slice(0, 4);
  const [target, setTarget] = useState(String(picks[1] ?? pr.moq));
  const [days, setDays] = useState(String(rules.defaultDays));
  const [minPledge, setMinPledge] = useState(String(Math.min(rules.minPledge, pr.moq)));
  const [qty, setQty] = useState(String(Math.max(Math.min(rules.minPledge, pr.moq), Math.round(pr.moq / 5))));
  const [variant, setVariant] = useState('');
  const [maxUnitPrice, setMaxUnitPrice] = useState('');
  const [rolloverNext, setRolloverNext] = useState(false);
  const [addressId, setAddressId] = useState<string>(addresses[0]?.id ?? 'new');
  const [na, setNa] = useState<Record<string, string>>({ country: '' });
  const showPayRadios = cardEnabled && walletEnabled;
  const [payChoice, setPay] = useState<'wallet' | 'card'>(walletEnabled || !cardEnabled ? 'wallet' : 'card');
  const paySource: 'wallet' | 'card' = !cardEnabled ? 'wallet' : walletEnabled ? payChoice : 'card';
  const [terms, setTerms] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [confirmTransfer, setConfirmTransfer] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const values = {
    productId: pr.id,
    targetQty: target,
    days,
    minPledge,
    qty,
    variant,
    maxUnitPrice,
    rolloverNext,
    addressId: addressId === 'none' ? '' : addressId,
    newAddress: addressId === 'new' ? { label: na.label, line1: na.line1 ?? '', city: na.city ?? '', postal_code: na.postal_code, country: na.country ?? '' } : undefined,
    paySource,
    terms,
  };
  const parsed = startSchema({ moq: pr.moq, minDays: rules.minDays, maxDays: rules.maxDays }).safeParse(values);
  const issues = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? 'form'), i.message]));
  const errOf = (k: string) => (showErrors && issues[k] ? issues[k] : undefined);

  const q = Math.max(0, Number(qty) || 0);
  const t = Math.max(0, Number(target) || 0);
  const m = useMemo(() => {
    const now = priceAt(pr.tiers, q) ?? 0;
    const deposit = Math.round((now * q * rules.depositPct) / 100);
    const final = priceAt(pr.tiers, Math.max(t, q)) ?? now;
    const base = pr.tiers[0]?.unit_price_minor ?? final;
    return { now, deposit, final, base, savingPct: base > 0 ? Math.round(((base - final) / base) * 100) : 0 };
  }, [pr.tiers, q, t, rules.depositPct]);

  const submit = async () => {
    if (!parsed.success) return { ok: false, error: 'Check the form' };
    const r = await startPool(parsed.data);
    if (!r.ok) {
      if (r.login) {
        window.location.assign(r.login);
        return { ok: true };
      }
      setErr(r.error);
      return { ok: false, error: r.error };
    }
    router.push(`/pool/${r.data?.code ?? ''}`);
    return { ok: true };
  };

  return (
    <form className="flex flex-col gap-6" noValidate onSubmit={(e) => e.preventDefault()} aria-label="Start a pool">
      <Card title="1 · Pool size and deadline" headingLevel={2}>
        <div className="flex flex-col gap-4">
          <Field
            id="targetQty"
            label={`Target quantity (${pr.unit})`}
            hint={`At least the MOQ (${fmt(pr.moq)} ${pr.unit}). Raise it to unlock a lower tier for everyone.`}
            error={errOf('targetQty')}
          >
            <Input
              inputMode="numeric"
              className="tabular-nums"
              value={target}
              onChange={(e) => setTarget(e.target.value.replace(/[^\d]/g, ''))}
            />
          </Field>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick picks">
            {picks.map((p) => {
              const price = priceAt(pr.tiers, p);
              const on = Number(target) === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setTarget(String(p))}
                  aria-pressed={on}
                  className={cx(
                    'inline-flex min-h-11 items-center rounded-ods-pill border px-3 text-ods-small font-semibold ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]',
                    on ? 'border-ods-navy bg-ods-navy text-white' : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
                  )}
                >
                  {fmt(p)} {pr.unit}
                  {price != null ? <span className="ms-1 opacity-80">· {money(price, pr.currency)}/{pr.unitOne}</span> : null}
                </button>
              );
            })}
          </div>

          <div className="grid gap-4 ods-tablet:grid-cols-2">
            <Field id="days" label="Deadline (days)" hint={`${rules.minDays}–${rules.maxDays} days from opening · default ${rules.defaultDays}`} error={errOf('days')}>
              <Input type="number" min={rules.minDays} max={rules.maxDays} className="tabular-nums" value={days} onChange={(e) => setDays(e.target.value)} />
            </Field>
            <Field id="minPledge" label={`Minimum pledge per buyer (${pr.unit})`} hint={`Default ${fmt(rules.minPledge)}. Up to ${rules.maxBuyers} buyers per pool.`} error={errOf('minPledge')}>
              <Input inputMode="numeric" className="tabular-nums" value={minPledge} onChange={(e) => setMinPledge(e.target.value.replace(/[^\d]/g, ''))} />
            </Field>
          </div>
        </div>
      </Card>

      <Card title="2 · Your own pledge" headingLevel={2}>
        <div className="flex flex-col gap-4">
          <Field id="qty" label={`Your pledge (${pr.unit})`} hint="You pay for what you pledge." error={errOf('qty')}>
            <Input inputMode="numeric" className="tabular-nums" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} />
          </Field>

          <div className="grid gap-4 ods-tablet:grid-cols-2">
            <Field id="variant" label="Variant" required error={errOf('variant')}>
              <Input name="variant" maxLength={120} placeholder="Colour, plug or size" value={variant} onChange={(e) => setVariant(e.target.value)} />
            </Field>
            <Field id="maxUnitPrice" label={`Target unit price (indicative) (${pr.currency})`} hint="Leave empty for any pooled factory tier" error={errOf('maxUnitPrice')}>
              <Input name="maxUnitPrice" inputMode="decimal" placeholder="e.g. 3.15" value={maxUnitPrice} onChange={(e) => setMaxUnitPrice(e.target.value)} />
            </Field>
          </div>

          <Checkbox checked={rolloverNext} onCheckedChange={setRolloverNext} label="Roll into the next pool if this one misses its deadline" />

          <Field id="start-ship" label="Ship to">
            <Select value={addressId} onChange={(e) => setAddressId(e.target.value)}>
              {addresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {[a.label ?? company, a.line1, a.city, a.country].filter(Boolean).join(' · ')}
                </option>
              ))}
              <option value="new">+ Add a new address</option>
              <option value="none">Decide later (before the balance is due)</option>
            </Select>
          </Field>

          {addressId === 'new' ? (
            <OdsAddressFields prefix="start" values={na} onChange={(k, v) => setNa((s) => ({ ...s, [k]: v }))} error={errOf('newAddress')} />
          ) : null}

          <dl className="m-0 flex flex-col gap-2 border-t border-ods-line pt-3 text-ods-table">
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Price at your pledge alone</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">
                {money(m.now, pr.currency)} / {pr.unitOne}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">{rules.depositPct}% deposit now (held in escrow)</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.deposit, pr.currency)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Price if the pool fills</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">
                {money(m.final, pr.currency)} / {pr.unitOne}
                {m.savingPct > 0 ? <span className="ms-1 text-ods-success">(−{m.savingPct}%)</span> : null}
              </dd>
            </div>
          </dl>

          {showPayRadios ? (
            <RadioCards
              legend="Pay deposit from"
              name="spay"
              value={paySource}
              onValueChange={(v) => setPay(v as 'wallet' | 'card')}
              options={[
                {
                  value: 'wallet',
                  label: 'Wallet',
                  description: (
                    <>
                      Balance {money(walletBalance, pr.currency)}
                      {walletCredit > 0 ? ` · credit ${money(walletCredit, pr.currency)}` : ''}
                    </>
                  ),
                },
                { value: 'card', label: 'Card', description: 'Pay your deposit by card.' },
              ]}
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="text-ods-label font-semibold text-ods-navy">Pay deposit from</div>
              <div className="rounded-ods-control border-2 border-ods-blue bg-ods-blue-tint px-4 py-3 text-ods-table text-ods-navy">
                {paySource === 'wallet' ? (
                  <div>
                    <div className="font-semibold">Wallet</div>
                    <div className="text-ods-small text-ods-slate tabular-nums">
                      Balance {money(walletBalance, pr.currency)}
                      {walletCredit > 0 ? ` · credit ${money(walletCredit, pr.currency)}` : ''}
                      {!walletEnabled ? ' (wallet switched off)' : ''}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="font-semibold">Card</div>
                    <div className="text-ods-small text-ods-slate">Pay your deposit by card.</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {paySource === 'wallet' && !walletEnabled ? (
            <p className="m-0 text-ods-small text-ods-danger">Wallet payments are switched off right now.</p>
          ) : paySource === 'wallet' && walletBalance + walletCredit < m.deposit ? (
            <p className="m-0 text-ods-small text-ods-danger">
              Wallet balance is below the deposit.{' '}
              <Link href="/account/wallet" className="font-semibold underline underline-offset-4">
                Top up
              </Link>
              {cardEnabled ? ' or pay by card.' : ' your wallet to pledge.'}
            </p>
          ) : null}

          <Checkbox
            checked={terms}
            onCheckedChange={setTerms}
            error={errOf('terms')}
            label={
              <span>
                I agree to the{' '}
                <Link href="/pools/terms" target="_blank" className="font-semibold text-ods-blue underline underline-offset-4">
                  Group Buy Terms
                  <span className="sr-only"> (opens in a new tab)</span>
                </Link>
                . If the pool fills, my pledge becomes a firm order.
              </span>
            }
          />

          {err ? (
            <p className="m-0 text-ods-table font-medium text-ods-danger" role="alert">
              {err}
            </p>
          ) : null}

          {!parsed.success ? (
            <Button variant="primary" fullWidth onClick={() => setShowErrors(true)}>
              Open pool · pay {money(m.deposit, pr.currency)} deposit
            </Button>
          ) : paySource === 'wallet' ? (
            walletEnabled ? (
              <OdsConfirmCharge
                label={`Open pool · pay ${money(m.deposit, pr.currency)} deposit`}
                title="Open the pool — deposit from your wallet"
                priceCents={m.deposit}
                balanceCents={walletBalance}
                creditCents={walletCredit}
                walletEnabled
                currency={pr.currency}
                fullWidth
                onConfirm={submit}
              />
            ) : (
              <Button variant="primary" fullWidth disabled disabledReason="Wallet payments are switched off right now.">
                Wallet payments switched off
              </Button>
            )
          ) : (
            <Button variant="primary" fullWidth loading={pending} loadingText="Opening…" onClick={() => setConfirmTransfer(true)}>
              Open pool · reserve {money(m.deposit, pr.currency)} deposit
            </Button>
          )}
        </div>
      </Card>

      <Modal
        open={confirmTransfer}
        onClose={() => !pending && setConfirmTransfer(false)}
        title="Confirm pool reservation"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmTransfer(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={pending}
              loadingText="Opening…"
              onClick={() =>
                start(async () => {
                  setErr(null);
                  const r = await submit();
                  if (r.ok) setConfirmTransfer(false);
                })
              }
            >
              Confirm and open pool
            </Button>
          </>
        }
      >
        <p className="m-0 text-ods-body text-ods-text">
          Open the pool and reserve your {fmt(q)} {pr.unit} pledge? Pay the {money(m.deposit, pr.currency)} deposit by card; your pledge counts once payment is confirmed.
        </p>
      </Modal>
    </form>
  );
}

export function OdsAddressFields({
  prefix,
  values,
  onChange,
  error,
}: {
  prefix: string;
  values: Record<string, string>;
  onChange: (k: string, v: string) => void;
  error?: string;
}) {
  return (
    <fieldset className="m-0 grid grid-cols-1 gap-3 rounded-ods-control border border-ods-line bg-ods-canvas p-4 ods-tablet:grid-cols-2">
      <legend className="px-1 text-ods-small font-semibold text-ods-navy">New shipping address</legend>
      <Field id={`${prefix}-label`} label="Company / label">
        <Input autoComplete="organization" value={values.label ?? ''} onChange={(e) => onChange('label', e.target.value)} />
      </Field>
      <Field id={`${prefix}-postal_code`} label="Postcode">
        <Input autoComplete="postal-code" value={values.postal_code ?? ''} onChange={(e) => onChange('postal_code', e.target.value)} />
      </Field>
      <Field id={`${prefix}-line1`} label="Street address" required className="ods-tablet:col-span-2">
        <Input autoComplete="address-line1" required value={values.line1 ?? ''} onChange={(e) => onChange('line1', e.target.value)} />
      </Field>
      <Field id={`${prefix}-city`} label="City" required>
        <Input autoComplete="address-level2" required value={values.city ?? ''} onChange={(e) => onChange('city', e.target.value)} />
      </Field>
      <Field id={`${prefix}-country`} label="Country" required>
        <Select autoComplete="country" value={values.country ?? ''} onChange={(e) => onChange('country', e.target.value)} required>
          <option value="">Choose…</option>
          {Object.entries(COUNTRY_NAMES)
            .sort((a, b) => a[1].localeCompare(b[1]))
            .map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
        </Select>
      </Field>
      {error ? (
        <p className="m-0 text-ods-small font-medium text-ods-danger ods-tablet:col-span-2" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

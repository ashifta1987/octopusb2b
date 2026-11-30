'use client';

import { useMemo, useState, useSyncExternalStore, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { RadioCards } from '@octopus/ui/components/radio-cards';
import { money } from '@/lib/format';
import { joinSchema } from '@/components/store/pools/schema';
import { priceAt, SAVED_KEY, type PoolTier } from '@/components/store/pools/shared';
import { savedPools, writeSaved, type AddressOpt } from '@/components/store/pools/join-form';
import { joinPool, withdrawPledge } from '@/app/(store)/pool/actions';
import { OdsConfirmCharge } from '../../../_components/confirm-charge-modal';
import { OdsAddressFields } from '../../../pools/start/_components/start-pool-form';

const fmt = (n: number) => n.toLocaleString('en-US');
function subscribeStorage(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener('octopus-pools-saved', cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener('octopus-pools-saved', cb);
  };
}
const readSaved = () => {
  try {
    return window.localStorage.getItem(SAVED_KEY) ?? '';
  } catch {
    return '';
  }
};

export type OdsJoinPoolProps = {
  pool: { id: string; code: string; currency: string; min_pledge: number; filled_qty: number; target_qty: number; deposit_pct: number; tiers: PoolTier[]; unit: string; unitOne: string };
  addresses: AddressOpt[];
  walletEnabled: boolean;
  cardEnabled?: boolean;
  walletBalance: number;
  walletCredit?: number;
  termsId: string | null;
  company: string;
};

/**
 * ODS public Join Pool form (`/pool/[code]`). Reuses `joinSchema` and `joinPool` server action.
 */
export function OdsJoinPoolForm({ pool, addresses, walletEnabled, cardEnabled = false, walletBalance, walletCredit = 0, termsId, company }: OdsJoinPoolProps) {
  const router = useRouter();
  const savedRaw = useSyncExternalStore(subscribeStorage, readSaved, () => '');
  const saved = savedPools(savedRaw)[pool.code];
  const defaultQty = Math.max(pool.min_pledge, Math.min(Math.max(pool.target_qty - pool.filled_qty, pool.min_pledge), pool.min_pledge * 5));
  const [qtyInput, setQty] = useState<string | null>(null);
  const qtyStr = qtyInput ?? String(saved?.qty ?? defaultQty);
  const [variantInput, setVariant] = useState<string | null>(null);
  const variant = variantInput ?? saved?.variant ?? '';
  const [maxPriceInput, setMaxPrice] = useState<string | null>(null);
  const maxUnitPrice = maxPriceInput ?? saved?.maxUnitPrice ?? '';
  const [rolloverInput, setRollover] = useState<boolean | null>(null);
  const rolloverNext = rolloverInput ?? saved?.rolloverNext ?? false;
  const [addressId, setAddressId] = useState<string>(addresses[0]?.id ?? 'new');
  const [na, setNa] = useState<Record<string, string>>({ country: '' });
  const showPayRadios = cardEnabled && walletEnabled;
  const [payChoice, setPay] = useState<'wallet' | 'card'>(walletEnabled || !cardEnabled ? 'wallet' : 'card');
  const paySource: 'wallet' | 'card' = !cardEnabled ? 'wallet' : walletEnabled ? payChoice : 'card';
  const [terms, setTerms] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [pending, start] = useTransition();
  const [done, setDone] = useState<string | null>(null);

  const qty = Math.max(0, Math.floor(Number(qtyStr) || 0));
  const m = useMemo(() => {
    const now = priceAt(pool.tiers, pool.filled_qty + qty) ?? 0;
    const part = now * qty;
    const deposit = Math.round((part * pool.deposit_pct) / 100);
    const final = priceAt(pool.tiers, Math.max(pool.target_qty, pool.filled_qty + qty)) ?? now;
    const base = pool.tiers[0]?.unit_price_minor ?? final;
    const balance = Math.max(0, final * qty - deposit);
    const saving = Math.max(0, (base - final) * qty);
    return { now, part, deposit, final, base, balance, saving, savingPct: base > 0 ? Math.round(((base - final) / base) * 100) : 0 };
  }, [pool, qty]);

  const values: Record<string, unknown> = {
    poolId: pool.id,
    qty: qtyStr as unknown as number,
    variant,
    maxUnitPrice,
    rolloverNext,
    addressId: addressId === 'none' ? '' : addressId,
    newAddress: addressId === 'new' ? { label: na.label, line1: na.line1 ?? '', city: na.city ?? '', postal_code: na.postal_code, country: na.country ?? '' } : undefined,
    paySource,
    terms,
    termsId,
  };
  const parsed = joinSchema(pool.min_pledge).safeParse(values);
  const issues = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? 'form'), i.message]));
  const insufficient = paySource === 'wallet' && walletBalance + walletCredit < m.deposit;

  const submit = async () => {
    if (!parsed.success) return { ok: false, error: 'Check the form' };
    const r = await joinPool({ ...parsed.data, code: pool.code });
    if (!r.ok) {
      if (r.login) {
        window.location.assign(r.login);
        return { ok: true };
      }
      setErr(r.error);
      return { ok: false, error: r.error };
    }
    writeSaved(pool.code, null);
    setDone(r.message ?? 'Joined');
    router.refresh();
    return { ok: true };
  };

  if (done) {
    return (
      <div role="status" className="rounded-ods-control border border-ods-success bg-ods-success-tint px-4 py-3 text-ods-table font-semibold text-ods-success">
        ✓ {done}
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(e) => e.preventDefault()} aria-label={`Join pool ${pool.code}`}>
      <Field
        id="pledge-qty"
        label={`Your pledge (${pool.unit})`}
        hint={`Min ${fmt(pool.min_pledge)} ${pool.unit} · You pay for what you pledge`}
        error={showErrors ? issues.qty : undefined}
      >
        <Input
          inputMode="numeric"
          className="tabular-nums"
          value={qtyStr}
          suffix={pool.unit}
          onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))}
        />
      </Field>

      <Field id="pledge-variant" label="Variant" required error={showErrors ? issues.variant : undefined}>
        <Input name="variant" maxLength={120} placeholder="Colour, plug or size" value={variant} onChange={(e) => setVariant(e.target.value)} />
      </Field>

      <Field
        id="pledge-max-price"
        label={`Target unit price (indicative) (${pool.currency})`}
        hint="Leave empty for any pooled factory tier"
        error={showErrors ? issues.maxUnitPrice : undefined}
      >
        <Input name="maxUnitPrice" inputMode="decimal" placeholder="e.g. 3.15" value={maxUnitPrice} onChange={(e) => setMaxPrice(e.target.value)} />
      </Field>

      <Checkbox checked={rolloverNext} onCheckedChange={(v) => setRollover(v)} label="Roll into the next pool if this one misses its deadline" />

      <Field id="ship-to" label="Ship to">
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
        <OdsAddressFields prefix="join" values={na} onChange={(k, v) => setNa((s) => ({ ...s, [k]: v }))} error={showErrors ? issues.newAddress : undefined} />
      ) : null}

      <dl className="m-0 flex flex-col gap-2 border-t border-ods-line pt-3 text-ods-small">
        <div className="flex justify-between gap-3">
          <dt className="text-ods-slate">
            Your part at pool price ({money(m.now, pool.currency)}/{pool.unitOne})
          </dt>
          <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.part, pool.currency)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ods-slate">{pool.deposit_pct}% deposit now (held in escrow)</dt>
          <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.deposit, pool.currency)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ods-slate">Balance when pool fills (est.)</dt>
          <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.balance, pool.currency)}</dd>
        </div>
        {m.saving > 0 ? (
          <div className="flex justify-between gap-3">
            <dt className="text-ods-slate">If pool fills (−{m.savingPct}%)</dt>
            <dd className="m-0 font-semibold text-ods-success tabular-nums">saves {money(m.saving, pool.currency)}</dd>
          </div>
        ) : null}
      </dl>

      {showPayRadios ? (
        <RadioCards
          legend="Pay deposit from"
          name="pay"
          columns={1}
          value={paySource}
          onValueChange={(v) => setPay(v as 'wallet' | 'card')}
          options={[
            {
              value: 'wallet',
              label: 'Wallet',
              description: (
                <>
                  Balance {money(walletBalance, pool.currency)}
                  {walletCredit > 0 ? ` · credit ${money(walletCredit, pool.currency)}` : ''}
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
                  Balance {money(walletBalance, pool.currency)}
                  {walletCredit > 0 ? ` · credit ${money(walletCredit, pool.currency)}` : ''}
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
      ) : paySource === 'wallet' && insufficient ? (
        <p className="m-0 text-ods-small text-ods-danger">
          {walletCredit > 0 ? 'Your wallet balance plus credit limit is below the deposit.' : 'Your wallet balance is below the deposit.'}{' '}
          <Link href="/account/wallet" className="font-semibold underline underline-offset-4">
            Top up
          </Link>
          {cardEnabled ? ' or pay by card.' : ' your wallet to pledge.'}
        </p>
      ) : null}

      <Checkbox
        checked={terms}
        onCheckedChange={setTerms}
        error={showErrors ? issues.terms : undefined}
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
        <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
          {err}
        </p>
      ) : null}

      {!parsed.success ? (
        <Button variant="primary" fullWidth onClick={() => setShowErrors(true)}>
          Join pool · pay {money(m.deposit, pool.currency)} deposit
        </Button>
      ) : paySource === 'wallet' ? (
        walletEnabled ? (
          <OdsConfirmCharge
            label={`Join pool · pay ${money(m.deposit, pool.currency)} deposit`}
            title={`Join ${pool.code} — deposit from your wallet`}
            priceCents={m.deposit}
            balanceCents={walletBalance}
            creditCents={walletCredit}
            walletEnabled
            currency={pool.currency}
            fullWidth
            onConfirm={submit}
          />
        ) : (
          <Button variant="primary" fullWidth disabled disabledReason="Wallet payments are switched off right now.">
            Wallet payments switched off
          </Button>
        )
      ) : (
        <Button
          variant="primary"
          fullWidth
          onClick={() => {
            setErr(null);
            setCardOpen(true);
          }}
        >
          Join pool · reserve {money(m.deposit, pool.currency)} deposit
        </Button>
      )}

      <Button variant="secondary" fullWidth onClick={() => writeSaved(pool.code, { qty, variant, maxUnitPrice: maxUnitPrice || undefined, rolloverNext, savedAt: new Date().toISOString() })}>
        {saved && saved.qty === qty ? '✓ Saved on this device' : 'Save, decide later'}
      </Button>

      <Modal
        open={cardOpen}
        onClose={() => !pending && setCardOpen(false)}
        title={`Reserve your pledge in ${pool.code}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCardOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={pending}
              loadingText="Processing…"
              onClick={() =>
                start(async () => {
                  const r = await submit();
                  if (r.ok) setCardOpen(false);
                })
              }
            >
              Confirm pledge
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <dl className="m-0 flex flex-col gap-2 text-ods-body">
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Pledge</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">
                {fmt(qty)} {pool.unit}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Deposit to pay by card</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.deposit, pool.currency)}</dd>
            </div>
          </dl>
          <p className="m-0 text-ods-small text-ods-slate">
            Nothing is taken from your wallet. Your pledge counts as paid once card payment is confirmed.
          </p>
          {err ? (
            <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
              {err}
            </p>
          ) : null}
        </div>
      </Modal>
    </form>
  );
}

/** ODS withdraw button with Modal confirmation (deposit refunded to wallet). */
export function OdsWithdrawButton({ pledgeId, code }: { pledgeId: string; code: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button variant="danger" size="sm" onClick={() => setOpen(true)} disabled={pending}>
        Withdraw pledge
      </Button>
      {msg ? (
        <span role={msg.ok ? 'status' : 'alert'} className={`text-ods-small ${msg.ok ? 'text-ods-success' : 'text-ods-danger'}`}>
          {msg.text}
        </span>
      ) : null}
      <Modal
        open={open}
        onClose={() => !pending && setOpen(false)}
        destructive
        title={`Withdraw pledge from ${code}?`}
        description="Any deposit you paid goes back to your wallet. You can join again while the pool is open."
        confirmLabel="Withdraw pledge"
        cancelLabel="Keep pledge"
        loading={pending}
        loadingText="Withdrawing…"
        onConfirm={() =>
          start(async () => {
            const r = await withdrawPledge(pledgeId);
            setMsg(r.ok ? { ok: true, text: r.message ?? 'Withdrawn' } : { ok: false, text: r.error });
            setOpen(false);
            if (r.ok) router.refresh();
          })
        }
      />
    </span>
  );
}

/** Copy pool share URL button in ODS style. */
export function OdsCopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      fullWidth
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        } catch {
          window.prompt('Copy this link', url);
        }
      }}
    >
      <span aria-live="polite">{copied ? '✓ Link copied' : 'Copy link to share'}</span>
    </Button>
  );
}

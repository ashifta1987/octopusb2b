'use client';
// 298 · "Request private dropshipping" drawer on the Shop product page: a merchant approved for dropshipping asks for their
// own stock of this product (a private pool). Only mounted for actor.privateDropship (never shown to anyone else).
import { useId, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle2, FileText, PackageCheck } from 'lucide-react';
import { Drawer } from '@octopus/ui/components/drawer';
import { Icon } from '@octopus/ui/icon';
import { COUNTRY_OPTIONS } from '@/app/ods/_lib/countries';
import type { ProductPageVM, SubmitPrivatePoolFn } from '../../_lib/types';

export const PRIVATE_META = {
  title: 'Request private dropshipping',
  promise: 'Your own stock in our warehouse, sold only by you',
  hint: 'Your own stock',
  ink: '#1F5F8B',
  tint: '#E8F2FA',
  border: '#B7D4EA',
  icon: PackageCheck,
};

const INPUT_CLS =
  'min-h-[44px] w-full rounded-[10px] border border-[#C3D0E2] bg-white px-3 py-2 text-[14px] text-[#231F20] placeholder:text-[#5A6475] focus:border-[#2A4D95] focus:outline-none';

function FieldWrap({ id, label, required, hint, error, children }: {
  id: string; label: string; required?: boolean; hint?: string; error?: string | null; children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold text-[#1A174A]">
        {label}
        {required ? <span className="text-[#B42318]"> *</span> : null}
      </label>
      {children}
      {hint && !error ? <p className="m-0 text-[12px] text-[#5A6475]">{hint}</p> : null}
      {error ? <p id={`${id}-err`} role="alert" className="m-0 text-[12px] font-semibold text-[#B42318]">{error}</p> : null}
    </div>
  );
}

export function PrivateDropshipDrawer({ open, onClose, product, defaultQty, defaultMarket, submit, demo }: {
  open: boolean;
  onClose: () => void;
  product: ProductPageVM;
  defaultQty: number;
  defaultMarket: string | null;
  submit?: SubmitPrivatePoolFn;
  demo?: boolean;
}) {
  const uid = useId();
  const [pending, start] = useTransition();
  const [qty, setQty] = useState(String(defaultQty > 0 ? defaultQty : ''));
  const [branding, setBranding] = useState<'no' | 'yes'>('no');
  const [market, setMarket] = useState(defaultMarket && /^[A-Z]{2}$/.test(defaultMarket) ? defaultMarket : '');
  const [note, setNote] = useState('');
  const [errs, setErrs] = useState<{ qty?: string; market?: string }>({});
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const formId = `${uid}-pp-form`;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(qty);
    const next: typeof errs = {};
    if (!/^\d+$/.test(qty.trim()) || n < 1) next.qty = 'Enter the quantity you want (1 or more).';
    if (!market) next.market = 'Choose the country you will sell in.';
    setErrs(next);
    setGlobalErr(null);
    if (next.qty || next.market) return;
    if (demo || !submit) { setDone('PP-DEMO'); return; }
    start(async () => {
      const r = await submit({ productId: product.id, quantity: n, branding: branding === 'yes', market, notes: note.trim() || undefined });
      if (r.ok) setDone(r.code);
      else setGlobalErr(r.error);
    });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={460}
      title={done ? 'Request sent' : PRIVATE_META.title}
      description={product.title}
      data-testid="drawer-private"
      footer={
        done ? (
          <div className="pp-v2-overlay flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className="min-h-[44px] rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[14px] font-semibold text-[#1A174A] hover:bg-[#F5F8FC]">
              Back to product
            </button>
          </div>
        ) : (
          <div className="pp-v2-overlay flex items-center justify-between gap-3">
            <button
              type="submit"
              form={formId}
              disabled={pending}
              data-testid="private-submit"
              style={{ backgroundColor: PRIVATE_META.ink }}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[10px] px-5 text-[14px] font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-60"
            >
              <Icon icon={PRIVATE_META.icon} size="sm" />
              {pending ? 'Sending…' : 'Send request'}
            </button>
            <button type="button" onClick={onClose} className="min-h-[44px] rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[14px] font-semibold text-[#1A174A] hover:bg-[#F5F8FC]">
              Cancel
            </button>
          </div>
        )
      }
    >
      <div className="pp-v2-overlay flex flex-col gap-4 text-[14px] text-[#231F20]">
        {done ? (
          <div role="status" className="flex flex-col gap-4 py-2" data-testid="private-done">
            <div className="flex items-start gap-3 rounded-[14px] border p-4" style={{ backgroundColor: PRIVATE_META.tint, borderColor: PRIVATE_META.border }}>
              <Icon icon={CheckCircle2} className="mt-0.5 shrink-0" style={{ color: PRIVATE_META.ink }} />
              <div className="min-w-0">
                <div className="pp-micro" style={{ color: PRIVATE_META.ink }} data-testid="private-done-code">Reference {done}</div>
                <h3 className="m-0 mt-1 text-[18px] font-semibold text-[#1A174A]">We are preparing your quote</h3>
                <p className="m-0 mt-1.5 text-[14px] text-[#231F20]">
                  We will send you a price per unit for this quantity, the free storage period and the storage terms. Nothing is
                  charged until you accept the quote and pay the stock invoice.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/account/dropship/private-stock"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] px-4 text-[14px] font-semibold text-white"
                style={{ backgroundColor: PRIVATE_META.ink }}
              >
                Track in My private stock
                <Icon icon={ArrowUpRight} size="sm" />
              </Link>
            </div>
          </div>
        ) : (
          <form id={formId} onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-testid="private-form">
            <div className="rounded-[12px] border p-3.5 text-[13px]" style={{ backgroundColor: PRIVATE_META.tint, borderColor: PRIVATE_META.border }}>
              <div className="font-semibold text-[#1A174A]">How private dropshipping works</div>
              <p className="m-0 mt-1 text-[#231F20]">
                You buy the stock up front. We keep it in our warehouse and ship your orders from it. Only you can see and sell
                it. You pay for storage after a free period.
              </p>
            </div>

            <FieldWrap id={`${uid}-pp-qty`} label="Quantity you want" required error={errs.qty} hint="Units in total. We quote a price for this quantity.">
              <input
                id={`${uid}-pp-qty`}
                name="quantity"
                inputMode="numeric"
                value={qty}
                onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))}
                aria-invalid={Boolean(errs.qty) || undefined}
                aria-describedby={errs.qty ? `${uid}-pp-qty-err` : undefined}
                className={INPUT_CLS}
                data-testid="private-qty"
              />
            </FieldWrap>

            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Your brand on the product or box?</legend>
              <div className="flex flex-wrap gap-4">
                {(['no', 'yes'] as const).map((v) => (
                  <label key={v} className="inline-flex min-h-[44px] items-center gap-2 text-[14px]">
                    <input
                      type="radio"
                      name="branding"
                      value={v}
                      checked={branding === v}
                      onChange={() => setBranding(v)}
                      className="size-5 accent-[#2A4D95]"
                      data-testid={`private-branding-${v}`}
                    />
                    {v === 'yes' ? 'Yes, with my brand' : 'No, plain product'}
                  </label>
                ))}
              </div>
            </fieldset>

            <FieldWrap id={`${uid}-pp-market`} label="Country you will sell in" required error={errs.market}>
              <select
                id={`${uid}-pp-market`}
                value={market}
                onChange={(e) => setMarket(e.target.value)}
                aria-invalid={Boolean(errs.market) || undefined}
                aria-describedby={errs.market ? `${uid}-pp-market-err` : undefined}
                className={INPUT_CLS}
                data-testid="private-market"
              >
                <option value="">Choose a country</option>
                {COUNTRY_OPTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </FieldWrap>

            <FieldWrap id={`${uid}-pp-note`} label="Note (optional)" hint="Colours, packaging, when you need it, anything else.">
              <textarea
                id={`${uid}-pp-note`}
                value={note}
                maxLength={2000}
                rows={3}
                onChange={(e) => setNote(e.target.value)}
                className={`${INPUT_CLS} min-h-[88px]`}
                data-testid="private-note"
              />
            </FieldWrap>
          </form>
        )}

        {globalErr ? (
          <div role="alert" className="flex items-start gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[13px] font-medium text-[#B42318]" data-testid="private-error">
            <Icon icon={FileText} size="sm" className="mt-0.5 shrink-0" />
            <span>{globalErr}</span>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}

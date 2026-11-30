'use client';

import { useId, useRef, useState, useSyncExternalStore, useTransition, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowUpRight,
  CheckCircle2,
  Droplets,
  FileText,
  FlaskConical,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import { Drawer } from '@octopus/ui/components/drawer';
import { Icon } from '@octopus/ui/icon';
import { formatMoney } from '@octopus/ui/format';
import { createClient } from '@/lib/supabase/client';
import { COUNTRY_OPTIONS } from '@/app/ods/_lib/countries';
import { uploadFile } from '@/app/account/sourcing/actions';
import { joinPool, startPool } from '@/app/(store)/pool/actions';
import { createBrandProject, type BrandPayload } from '@/app/(store)/request/brand/actions';
import { BRAND_SURFACES, localTodayIso, validateBrandFields } from '@/lib/brand-projects';
import { priceForQuantity } from '../../_lib/price';
import type {
  OpenPoolSummary,
  ProductPageVM,
  RequestPathKind,
  ShopActor,
  SubmitDropshipFn,
  SubmitRfqFn,
  SubmitSampleFn,
} from '../../_lib/types';
import { INCOTERM_EXPLAINERS, type IncotermCode } from './product-content';

const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `k${Date.now()}${Math.random().toString(36).slice(2)}`;
const subscribeNoop = () => () => {};
const getClientToday = () => localTodayIso();
const getServerToday = () => '';

export const DRAFT_KEY = (slug: string) => `octopus.pp.draft:${slug}`;

export type StoredDraft = {
  path: RequestPathKind;
  values: Record<string, unknown>;
};

export const PATH_META: Record<
  RequestPathKind,
  {
    title: string;
    shortTitle: string;
    promise: string;
    audience: string;
    ink: string;
    tint: string;
    border: string;
    submitLabel: string;
    icon: typeof Send;
  }
> = {
  rfq: {
    title: 'Apply for RFQ · Bulk order',
    shortTitle: 'Apply for RFQ',
    promise: 'Target price negotiated with the factory, answer in 24 h',
    audience: 'At or above MOQ',
    ink: '#2A4D95',
    tint: '#EBF1FB',
    border: '#C9D9F2',
    submitLabel: 'Apply for RFQ',
    icon: Send,
  },
  pool: {
    title: 'Request MOQ pool',
    shortTitle: 'MOQ pool',
    promise: 'Factory price by sharing a run with other buyers',
    audience: 'Below MOQ',
    ink: '#2A5E5B',
    tint: '#E6F4F3',
    border: '#A9D5D1',
    submitLabel: 'Reserve my quantity',
    icon: Users,
  },
  sample: {
    title: 'Order a sample',
    shortTitle: 'Sample',
    promise: 'Ships in 3 days, cost credited against the first order',
    audience: 'Evaluating',
    ink: '#15803D',
    tint: '#DCFCE7',
    border: '#86EFAC',
    submitLabel: 'Order a sample',
    icon: FlaskConical,
  },
  brand: {
    title: 'Request Make My Brand',
    shortTitle: 'Make My Brand',
    promise: 'Logo, box and manual produced with the run',
    audience: 'Private label',
    ink: '#942959',
    tint: '#F9EAF1',
    border: '#E8BFD2',
    submitLabel: 'Start a brand job',
    icon: Sparkles,
  },
  dropship: {
    title: 'Request dropshipping',
    shortTitle: 'Dropshipping',
    promise: 'No MOQ, no stock, white-label from Foshan',
    audience: 'Resellers',
    ink: '#563BA2',
    tint: '#EFEBFA',
    border: '#CBBEEC',
    submitLabel: 'Apply for dropship access',
    icon: Droplets,
  },
};

const RFQ_CUSTOM_OPTIONS = ['Logo print', 'Retail box', 'Custom colour', 'Manual', 'Market certification'] as const;
const CERT_OPTIONS = ['CE', 'FCC', 'RoHS', 'FDA', 'UL', 'ISO 9001'] as const;

type DoneState = {
  ref: string;
  headline: string;
  body: string;
  trackHref?: string;
  trackLabel?: string;
  extraHref?: string;
  extraLabel?: string;
};

type Props = {
  openPath: RequestPathKind | null;
  onSwitchPath: (next: RequestPathKind | null) => void;
  product: ProductPageVM;
  actor: ShopActor;
  quantity: number;
  onQuantityChange: (nextQty: number) => void;
  submitRfq?: SubmitRfqFn;
  submitSample?: SubmitSampleFn;
  submitDropship?: SubmitDropshipFn;
  demo?: boolean;
  restoredDraft?: StoredDraft | null;
  onClearDraft?: () => void;
};

function FieldWrap({
  id,
  label,
  required,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold text-[#1A174A]">
        {label}
        {required ? <span className="text-[#B42318]"> *</span> : null}
      </label>
      {children}
      {hint && !error ? <p className="m-0 text-[12px] text-[#5A6475]">{hint}</p> : null}
      {error ? (
        <p id={`${id}-err`} role="alert" className="m-0 text-[12px] font-semibold text-[#B42318]" data-testid={`err-${id}`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

const INPUT_CLS =
  'min-h-[44px] w-full rounded-[10px] border border-[#C3D0E2] bg-white px-3 py-2 text-[14px] text-[#231F20] placeholder:text-[#5A6475] focus:border-[#2A4D95] focus:outline-none';
const CHECK_CLS = 'size-5 shrink-0 rounded border-[#C3D0E2] accent-[#2A4D95]';

function CountrySelectField({
  id,
  name,
  value,
  onChange,
  hasError,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  hasError?: boolean;
}) {
  return (
    <select
      id={id}
      name={name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={hasError || undefined}
      aria-describedby={hasError ? `${id}-err` : undefined}
      className={INPUT_CLS}
    >
      <option value="">Choose destination country</option>
      {COUNTRY_OPTIONS.map(([code, label]) => (
        <option key={code} value={code}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function RequestPathDrawers({
  openPath,
  onSwitchPath,
  product: p,
  actor,
  quantity,
  onQuantityChange,
  submitRfq,
  submitSample,
  submitDropship,
  demo,
  restoredDraft,
  onClearDraft,
}: Props) {
  const uid = useId();
  const router = useRouter();
  const [renderNow] = useState(() => Date.now());
  const [done, setDone] = useState<DoneState | null>(null);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const idemRef = useRef(newKey());

  const dVals = restoredDraft && restoredDraft.path === openPath ? restoredDraft.values : {};

  // ── Shared / 5.1 RFQ state ──
  const [rfqQty, setRfqQty] = useState(() => String(dVals.qty ?? Math.max(1, quantity || p.moq)));
  const [rfqTarget, setRfqTarget] = useState(() => String(dVals.target ?? ''));
  const [rfqIncoterm, setRfqIncoterm] = useState<IncotermCode>(() => {
    const raw = String(dVals.incoterm ?? p.incoterm ?? 'FOB');
    return (['EXW', 'FOB', 'CIF', 'DDP'].includes(raw) ? raw : 'FOB') as IncotermCode;
  });
  const [rfqCountry, setRfqCountry] = useState(() => String(dVals.country ?? actor.country ?? ''));
  const [rfqCity, setRfqCity] = useState(() => String(dVals.city ?? ''));
  const [rfqCerts, setRfqCerts] = useState<string[]>(() => (Array.isArray(dVals.certs) ? dVals.certs.map(String) : []));
  const [rfqCustom, setRfqCustom] = useState<string[]>(() => (Array.isArray(dVals.custom) ? dVals.custom.map(String) : []));
  const [rfqNotes, setRfqNotes] = useState(() => String(dVals.notes ?? ''));
  const [rfqFiles, setRfqFiles] = useState<File[]>([]);

  // ── 5.2 MOQ Pool state ──
  const [poolChoice, setPoolChoice] = useState<string>(() => String(dVals.poolChoice ?? p.openPools[0]?.id ?? 'new'));
  const [poolCommitQty, setPoolCommitQty] = useState(() =>
    String(
      dVals.commitQty ??
        Math.max(
          p.openPools[0]?.minPledge ?? p.poolMinPledge ?? p.poolRules.minPledgeDefault ?? 100,
          Math.min(quantity > 0 ? quantity : 200, p.moq),
        ),
    ),
  );
  const [poolTargetQty, setPoolTargetQty] = useState(() => String(dVals.targetQty ?? Math.max(p.moq, p.tiers[0]?.minQty ?? p.moq)));
  const [poolDays, setPoolDays] = useState(() => String(dVals.days ?? (p.poolRules.defaultDays || 7)));
  const [poolMinPledge, setPoolMinPledge] = useState(() => String(Math.min(p.moq, p.poolMinPledge ?? p.poolRules.minPledgeDefault ?? 100)));
  const [poolVariant, setPoolVariant] = useState(() => String(dVals.variant ?? ''));
  const [poolMaxPrice, setPoolMaxPrice] = useState(() => String(dVals.maxPrice ?? ''));
  const [poolRollover, setPoolRollover] = useState(() => (typeof dVals.rollover === 'boolean' ? dVals.rollover : true));
  const [poolAddressId, setPoolAddressId] = useState<string>(actor.addresses?.[0]?.id ?? 'none');
  const [poolNewLine1, setPoolNewLine1] = useState(() => String(dVals.line1 ?? ''));
  const [poolNewCity, setPoolNewCity] = useState(() => String(dVals.city ?? ''));
  const [poolNewCountry, setPoolNewCountry] = useState(() => String(dVals.country ?? actor.country ?? ''));
  const poolCardEnabled = Boolean(actor.cardEnabled);
  const poolWalletEnabled = Boolean(actor.walletEnabled);
  const showPoolPayRadios = poolCardEnabled && poolWalletEnabled;
  const [poolPayChoice, setPoolPaySource] = useState<'wallet' | 'card'>(poolWalletEnabled || !poolCardEnabled ? 'wallet' : 'card');
  const poolPaySource: 'wallet' | 'card' = !poolCardEnabled ? 'wallet' : poolWalletEnabled ? poolPayChoice : 'card';
  const [poolTermsOk, setPoolTermsOk] = useState(true);

  // ── 5.3 Sample state ──
  const [sampleType, setSampleType] = useState<'standard' | 'branded'>(() => (dVals.sampleType === 'branded' ? 'branded' : 'standard'));
  const [samplePieces, setSamplePieces] = useState(() => String(dVals.pieces ?? '1'));
  const [sampleCourier, setSampleCourier] = useState(() => String(dVals.courier ?? 'DHL Express'));
  const [sampleBilling, setSampleBilling] = useState<'wallet' | 'buyer_account'>(() => (dVals.billing === 'buyer_account' ? 'buyer_account' : 'wallet'));
  const [sampleAccountNo, setSampleAccountNo] = useState(() => String(dVals.accountNo ?? ''));
  const [sampleCountry, setSampleCountry] = useState(() => String(dVals.country ?? actor.country ?? ''));
  const [sampleCity, setSampleCity] = useState(() => String(dVals.city ?? ''));
  const [sampleAddressLine, setSampleAddressLine] = useState(() => String(dVals.addressLine ?? actor.addresses?.[0]?.line1 ?? ''));
  const [sampleNotes, setSampleNotes] = useState(() => String(dVals.notes ?? ''));

  // ── 5.4 Make My Brand state ──
  const [brandName, setBrandName] = useState(() => String(dVals.brandName ?? ''));
  const [brandQty, setBrandQty] = useState(() => String(dVals.qty ?? p.moq));
  const [brandNeededBy, setBrandNeededBy] = useState(() => String(dVals.neededBy ?? ''));
  const [brandSurfaces, setBrandSurfaces] = useState<string[]>(() => (Array.isArray(dVals.surfaces) ? dVals.surfaces.map(String) : ['Logo on product']));
  const [brandColourway, setBrandColourway] = useState(() => String(dVals.colourway ?? ''));
  const [brandArtworkRoute, setBrandArtworkRoute] = useState<'send_ready' | 'design_for_me' | 'logo_only'>(
    () => (['send_ready', 'design_for_me', 'logo_only'].includes(String(dVals.artworkRoute)) ? dVals.artworkRoute : 'send_ready') as 'send_ready' | 'design_for_me' | 'logo_only',
  );
  const [brandPackaging, setBrandPackaging] = useState<'colour_box' | 'gift_box' | 'standard' | 'unsure'>(
    () => (['colour_box', 'gift_box', 'standard', 'unsure'].includes(String(dVals.packaging)) ? dVals.packaging : 'colour_box') as 'colour_box' | 'gift_box' | 'standard' | 'unsure',
  );
  const [brandCountry, setBrandCountry] = useState(() => String(dVals.country ?? actor.country ?? ''));
  const [brandDest, setBrandDest] = useState<'bulk' | 'warehouse'>(() => (dVals.dest === 'warehouse' ? 'warehouse' : 'bulk'));
  const [brandFiles, setBrandFiles] = useState<File[]>([]);
  const brandMinDate = useSyncExternalStore(subscribeNoop, getClientToday, getServerToday);

  // ── 5.5 Dropship state ──
  const [dsChannel, setDsChannel] = useState<'shopify' | 'woocommerce' | 'wix' | 'amazon' | 'ebay' | 'tiktok' | 'other'>(
    () => (['shopify', 'woocommerce', 'wix', 'amazon', 'ebay', 'tiktok', 'other'].includes(String(dVals.channel)) ? dVals.channel : 'shopify') as 'shopify' | 'woocommerce' | 'wix' | 'amazon' | 'ebay' | 'tiktok' | 'other',
  );
  const [dsStoreUrl, setDsStoreUrl] = useState(() => String(dVals.storeUrl ?? ''));
  const [dsOrdersMonth, setDsOrdersMonth] = useState(() => String(dVals.ordersMonth ?? '51-250'));
  const [dsBranding, setDsBranding] = useState<'neutral' | 'brand_label_insert' | 'make_my_brand'>(
    () => (['neutral', 'brand_label_insert', 'make_my_brand'].includes(String(dVals.branding)) ? dVals.branding : 'neutral') as 'neutral' | 'brand_label_insert' | 'make_my_brand',
  );
  const [dsPriceRule, setDsPriceRule] = useState(() => String(dVals.priceRule ?? '2.5x landed cost'));
  const [dsCarrier, setDsCarrier] = useState<'cheapest' | 'yunexpress' | '4px' | 'express'>(
    () => (['cheapest', 'yunexpress', '4px', 'express'].includes(String(dVals.carrier)) ? dVals.carrier : 'cheapest') as 'cheapest' | 'yunexpress' | '4px' | 'express',
  );

  if (!openPath) return null;

  const meta = PATH_META[openPath];
  const close = () => {
    setDone(null);
    setGlobalErr(null);
    setFieldErrors({});
    onSwitchPath(null);
  };

  const requireLoginRedirect = (path: RequestPathKind, values: Record<string, unknown>) => {
    try {
      sessionStorage.setItem(DRAFT_KEY(p.slug), JSON.stringify({ path, values } satisfies StoredDraft));
    } catch {
      /* ignore storage quota failures */
    }
    const nextUrl = `/p/${p.slug}?open=${path}#request`;
    router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
  };

  const managerLabel = actor.managerName || 'your Octopus sourcing manager';
  const selectedOpenPool: OpenPoolSummary | undefined = p.openPools.find((x) => x.id === poolChoice);

  const toggleArr = (arr: string[], val: string, set: (n: string[]) => void) => {
    set(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const handleRfqSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGlobalErr(null);
    const errs: Record<string, string> = {};
    const qtyNum = Number(rfqQty.replace(/,/g, ''));
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      errs.rfqQty = 'Enter a whole number quantity above 0.';
    } else if (qtyNum < p.moq) {
      errs.rfqQty = `Quantity is below the factory MOQ (${p.moq.toLocaleString('en-US')}). Raise it to ${p.moq.toLocaleString('en-US')} or reserve below MOQ in an MOQ pool.`;
    }
    if (rfqTarget.trim() && !/^\d+(\.\d{1,2})?$/.test(rfqTarget.trim())) {
      errs.rfqTarget = 'Enter a valid unit price in US$ (e.g. 2.85), or leave empty.';
    }
    if (!/^[A-Z]{2}$/.test(rfqCountry)) {
      errs.rfqCountry = 'Choose your destination country.';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    if (demo) {
      setGlobalErr('Example only: this preview fixture does not create live requests.');
      return;
    }
    if (!actor.signedIn) {
      requireLoginRedirect('rfq', {
        qty: rfqQty,
        target: rfqTarget,
        incoterm: rfqIncoterm,
        country: rfqCountry,
        city: rfqCity,
        certs: rfqCerts,
        custom: rfqCustom,
        notes: rfqNotes,
      });
      return;
    }
    if (!actor.canAct) {
      setGlobalErr(actor.reason ?? 'Your role can browse only. Ask your company owner for buyer access.');
      return;
    }
    if (!submitRfq) return;

    start(async () => {
      const r = await submitRfq({
        productId: p.id,
        quantity: qtyNum,
        targetPrice: rfqTarget.trim(),
        incoterm: rfqIncoterm,
        country: rfqCountry,
        city: rfqCity.trim(),
        certifications: rfqCerts,
        customisation: rfqCustom,
        notes: rfqNotes.trim(),
        idem: idemRef.current,
      });
      if (!r.ok) {
        if (r.field) {
          const map: Record<string, string> = { quantity: 'rfqQty', targetPrice: 'rfqTarget', country: 'rfqCountry' };
          setFieldErrors({ [map[r.field] ?? r.field]: r.error });
        } else {
          setGlobalErr(r.error);
        }
        return;
      }

      const fileWarnings: string[] = [];
      for (const file of rfqFiles) {
        const fd = new FormData();
        fd.set('kind', 'rfq');
        fd.set('id', r.id);
        fd.set('ref', r.code);
        fd.set('file_kind', 'spec');
        fd.set('file', file);
        const up = await uploadFile(fd);
        if (!up.ok) fileWarnings.push(`${file.name}: ${up.error}`);
      }
      idemRef.current = newKey();
      onClearDraft?.();
      setDone({
        ref: r.code,
        headline: `RFQ ${r.code} submitted`,
        body: `${r.managerName || managerLabel} has your request and will reply within 24 working hours with negotiated factory quotes (${rfqIncoterm}).${
          fileWarnings.length ? ` Note: ${fileWarnings.join('; ')} — you can upload files inside My account.` : ''
        }`,
        trackHref: `/account/requests/${encodeURIComponent(r.code)}`,
        trackLabel: `Open ${r.code} in My account`,
      });
    });
  };

  const handlePoolSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGlobalErr(null);
    const errs: Record<string, string> = {};
    const commitQty = Number(poolCommitQty.replace(/,/g, ''));
    const isNew = poolChoice === 'new' || !selectedOpenPool;
    const effectiveMinPledge = isNew ? Math.max(1, Number(poolMinPledge) || 1) : selectedOpenPool.minPledge;
    const effectiveTarget = Math.max(p.moq, Number(poolTargetQty) || p.moq);
    const daysNum = Number(poolDays);

    if (!Number.isInteger(commitQty) || commitQty < effectiveMinPledge) {
      errs.poolCommitQty = `Enter at least the minimum commitment of ${effectiveMinPledge.toLocaleString('en-US')} ${p.unitPlural}.`;
    }
    if (isNew && (!Number.isInteger(effectiveTarget) || effectiveTarget < p.moq)) {
      errs.poolTargetQty = `Target pool size must be at least MOQ (${p.moq.toLocaleString('en-US')}).`;
    }
    if (isNew && (!Number.isInteger(daysNum) || daysNum < p.poolRules.minDays || daysNum > p.poolRules.maxDays)) {
      errs.poolDays = `Duration must be between ${p.poolRules.minDays} and ${p.poolRules.maxDays} days.`;
    }
    if (!poolVariant.trim()) {
      errs.poolVariant = 'Enter the variant (e.g. colour, plug, or size).';
    }
    if (poolMaxPrice.trim() && !/^\d+(\.\d{1,2})?$/.test(poolMaxPrice.trim())) {
      errs.poolMaxPrice = 'Enter a valid US$ amount (e.g. 3.10), or leave empty.';
    }
    const useNewAddr = poolAddressId === 'new';
    if (useNewAddr && poolNewLine1.trim().length < 3) {
      errs.poolNewLine1 = 'Enter your delivery street address.';
    }
    if (useNewAddr && poolNewCity.trim().length < 2) {
      errs.poolNewCity = 'Enter your delivery city.';
    }
    if (useNewAddr && !/^[A-Z]{2}$/.test(poolNewCountry)) {
      errs.poolNewCountry = 'Choose your delivery country.';
    }
    if (!poolTermsOk) {
      errs.poolTermsOk = 'Agree to the Group Buy Terms to reserve your quantity.';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    if (demo) {
      setGlobalErr('Example only: this preview fixture does not reserve live pool quantities.');
      return;
    }
    if (!actor.signedIn) {
      requireLoginRedirect('pool', {
        poolChoice,
        commitQty: poolCommitQty,
        targetQty: poolTargetQty,
        days: poolDays,
        variant: poolVariant,
        maxPrice: poolMaxPrice,
        rollover: poolRollover,
        line1: poolNewLine1,
        city: poolNewCity,
        country: poolNewCountry,
      });
      return;
    }
    if (!actor.canAct) {
      setGlobalErr(actor.reason ?? 'Your role can browse only.');
      return;
    }

    start(async () => {
      const addrPayload = useNewAddr
        ? {
            addressId: 'new' as const,
            newAddress: { line1: poolNewLine1.trim(), city: poolNewCity.trim(), country: poolNewCountry },
          }
        : { addressId: poolAddressId === 'none' ? '' : poolAddressId };
      if (isNew) {
        const res = await startPool({
          productId: p.id,
          targetQty: effectiveTarget,
          days: daysNum,
          minPledge: effectiveMinPledge,
          qty: commitQty,
          ...addrPayload,
          paySource: poolPaySource,
          terms: true,
          variant: poolVariant.trim(),
          maxUnitPrice: poolMaxPrice.trim() || undefined,
          rolloverNext: poolRollover,
        });
        if (!res.ok) {
          setGlobalErr(res.error);
          return;
        }
        onClearDraft?.();
        const code = res.data?.code ?? '';
        setDone({
          ref: code || 'MOQ Pool',
          headline: `Pool ${code} started & quantity reserved`,
          body:
            poolPaySource === 'wallet'
              ? `Your commitment of ${commitQty.toLocaleString('en-US')} ${p.unitPlural} is locked with a refundable Wallet hold while other buyers join. Charged only when target fills; refunded in full on expiry.`
              : `Your commitment of ${commitQty.toLocaleString('en-US')} ${p.unitPlural} is reserved while other buyers join.`,
          trackHref: code ? `/shop/pools/${encodeURIComponent(code)}` : '/account/pools',
          trackLabel: code ? `View pool ${code}` : 'Open MOQ pools',
        });
      } else {
        const res = await joinPool({
          code: selectedOpenPool.code,
          poolId: selectedOpenPool.id,
          qty: commitQty,
          ...addrPayload,
          paySource: poolPaySource,
          terms: true,
          termsId: actor.termsId ?? null,
          variant: poolVariant.trim(),
          maxUnitPrice: poolMaxPrice.trim() || undefined,
          rolloverNext: poolRollover,
        });
        if (!res.ok) {
          setGlobalErr(res.error);
          return;
        }
        onClearDraft?.();
        setDone({
          ref: selectedOpenPool.code,
          headline: `Reserved in pool ${selectedOpenPool.code}`,
          body: `${res.message ?? 'Quantity reserved.'} Balance is payable only once the pool reaches ${selectedOpenPool.targetQty.toLocaleString('en-US')} ${p.unitPlural}.`,
          trackHref: `/shop/pools/${encodeURIComponent(selectedOpenPool.code)}`,
          trackLabel: `Open pool ${selectedOpenPool.code}`,
        });
      }
    });
  };

  const handleSampleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGlobalErr(null);
    const errs: Record<string, string> = {};
    const pcs = Number(samplePieces);
    if (!Number.isInteger(pcs) || pcs < 1 || pcs > 5) {
      errs.samplePieces = 'Sample quantity must be 1 to 5 units.';
    }
    if (!/^[A-Z]{2}$/.test(sampleCountry)) {
      errs.sampleCountry = 'Choose your delivery country.';
    }
    if (sampleCity.trim().length < 2) {
      errs.sampleCity = 'Enter delivery city.';
    }
    if (sampleAddressLine.trim().length < 4) {
      errs.sampleAddressLine = 'Enter street delivery address for courier dispatch.';
    }
    if (sampleBilling === 'buyer_account' && !sampleAccountNo.trim()) {
      errs.sampleAccountNo = 'Enter your courier account number or switch to Wallet billing.';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    if (demo) {
      setGlobalErr('Example only: this preview fixture does not submit sample orders.');
      return;
    }
    if (!actor.signedIn) {
      requireLoginRedirect('sample', {
        sampleType,
        pieces: samplePieces,
        courier: sampleCourier,
        billing: sampleBilling,
        accountNo: sampleAccountNo,
        country: sampleCountry,
        city: sampleCity,
        addressLine: sampleAddressLine,
        notes: sampleNotes,
      });
      return;
    }
    if (!actor.canAct) {
      setGlobalErr(actor.reason ?? 'Your role can browse only.');
      return;
    }
    if (!submitSample) return;

    start(async () => {
      const r = await submitSample({
        productId: p.id,
        productTitle: p.title,
        quantity: pcs,
        sampleType,
        courier: sampleCourier,
        courierBilling: sampleBilling,
        courierAccount: sampleAccountNo.trim(),
        addressLine: sampleAddressLine.trim(),
        country: sampleCountry,
        city: sampleCity.trim(),
        notes: sampleNotes.trim(),
        idem: idemRef.current,
      });
      if (!r.ok) {
        if (r.field) setFieldErrors({ [r.field === 'quantity' ? 'samplePieces' : r.field === 'country' ? 'sampleCountry' : r.field]: r.error });
        else setGlobalErr(r.error);
        return;
      }
      idemRef.current = newKey();
      onClearDraft?.();
      const code = r.code ?? r.id;
      setDone({
        ref: code,
        headline: `Sample request ${r.code ?? ''} received`.trim(),
        body: `Standard dispatch SLA: ships within 3 working days once verified by ${r.managerName || managerLabel}. Sample cost is credited in full against your first bulk order.`,
        trackHref: `/account/requests/${encodeURIComponent(code)}`,
        trackLabel: `Track sample ${r.code ?? ''}`.trim(),
      });
    });
  };

  const handleBrandSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGlobalErr(null);
    const errs: Record<string, string> = {};
    const vErrs = validateBrandFields({ brandName, artworkRoute: brandArtworkRoute, neededBy: brandNeededBy }, brandMinDate || localTodayIso());
    if (vErrs.brandName) errs.brandName = vErrs.brandName;
    if (vErrs.artworkRoute) errs.brandArtworkRoute = vErrs.artworkRoute;
    if (vErrs.neededBy) errs.brandNeededBy = vErrs.neededBy;
    const q = Number(brandQty.replace(/,/g, ''));
    if (brandQty.trim() && (!Number.isInteger(q) || q <= 0)) {
      errs.brandQty = 'Enter a whole number quantity above 0.';
    }
    if (!brandSurfaces.length) {
      errs.brandSurfaces = 'Select at least one item carrying your brand.';
    }
    if (brandDest === 'bulk' && !/^[A-Z]{2}$/.test(brandCountry)) {
      errs.brandCountry = 'Choose the target destination country.';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    if (demo) {
      setGlobalErr('Example only: this preview fixture does not start brand jobs.');
      return;
    }
    if (!actor.signedIn || !actor.orgId) {
      requireLoginRedirect('brand', {
        brandName,
        qty: brandQty,
        neededBy: brandNeededBy,
        surfaces: brandSurfaces,
        colourway: brandColourway,
        artworkRoute: brandArtworkRoute,
        packaging: brandPackaging,
        country: brandCountry,
        dest: brandDest,
      });
      return;
    }
    if (!actor.canAct) {
      setGlobalErr(actor.reason ?? 'Your role can browse only.');
      return;
    }

    start(async () => {
      try {
        const logoPaths: string[] = [];
        if (brandFiles.length > 0) {
          const sb = createClient();
          for (const f of brandFiles) {
            const path = `${actor.orgId}/${crypto.randomUUID()}-${f.name.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-60)}`;
            const up = await sb.storage.from('brand-logos').upload(path, f, { contentType: f.type || 'application/octet-stream' });
            if (up.error) throw new Error(`Could not upload ${f.name}: ${up.error.message}`);
            logoPaths.push(path);
          }
        }
        const primarySurface = BRAND_SURFACES.find((s) => brandSurfaces.includes(s.id));
        const method = brandArtworkRoute === 'design_for_me' ? 'unsure' : primarySurface?.method ?? 'pad';
        const noteLines = [
          `Brand: ${brandName.trim()}`,
          `Carries brand: ${brandSurfaces.join(', ')}`,
          `Artwork route: ${brandArtworkRoute.replace(/_/g, ' ')}`,
          brandNeededBy ? `Needed by: ${brandNeededBy}` : '',
        ].filter(Boolean);

        const payload: BrandPayload = {
          product_id: p.verified ? p.id : null,
          product_link: p.verified ? undefined : `${typeof window !== 'undefined' ? window.location.origin : ''}/p/${p.slug}`,
          quantity: String(q || p.moq),
          markets: brandCountry ? [brandCountry] : [],
          method,
          packaging: brandPackaging,
          colours: brandColourway.trim() || undefined,
          logo_paths: logoPaths,
          stock_destination: brandDest,
          bulk_country: brandDest === 'bulk' ? brandCountry || actor.country || 'US' : undefined,
          stores: [],
          note: noteLines.join(' · '),
          brand_name: brandName.trim(),
          needed_by: brandNeededBy.trim() || undefined,
          artwork_route: brandArtworkRoute,
          brand_carriers: brandSurfaces,
        };
        const res = await createBrandProject(payload);
        if (!res.ok) {
          if (res.code === 'BRAND_NAME_REQUIRED') setFieldErrors({ brandName: res.error });
          else if (res.code === 'ARTWORK_ROUTE_REQUIRED') setFieldErrors({ brandArtworkRoute: res.error });
          else if (res.code === 'NEEDED_BY_INVALID' || res.code === 'NEEDED_BY_PAST') setFieldErrors({ brandNeededBy: res.error });
          else if (res.code === 'BULK_COUNTRY_REQUIRED') setFieldErrors({ brandCountry: res.error });
          else setGlobalErr(res.error);
          return;
        }
        onClearDraft?.();
        setDone({
          ref: res.ref,
          headline: `Brand job ${res.ref} created`,
          body: `You will receive a digital proof in 3 working days from ${managerLabel}. Custom branding carries its own MOQ confirmed in your formal quote.`,
          trackHref: `/account/brand?project=${encodeURIComponent(res.ref)}`,
          trackLabel: `Open project ${res.ref}`,
        });
      } catch (err) {
        setGlobalErr(err instanceof Error ? err.message : 'Could not submit brand job.');
      }
    });
  };

  const handleDropshipSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGlobalErr(null);
    const errs: Record<string, string> = {};
    if (!dsStoreUrl.trim() || !/^(https?:\/\/)?[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(dsStoreUrl.trim())) {
      errs.dsStoreUrl = 'Enter a valid store domain or URL (e.g. https://mystore.myshopify.com).';
    }
    if (!dsOrdersMonth.trim()) {
      errs.dsOrdersMonth = 'Choose your estimated monthly order volume.';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    if (demo) {
      setGlobalErr('Example only: this preview fixture does not submit dropship setups.');
      return;
    }
    if (!actor.signedIn) {
      requireLoginRedirect('dropship', {
        channel: dsChannel,
        storeUrl: dsStoreUrl,
        ordersMonth: dsOrdersMonth,
        branding: dsBranding,
        priceRule: dsPriceRule,
        carrier: dsCarrier,
      });
      return;
    }
    if (!actor.canAct) {
      setGlobalErr(actor.reason ?? 'Your role can browse only.');
      return;
    }
    if (!submitDropship) return;

    start(async () => {
      const r = await submitDropship({
        productId: p.id,
        productTitle: p.title,
        salesChannel: dsChannel,
        storeUrl: dsStoreUrl.trim(),
        ordersPerMonth: dsOrdersMonth,
        parcelBranding: dsBranding,
        retailPriceRule: dsPriceRule.trim(),
        carrierPreference: dsCarrier,
        idem: idemRef.current,
      });
      if (!r.ok) {
        if (r.field) setFieldErrors({ [r.field === 'storeUrl' ? 'dsStoreUrl' : r.field]: r.error });
        else setGlobalErr(r.error);
        return;
      }
      idemRef.current = newKey();
      onClearDraft?.();
      const code = r.code ?? r.id;
      setDone({
        ref: code,
        headline: `Dropship request ${r.code ?? ''} activated`.trim(),
        body: `Dropshipping is active straight away for your company. ${r.managerName || managerLabel} will sync store inventory and carrier setup within 24 working hours.`,
        trackHref: '/account/dropship',
        trackLabel: 'Open Dropship workspace',
        extraHref: `/account/requests/${encodeURIComponent(code)}`,
        extraLabel: `View request ${r.code ?? ''}`.trim(),
      });
    });
  };

  // Live maths helpers inside drawers
  const rfqNum = Number(rfqQty.replace(/,/g, ''));
  const rfqBelowMoq = Number.isInteger(rfqNum) && rfqNum > 0 && rfqNum < p.moq;
  const rfqFeeText = p.rfqFeeCents ? ` · Includes ${formatMoney(p.rfqFeeCents / 100, { currency: p.currency })} sourcing fee from Wallet` : ' · No payment required';

  const commitNum = Math.max(0, Number(poolCommitQty.replace(/,/g, '')) || 0);
  const priceEval = priceForQuantity(
    p.tiers,
    poolChoice === 'new' ? Math.max(p.moq, Number(poolTargetQty) || p.moq) : (selectedOpenPool?.targetQty ?? p.moq),
    p.moq,
  );
  const estPoolUnitCents =
    poolChoice !== 'new' && selectedOpenPool?.poolPriceCents
      ? selectedOpenPool.poolPriceCents
      : priceEval.status === 'ok'
        ? priceEval.unitCents
        : (p.tiers[0]?.unitCents ?? null);
  const depositPct = poolChoice !== 'new' && selectedOpenPool ? selectedOpenPool.depositPct : p.poolRules.depositPct;
  const estDepositCents = estPoolUnitCents != null && commitNum > 0 ? Math.round((estPoolUnitCents * commitNum * depositPct) / 100) : null;

  const sampleFeeText =
    p.sampleCents == null ? 'Quoted before dispatch' : p.sampleCents === 0 ? 'Free' : formatMoney(p.sampleCents / 100, { currency: p.currency });

  const formId = `${uid}-${openPath}-form`;

  return (
    <Drawer
      open={Boolean(openPath)}
      onClose={close}
      width={460}
      title={done ? done.headline : meta.title}
      description={p.title}
      data-testid={`drawer-${openPath}`}
      footer={
        done ? (
          <div className="pp-v2-overlay flex flex-wrap gap-2">
            <button
              type="button"
              onClick={close}
              className="min-h-[44px] rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[14px] font-semibold text-[#1A174A] hover:bg-[#F5F8FC]"
            >
              Back to product
            </button>
          </div>
        ) : openPath === 'sample' && !p.samplesAvailable ? (
          <div className="pp-v2-overlay flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onSwitchPath('rfq')}
              style={{ backgroundColor: PATH_META.rfq.ink }}
              className="min-h-[44px] rounded-[10px] px-4 text-[14px] font-semibold text-white"
            >
              Ask for sample in Bulk RFQ
            </button>
          </div>
        ) : (
          <div className="pp-v2-overlay flex flex-col gap-2">
            {!actor.signedIn ? (
              <p className="m-0 text-[12px] text-[#5A6475]">
                Signed-out visitors can fill in every field — click submit to sign in and return straight to this filled form.
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <button
                type="submit"
                form={formId}
                disabled={pending}
                data-testid={`${openPath}-submit`}
                style={{ backgroundColor: meta.ink }}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[10px] px-5 text-[14px] font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-60"
              >
                <Icon icon={meta.icon} size="sm" />
                {pending ? 'Submitting…' : meta.submitLabel}
              </button>
              <button
                type="button"
                onClick={close}
                className="min-h-[44px] rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[14px] font-semibold text-[#1A174A] hover:bg-[#F5F8FC]"
              >
                Cancel
              </button>
            </div>
          </div>
        )
      }
    >
      <div className="pp-v2-overlay flex flex-col gap-4 text-[14px] text-[#231F20]">
        {restoredDraft && restoredDraft.path === openPath && !done ? (
          <div className="rounded-[10px] border border-[#86EFAC] bg-[#DCFCE7] px-3.5 py-2.5 text-[13px] font-medium text-[#15803D]" role="status">
            Welcome back — your filled form values were restored cleanly. Review and submit when ready.
          </div>
        ) : null}

        {done ? (
          <div role="status" className="flex flex-col gap-4 py-2" data-testid={`${openPath}-done`}>
            <div className="flex items-start gap-3 rounded-[14px] border p-4" style={{ backgroundColor: meta.tint, borderColor: meta.border }}>
              <Icon icon={CheckCircle2} className="mt-0.5 shrink-0" style={{ color: meta.ink }} />
              <div className="min-w-0">
                <div className="pp-micro" style={{ color: meta.ink }}>
                  Reference {done.ref}
                </div>
                <h3 className="m-0 mt-1 text-[18px] font-semibold text-[#1A174A]">{done.headline}</h3>
                <p className="m-0 mt-1.5 text-[14px] text-[#231F20]">{done.body}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              {done.trackHref ? (
                <Link
                  href={done.trackHref}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] px-4 text-[14px] font-semibold text-white"
                  style={{ backgroundColor: meta.ink }}
                >
                  {done.trackLabel ?? 'Track in My account'}
                  <Icon icon={ArrowUpRight} size="sm" />
                </Link>
              ) : null}
              {done.extraHref ? (
                <Link
                  href={done.extraHref}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[14px] font-semibold text-[#1A174A] hover:bg-[#F5F8FC]"
                >
                  {done.extraLabel}
                </Link>
              ) : null}
            </div>
          </div>
        ) : openPath === 'rfq' ? (
          <form id={formId} onSubmit={handleRfqSubmit} noValidate className="flex flex-col gap-4" data-testid="rfq-form">
            <div className="rounded-[12px] border border-[#C9D9F2] bg-[#EBF1FB] p-3.5 text-[13px]">
              <div className="font-semibold text-[#1A174A]">How we negotiate on your behalf</div>
              <ul className="m-0 mt-1.5 flex list-disc flex-col gap-1 ps-4 text-[#231F20]">
                <li>Your target price goes to the factory as our ask — we hold the price conversation, you stay out of it.</li>
                <li>The listed price is the starting price, not the ceiling of what we can reach on the right quantity.</li>
                <li>You see the best price with lead time and Incoterm before you commit.</li>
              </ul>
            </div>

            <FieldWrap id={`${uid}-rfq-qty`} label={`Quantity (${p.unitPlural})`} required hint={`Factory MOQ: ${p.moq.toLocaleString('en-US')} ${p.unitPlural}`} error={fieldErrors.rfqQty}>
              <input
                id={`${uid}-rfq-qty`}
                name="quantity"
                type="number"
                min={1}
                step={1}
                value={rfqQty}
                onChange={(e) => {
                  setRfqQty(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isInteger(n) && n > 0) onQuantityChange(n);
                }}
                aria-invalid={!!fieldErrors.rfqQty || undefined}
                aria-describedby={fieldErrors.rfqQty ? `${uid}-rfq-qty-err` : undefined}
                className={INPUT_CLS}
              />
            </FieldWrap>

            {rfqBelowMoq ? (
              <div
                className="flex flex-col gap-2 rounded-[12px] border border-[#A9D5D1] bg-[#E6F4F3] p-3.5 text-[13px] text-[#231F20]"
                data-testid="rfq-below-moq-pool-offer"
              >
                <p className="m-0 font-semibold text-[#2A5E5B]">
                  {rfqNum.toLocaleString('en-US')} {p.unitPlural} is below the {p.moq.toLocaleString('en-US')}-{p.unit} factory minimum.
                </p>
                <p className="m-0 text-[#231F20]">
                  Join or anchor an MOQ pool to order {rfqNum.toLocaleString('en-US')} {p.unitPlural} at pooled factory pricing, or raise your RFQ to MOQ.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onSwitchPath('pool')}
                    data-testid="rfq-switch-to-pool"
                    className="min-h-[44px] rounded-[10px] bg-[#2A5E5B] px-3.5 text-[13px] font-semibold text-white"
                  >
                    Switch to MOQ pool →
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRfqQty(String(p.moq));
                      onQuantityChange(p.moq);
                      setFieldErrors((prev) => ({ ...prev, rfqQty: '' }));
                    }}
                    className="min-h-[44px] rounded-[10px] border border-[#C3D0E2] bg-white px-3.5 text-[13px] font-semibold text-[#1A174A]"
                  >
                    Set to MOQ ({p.moq.toLocaleString('en-US')})
                  </button>
                </div>
              </div>
            ) : null}

            <FieldWrap id={`${uid}-rfq-target`} label={`Your target unit price (${p.currency})`} hint="Negotiation anchor per unit — our team pushes to match or beat this" error={fieldErrors.rfqTarget}>
              <input
                id={`${uid}-rfq-target`}
                name="targetPrice"
                inputMode="decimal"
                placeholder="Name your number"
                value={rfqTarget}
                onChange={(e) => setRfqTarget(e.target.value)}
                aria-invalid={!!fieldErrors.rfqTarget || undefined}
                aria-describedby={fieldErrors.rfqTarget ? `${uid}-rfq-target-err` : undefined}
                className={INPUT_CLS}
              />
            </FieldWrap>

            <FieldWrap id={`${uid}-rfq-incoterm`} label="Delivery term (Incoterm 2020)" hint={INCOTERM_EXPLAINERS[rfqIncoterm]}>
              <select
                id={`${uid}-rfq-incoterm`}
                name="incoterm"
                value={rfqIncoterm}
                onChange={(e) => setRfqIncoterm(e.target.value as IncotermCode)}
                className={INPUT_CLS}
              >
                <option value="FOB">FOB — Free On Board China port</option>
                <option value="CIF">CIF — Cost, Insurance & Freight to your port</option>
                <option value="DDP">DDP — Delivered Duty Paid to your door</option>
                <option value="EXW">EXW — Ex Works factory floor pickup</option>
              </select>
            </FieldWrap>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-rfq-country`} label="Destination country" required error={fieldErrors.rfqCountry}>
                <CountrySelectField id={`${uid}-rfq-country`} name="country" value={rfqCountry} onChange={setRfqCountry} hasError={!!fieldErrors.rfqCountry} />
              </FieldWrap>
              <FieldWrap id={`${uid}-rfq-city`} label="City or port">
                <input
                  id={`${uid}-rfq-city`}
                  name="city"
                  maxLength={80}
                  placeholder="e.g. Jebel Ali / Los Angeles"
                  value={rfqCity}
                  onChange={(e) => setRfqCity(e.target.value)}
                  className={INPUT_CLS}
                />
              </FieldWrap>
            </div>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Certifications required</legend>
              <div className="flex flex-wrap gap-2">
                {CERT_OPTIONS.map((cert) => {
                  const on = rfqCerts.includes(cert);
                  return (
                    <label
                      key={cert}
                      className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[10px] border px-3 text-[13px] font-medium"
                      style={{
                        borderColor: on ? '#2A4D95' : '#C3D0E2',
                        backgroundColor: on ? '#EBF1FB' : '#FFFFFF',
                        color: '#1A174A',
                      }}
                    >
                      <input type="checkbox" checked={on} onChange={() => toggleArr(rfqCerts, cert, setRfqCerts)} className={CHECK_CLS} />
                      {cert}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Customisation</legend>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {RFQ_CUSTOM_OPTIONS.map((opt) => (
                  <label key={opt} className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[13px] text-[#231F20]">
                    <input type="checkbox" checked={rfqCustom.includes(opt)} onChange={() => toggleArr(rfqCustom, opt, setRfqCustom)} className={CHECK_CLS} />
                    {opt}
                  </label>
                ))}
              </div>
            </fieldset>

            <FieldWrap id={`${uid}-rfq-notes`} label="Spec notes">
              <textarea
                id={`${uid}-rfq-notes`}
                rows={3}
                maxLength={2000}
                value={rfqNotes}
                onChange={(e) => setRfqNotes(e.target.value)}
                placeholder="Voltages, materials, plug types, carton markings, target inspection standard…"
                className="w-full rounded-[10px] border border-[#C3D0E2] bg-white px-3 py-2 text-[14px] text-[#231F20] placeholder:text-[#5A6475]"
              />
            </FieldWrap>

            <FieldWrap id={`${uid}-rfq-files`} label="Attach spec sheets, photos or artwork" hint="JPG, PNG, WEBP, PDF, Word or Excel up to 20 MB">
              <input
                id={`${uid}-rfq-files`}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.pdf,.docx,.xlsx"
                onChange={(e) => setRfqFiles(Array.from(e.target.files ?? []).slice(0, 5))}
                className="min-h-[44px] w-full rounded-[10px] border border-dashed border-[#C3D0E2] bg-[#F5F8FC] px-3 py-2 text-[13px] text-[#231F20]"
              />
              {rfqFiles.length > 0 ? <p className="m-0 text-[12px] text-[#5A6475]">{rfqFiles.map((f) => f.name).join(', ')}</p> : null}
            </FieldWrap>

            <p className="m-0 text-[12px] text-[#5A6475]">
              Quote from Octopus{rfqFeeText}. Confirmation within 24 working hours.
            </p>
          </form>
        ) : openPath === 'pool' ? (
          <form id={formId} onSubmit={handlePoolSubmit} noValidate className="flex flex-col gap-4" data-testid="pool-form">
            <div className="rounded-[12px] border border-[#A9D5D1] bg-[#E6F4F3] p-3.5 text-[13px]">
              <div className="font-semibold text-[#1A174A]">What happens to your money</div>
              <p className="m-0 mt-1 text-[#231F20]">
                Wallet credit equal to the commitment deposit
                {estDepositCents != null ? ` (estimated ${formatMoney(estDepositCents / 100, { currency: p.currency })} at ${depositPct}%)` : ''} is{' '}
                <strong>reserved</strong> on joining, charged only when the pool reaches target and the price locks, and released in full if the deadline passes.
              </p>
              {actor.signedIn && actor.walletAvailableCents != null ? (
                <p className="m-0 mt-1.5 text-[12px] font-semibold text-[#2A5E5B]">
                  Wallet available: {formatMoney(actor.walletAvailableCents / 100, { currency: p.currency })}
                </p>
              ) : null}
            </div>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-[13px] font-semibold text-[#1A174A]">Choose an open pool or anchor a new one</legend>
              <div className="flex flex-col gap-2.5">
                {p.openPools.map((pool) => {
                  const pct = pool.targetQty > 0 ? Math.min(100, Math.round((pool.filledQty / pool.targetQty) * 100)) : 0;
                  const daysLeft = Math.max(1, Math.ceil((Date.parse(pool.deadlineAt) - renderNow) / 86400000));
                  const checked = poolChoice === pool.id;
                  return (
                    <label
                      key={pool.id}
                      className="flex cursor-pointer flex-col gap-2 rounded-[12px] border p-3.5 transition-colors"
                      style={{
                        borderColor: checked ? '#2A5E5B' : '#DCE4EF',
                        backgroundColor: checked ? '#E6F4F3' : '#FFFFFF',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-semibold text-[#1A174A]">
                          <input
                            type="radio"
                            name="poolChoice"
                            value={pool.id}
                            checked={checked}
                            onChange={() => {
                              setPoolChoice(pool.id);
                              setPoolCommitQty((prev) => String(Math.max(pool.minPledge, Number(prev) || pool.minPledge)));
                            }}
                            className="size-4 accent-[#2A5E5B]"
                          />
                          <span className="pp-mono text-[13px]">{pool.code}</span>
                        </span>
                        <span className="text-[12px] font-semibold text-[#2A5E5B]">{daysLeft}d left</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#DCE4EF]">
                        <div className="h-full rounded-full bg-[#2A5E5B]" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="flex flex-wrap justify-between gap-2 text-[12px] text-[#5A6475] tabular-nums">
                        <span>
                          <strong className="text-[#1A174A]">{pool.filledQty.toLocaleString('en-US')}</strong> / {pool.targetQty.toLocaleString('en-US')} {p.unitPlural} · {pool.buyers}{' '}
                          {pool.buyers === 1 ? 'buyer' : 'buyers'}
                        </span>
                        <span className="font-semibold text-[#1A174A]">
                          {pool.poolPriceCents ? `From ${formatMoney(pool.poolPriceCents / 100, { currency: p.currency })}/${p.unit}` : 'Tiered pool rate'}
                        </span>
                      </div>
                    </label>
                  );
                })}

                <label
                  className="flex cursor-pointer items-start gap-2.5 rounded-[12px] border p-3.5"
                  style={{
                    borderColor: poolChoice === 'new' ? '#2A5E5B' : '#DCE4EF',
                    backgroundColor: poolChoice === 'new' ? '#E6F4F3' : '#FFFFFF',
                  }}
                >
                  <input
                    type="radio"
                    name="poolChoice"
                    value="new"
                    checked={poolChoice === 'new'}
                    onChange={() => setPoolChoice('new')}
                    className="mt-0.5 size-4 accent-[#2A5E5B]"
                  />
                  <div>
                    <div className="font-semibold text-[#1A174A]">Start a new pool</div>
                    <div className="text-[12px] text-[#5A6475]">Anchor a new shared production run and invite other buyers up to the deadline.</div>
                  </div>
                </label>
              </div>
            </fieldset>

            {poolChoice === 'new' ? (
              <div className="grid gap-3 rounded-[12px] border border-[#DCE4EF] bg-[#F5F8FC] p-3.5 sm:grid-cols-3">
                <FieldWrap id={`${uid}-pool-target`} label="Pool target qty" required error={fieldErrors.poolTargetQty}>
                  <input
                    id={`${uid}-pool-target`}
                    type="number"
                    min={p.moq}
                    value={poolTargetQty}
                    onChange={(e) => setPoolTargetQty(e.target.value)}
                    className={INPUT_CLS}
                  />
                </FieldWrap>
                <FieldWrap id={`${uid}-pool-days`} label="Days open" required error={fieldErrors.poolDays}>
                  <input
                    id={`${uid}-pool-days`}
                    type="number"
                    min={p.poolRules.minDays}
                    max={p.poolRules.maxDays}
                    value={poolDays}
                    onChange={(e) => setPoolDays(e.target.value)}
                    className={INPUT_CLS}
                  />
                </FieldWrap>
                <FieldWrap id={`${uid}-pool-min`} label="Min pledge">
                  <input
                    id={`${uid}-pool-min`}
                    type="number"
                    min={1}
                    max={p.moq}
                    value={poolMinPledge}
                    onChange={(e) => setPoolMinPledge(e.target.value)}
                    className={INPUT_CLS}
                  />
                </FieldWrap>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap
                id={`${uid}-pool-qty`}
                label={`Your commitment (${p.unitPlural})`}
                required
                hint={`Min pledge: ${(selectedOpenPool?.minPledge ?? (Number(poolMinPledge) || 1)).toLocaleString('en-US')}`}
                error={fieldErrors.poolCommitQty}
              >
                <input
                  id={`${uid}-pool-qty`}
                  name="commitment"
                  type="number"
                  min={1}
                  value={poolCommitQty}
                  onChange={(e) => setPoolCommitQty(e.target.value)}
                  className={INPUT_CLS}
                />
              </FieldWrap>
              <FieldWrap id={`${uid}-pool-variant`} label="Variant" required error={fieldErrors.poolVariant}>
                <input
                  id={`${uid}-pool-variant`}
                  name="variant"
                  maxLength={120}
                  placeholder="Colour, plug or size"
                  value={poolVariant}
                  onChange={(e) => setPoolVariant(e.target.value)}
                  className={INPUT_CLS}
                />
              </FieldWrap>
            </div>

            <FieldWrap id={`${uid}-pool-max`} label={`Target unit price (indicative) (${p.currency})`} hint="Leave empty for any pooled factory tier" error={fieldErrors.poolMaxPrice}>
              <input
                id={`${uid}-pool-max`}
                name="maxUnitPrice"
                inputMode="decimal"
                placeholder="e.g. 3.15"
                value={poolMaxPrice}
                onChange={(e) => setPoolMaxPrice(e.target.value)}
                className={INPUT_CLS}
              />
            </FieldWrap>

            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[13px] text-[#231F20]">
              <input type="checkbox" checked={poolRollover} onChange={(e) => setPoolRollover(e.target.checked)} className="size-5 accent-[#2A5E5B]" />
              Roll into the next pool if this one misses its deadline
            </label>

            <FieldWrap id={`${uid}-pool-addr`} label="Delivery address">
              <select id={`${uid}-pool-addr`} value={poolAddressId} onChange={(e) => setPoolAddressId(e.target.value)} className={INPUT_CLS}>
                {(actor.addresses ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {[a.label, a.line1, a.city, a.country].filter(Boolean).join(' · ')}
                  </option>
                ))}
                <option value="new">+ Add a new delivery address</option>
                <option value="none">Decide later (at settlement)</option>
              </select>
            </FieldWrap>

            {poolAddressId === 'new' ? (
              <div className="grid gap-3 rounded-[12px] border border-[#DCE4EF] bg-[#F5F8FC] p-3.5">
                <FieldWrap id={`${uid}-pool-line1`} label="Street address" required error={fieldErrors.poolNewLine1}>
                  <input id={`${uid}-pool-line1`} value={poolNewLine1} onChange={(e) => setPoolNewLine1(e.target.value)} placeholder="Street, building, warehouse" className={INPUT_CLS} />
                </FieldWrap>
                <div className="grid gap-3 sm:grid-cols-2">
                  <FieldWrap id={`${uid}-pool-city`} label="City" required error={fieldErrors.poolNewCity}>
                    <input id={`${uid}-pool-city`} value={poolNewCity} onChange={(e) => setPoolNewCity(e.target.value)} className={INPUT_CLS} />
                  </FieldWrap>
                  <FieldWrap id={`${uid}-pool-country`} label="Country" required error={fieldErrors.poolNewCountry}>
                    <CountrySelectField id={`${uid}-pool-country`} name="poolCountry" value={poolNewCountry} onChange={setPoolNewCountry} hasError={!!fieldErrors.poolNewCountry} />
                  </FieldWrap>
                </div>
              </div>
            ) : null}

            {showPoolPayRadios ? (
              <div className="flex flex-wrap gap-3 text-[13px]">
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                  <input type="radio" name="poolPay" checked={poolPaySource === 'wallet'} onChange={() => setPoolPaySource('wallet')} className="size-4 accent-[#2A5E5B]" />
                  Reserve deposit from Wallet
                </label>
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                  <input type="radio" name="poolPay" checked={poolPaySource === 'card'} onChange={() => setPoolPaySource('card')} className="size-4 accent-[#2A5E5B]" />
                  Pay deposit with Card
                </label>
              </div>
            ) : (
              <p className="m-0 rounded-[10px] border border-[#DCE4EF] bg-[#F5F8FC] px-3.5 py-2.5 text-[13px] text-[#1A174A]">
                {poolPaySource === 'wallet' ? (
                  <>
                    Deposit reserved from your <span className="font-semibold">Wallet</span>
                    {!poolWalletEnabled ? ' (wallet switched off)' : ''}.
                  </>
                ) : (
                  <>
                    Deposit paid with <span className="font-semibold">Card</span>.
                  </>
                )}
              </p>
            )}

            <FieldWrap id={`${uid}-pool-terms`} label="Group Buy Terms" error={fieldErrors.poolTermsOk}>
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[13px] text-[#231F20]">
                <input id={`${uid}-pool-terms`} type="checkbox" checked={poolTermsOk} onChange={(e) => setPoolTermsOk(e.target.checked)} className="size-5 accent-[#2A5E5B]" />
                <span>
                  I agree to the{' '}
                  <Link href="/pools/terms" target="_blank" className="font-semibold text-[#2A5E5B] underline underline-offset-4">
                    Group Buy Terms
                  </Link>
                </span>
              </label>
            </FieldWrap>
          </form>
        ) : openPath === 'sample' ? (
          !p.samplesAvailable ? (
            <div className="rounded-[12px] border border-[#DCE4EF] bg-[#F5F8FC] p-4 text-[14px]">
              <p className="m-0 font-semibold text-[#1A174A]">Standard off-the-shelf samples aren&apos;t listed for this product.</p>
              <p className="m-0 mt-1 text-[#5A6475]">Submit a bulk RFQ with your sample requirements and our sourcing team will confirm custom sample fees with the factory.</p>
            </div>
          ) : (
            <form id={formId} onSubmit={handleSampleSubmit} noValidate className="flex flex-col gap-4" data-testid="sample-form">
              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Sample type</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      ['standard', 'Standard sample', 'Factory unbranded production sample'],
                      ['branded', 'Branded with artwork', 'Printed with your logo / custom box'],
                    ] as const
                  ).map(([val, t, d]) => (
                    <label
                      key={val}
                      className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-[10px] border p-3"
                      style={{
                        borderColor: sampleType === val ? '#15803D' : '#C3D0E2',
                        backgroundColor: sampleType === val ? '#DCFCE7' : '#FFFFFF',
                      }}
                    >
                      <input type="radio" name="sampleType" checked={sampleType === val} onChange={() => setSampleType(val)} className="mt-1 size-4 accent-[#15803D]" />
                      <span>
                        <span className="block text-[13px] font-semibold text-[#1A174A]">{t}</span>
                        <span className="block text-[12px] text-[#5A6475]">{d}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-3 sm:grid-cols-2">
                <FieldWrap id={`${uid}-smp-qty`} label="Pieces" required hint="1 to 5 units" error={fieldErrors.samplePieces}>
                  <input
                    id={`${uid}-smp-qty`}
                    type="number"
                    min={1}
                    max={5}
                    value={samplePieces}
                    onChange={(e) => setSamplePieces(e.target.value)}
                    className={INPUT_CLS}
                  />
                </FieldWrap>
                <FieldWrap id={`${uid}-smp-courier`} label="Courier">
                  <select id={`${uid}-smp-courier`} value={sampleCourier} onChange={(e) => setSampleCourier(e.target.value)} className={INPUT_CLS}>
                    <option value="DHL Express">DHL Express (3–5 days)</option>
                    <option value="FedEx Priority">FedEx Priority</option>
                    <option value="UPS Express">UPS Express</option>
                    <option value="Aramex">Aramex</option>
                    <option value="Economy courier">Economy air parcel</option>
                  </select>
                </FieldWrap>
              </div>

              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Courier billing</legend>
                <div className="flex flex-wrap gap-4 text-[13px]">
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                    <input type="radio" name="courierBilling" checked={sampleBilling === 'wallet'} onChange={() => setSampleBilling('wallet')} className="size-4 accent-[#15803D]" />
                    Charge to my Octopus Wallet
                  </label>
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                    <input
                      type="radio"
                      name="courierBilling"
                      checked={sampleBilling === 'buyer_account'}
                      onChange={() => setSampleBilling('buyer_account')}
                      className="size-4 accent-[#15803D]"
                    />
                    My courier account
                  </label>
                </div>
              </fieldset>

              {sampleBilling === 'buyer_account' ? (
                <FieldWrap id={`${uid}-smp-acct`} label={`${sampleCourier} account number`} required error={fieldErrors.sampleAccountNo}>
                  <input
                    id={`${uid}-smp-acct`}
                    value={sampleAccountNo}
                    onChange={(e) => setSampleAccountNo(e.target.value)}
                    placeholder="e.g. 123456789"
                    className={INPUT_CLS}
                  />
                </FieldWrap>
              ) : null}

              <FieldWrap id={`${uid}-smp-addr`} label="Delivery address" required error={fieldErrors.sampleAddressLine}>
                <input
                  id={`${uid}-smp-addr`}
                  value={sampleAddressLine}
                  onChange={(e) => setSampleAddressLine(e.target.value)}
                  placeholder="Street, suite, floor or warehouse"
                  className={INPUT_CLS}
                />
              </FieldWrap>

              <div className="grid gap-3 sm:grid-cols-2">
                <FieldWrap id={`${uid}-smp-country`} label="Country" required error={fieldErrors.sampleCountry}>
                  <CountrySelectField id={`${uid}-smp-country`} name="sampleCountry" value={sampleCountry} onChange={setSampleCountry} hasError={!!fieldErrors.sampleCountry} />
                </FieldWrap>
                <FieldWrap id={`${uid}-smp-city`} label="City" required error={fieldErrors.sampleCity}>
                  <input id={`${uid}-smp-city`} value={sampleCity} onChange={(e) => setSampleCity(e.target.value)} className={INPUT_CLS} />
                </FieldWrap>
              </div>

              <FieldWrap id={`${uid}-smp-notes`} label="Sample notes">
                <input
                  id={`${uid}-smp-notes`}
                  value={sampleNotes}
                  onChange={(e) => setSampleNotes(e.target.value)}
                  placeholder="Colourway, plug standard, inspection request…"
                  className={INPUT_CLS}
                />
              </FieldWrap>

              {/* Spec 5.3 Cost table */}
              <div className="overflow-hidden rounded-[12px] border border-[#86EFAC] bg-[#DCFCE7]/50">
                <div className="bg-[#DCFCE7] px-3.5 py-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[#15803D]">Sample cost summary</div>
                <dl className="m-0 divide-y divide-[#86EFAC]/60 px-3.5 text-[13px]">
                  <div className="flex justify-between gap-2 py-2">
                    <dt className="text-[#5A6475]">Sample cost ({samplePieces} pc{samplePieces === '1' ? '' : 's'})</dt>
                    <dd className="m-0 font-semibold text-[#1A174A] tabular-nums">{sampleFeeText}</dd>
                  </div>
                  <div className="flex justify-between gap-2 py-2">
                    <dt className="text-[#5A6475]">Courier estimate ({sampleCourier})</dt>
                    <dd className="m-0 font-semibold text-[#1A174A]">{sampleBilling === 'buyer_account' ? 'Your account' : 'Confirmed before dispatch'}</dd>
                  </div>
                  <div className="flex justify-between gap-2 py-2">
                    <dt className="text-[#5A6475]">Credit against first bulk order</dt>
                    <dd className="m-0 font-semibold text-[#15803D] tabular-nums">{p.sampleCents ? `−${sampleFeeText}` : 'Full handling credit'}</dd>
                  </div>
                  <div className="flex justify-between gap-2 py-2.5 font-semibold">
                    <dt className="text-[#1A174A]">Payable now</dt>
                    <dd className="m-0 text-[#1A174A] tabular-nums">{sampleFeeText}</dd>
                  </div>
                </dl>
              </div>
            </form>
          )
        ) : openPath === 'brand' ? (
          <form id={formId} onSubmit={handleBrandSubmit} noValidate className="flex flex-col gap-4" data-testid="brand-form">
            <div className="rounded-[12px] border border-[#E8BFD2] bg-[#F9EAF1] p-3.5 text-[13px]">
              <div className="font-semibold text-[#1A174A]">What you get back</div>
              <p className="m-0 mt-1 text-[#231F20]">
                Digital proof in 3 working days → pre-production sample in your branding → branded run produced, QC photographed, shipped on your Incoterm.
              </p>
            </div>

            <FieldWrap id={`${uid}-br-name`} label="Brand name" required error={fieldErrors.brandName}>
              <input id={`${uid}-br-name`} name="brandName" value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder="e.g. Nordik Home" className={INPUT_CLS} />
            </FieldWrap>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-br-qty`} label={`Quantity (${p.unitPlural})`} error={fieldErrors.brandQty}>
                <input id={`${uid}-br-qty`} type="number" min={1} value={brandQty} onChange={(e) => setBrandQty(e.target.value)} className={INPUT_CLS} />
              </FieldWrap>
              <FieldWrap id={`${uid}-br-date`} label="Needed-by date" error={fieldErrors.brandNeededBy}>
                <input
                  id={`${uid}-br-date`}
                  name="neededBy"
                  type="date"
                  min={brandMinDate || undefined}
                  value={brandNeededBy}
                  onChange={(e) => setBrandNeededBy(e.target.value)}
                  className={INPUT_CLS}
                />
              </FieldWrap>
            </div>

            <FieldWrap id={`${uid}-br-surfaces`} label="What carries the brand" required error={fieldErrors.brandSurfaces}>
              <div id={`${uid}-br-surfaces`} className="grid gap-1.5 sm:grid-cols-2">
                {BRAND_SURFACES.map((s) => (
                  <label key={s.id} className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px] text-[#231F20]">
                    <input
                      type="checkbox"
                      checked={brandSurfaces.includes(s.id)}
                      onChange={() => toggleArr(brandSurfaces, s.id, setBrandSurfaces)}
                      className="size-5 accent-[#942959]"
                    />
                    {s.id}
                  </label>
                ))}
              </div>
            </FieldWrap>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-br-colour`} label="Product colourway">
                <input
                  id={`${uid}-br-colour`}
                  value={brandColourway}
                  onChange={(e) => setBrandColourway(e.target.value)}
                  placeholder="Pantone code or finish"
                  className={INPUT_CLS}
                />
              </FieldWrap>
              <FieldWrap id={`${uid}-br-pack`} label="Packaging style">
                <select id={`${uid}-br-pack`} value={brandPackaging} onChange={(e) => setBrandPackaging(e.target.value as typeof brandPackaging)} className={INPUT_CLS}>
                  <option value="colour_box">Branded colour box</option>
                  <option value="gift_box">Premium rigid gift box</option>
                  <option value="standard">Plain box with your sticker</option>
                  <option value="unsure">Ask sourcing manager</option>
                </select>
              </FieldWrap>
            </div>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-semibold text-[#1A174A]">Artwork route</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    ['send_ready', 'Send print-ready'],
                    ['design_for_me', 'Design it for me'],
                    ['logo_only', 'Logo file only'],
                  ] as const
                ).map(([val, lbl]) => (
                  <label
                    key={val}
                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[10px] border px-2.5 text-[12px] font-semibold"
                    style={{
                      borderColor: brandArtworkRoute === val ? '#942959' : '#C3D0E2',
                      backgroundColor: brandArtworkRoute === val ? '#F9EAF1' : '#FFFFFF',
                      color: '#1A174A',
                    }}
                  >
                    <input type="radio" name="artworkRoute" checked={brandArtworkRoute === val} onChange={() => setBrandArtworkRoute(val)} className="size-4 accent-[#942959]" />
                    {lbl}
                  </label>
                ))}
              </div>
              {fieldErrors.brandArtworkRoute ? (
                <p role="alert" className="m-0 mt-1.5 text-[12px] font-semibold text-[#B42318]" data-testid="err-brand-artwork-route">
                  {fieldErrors.brandArtworkRoute}
                </p>
              ) : null}
            </fieldset>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-br-dest`} label="Stock destination">
                <select id={`${uid}-br-dest`} value={brandDest} onChange={(e) => setBrandDest(e.target.value as 'bulk' | 'warehouse')} className={INPUT_CLS}>
                  <option value="bulk">Ship bulk to my country</option>
                  <option value="warehouse">Store at Octopus Warehouse (3PL)</option>
                </select>
              </FieldWrap>
              {brandDest === 'bulk' ? (
                <FieldWrap id={`${uid}-br-country`} label="Destination country" required error={fieldErrors.brandCountry}>
                  <CountrySelectField id={`${uid}-br-country`} name="brandCountry" value={brandCountry} onChange={setBrandCountry} hasError={!!fieldErrors.brandCountry} />
                </FieldWrap>
              ) : null}
            </div>

            <FieldWrap id={`${uid}-br-files`} label="Attach logo or artwork" hint="SVG, AI, EPS, PDF or PNG (up to 20 MB)">
              <div className="flex items-center gap-2 rounded-[10px] border border-dashed border-[#C3D0E2] bg-[#F5F8FC] px-3 py-2">
                <Icon icon={Upload} size="sm" className="shrink-0 text-[#5A6475]" />
                <input
                  id={`${uid}-br-files`}
                  type="file"
                  multiple
                  accept=".svg,.ai,.eps,.pdf,.png"
                  onChange={(e) => setBrandFiles(Array.from(e.target.files ?? []).slice(0, 5))}
                  className="w-full text-[13px] text-[#231F20]"
                />
              </div>
              {brandFiles.length > 0 ? <p className="m-0 text-[12px] text-[#5A6475]">{brandFiles.map((f) => f.name).join(', ')}</p> : null}
            </FieldWrap>

            <p className="m-0 rounded-[10px] border border-[#E8BFD2] bg-[#F9EAF1]/60 px-3 py-2 text-[12px] font-medium text-[#942959]">
              Branding carries its own MOQ, confirmed in your quote.
            </p>
          </form>
        ) : (
          <form id={formId} onSubmit={handleDropshipSubmit} noValidate className="flex flex-col gap-4" data-testid="dropship-form">
            <div className="rounded-[12px] border border-[#CBBEEC] bg-[#EFEBFA] p-3.5 text-[13px]">
              <div className="font-semibold text-[#1A174A]">White-label by default</div>
              <p className="m-0 mt-1 text-[#231F20]">
                The customer never sees the factory, the warehouse or Octopus; stock and prices sync back to your store. Dropshipping activates immediately with no waiting queue.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-ds-ch`} label="Sales channel">
                <select id={`${uid}-ds-ch`} value={dsChannel} onChange={(e) => setDsChannel(e.target.value as typeof dsChannel)} className={INPUT_CLS}>
                  <option value="shopify">Shopify</option>
                  <option value="woocommerce">WooCommerce</option>
                  <option value="wix">Wix</option>
                  <option value="amazon">Amazon</option>
                  <option value="ebay">eBay</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="other">Other storefront</option>
                </select>
              </FieldWrap>
              <FieldWrap id={`${uid}-ds-vol`} label="Orders per month" required error={fieldErrors.dsOrdersMonth}>
                <select id={`${uid}-ds-vol`} value={dsOrdersMonth} onChange={(e) => setDsOrdersMonth(e.target.value)} className={INPUT_CLS}>
                  <option value="1-50">1–50 orders / mo</option>
                  <option value="51-250">51–250 orders / mo</option>
                  <option value="251-1000">251–1,000 orders / mo</option>
                  <option value="1000+">1,000+ orders / mo</option>
                </select>
              </FieldWrap>
            </div>

            <FieldWrap id={`${uid}-ds-url`} label="Store URL" required error={fieldErrors.dsStoreUrl}>
              <input
                id={`${uid}-ds-url`}
                name="storeUrl"
                type="url"
                value={dsStoreUrl}
                onChange={(e) => setDsStoreUrl(e.target.value)}
                placeholder="https://mystore.myshopify.com"
                className={INPUT_CLS}
              />
            </FieldWrap>

            <FieldWrap id={`${uid}-ds-branding`} label="Branding on the parcel">
              <select id={`${uid}-ds-branding`} value={dsBranding} onChange={(e) => setDsBranding(e.target.value as typeof dsBranding)} className={INPUT_CLS}>
                <option value="neutral">Neutral white-label parcel</option>
                <option value="brand_label_insert">My brand on shipping label and packing insert</option>
                <option value="make_my_brand">Full private label via Make My Brand</option>
              </select>
            </FieldWrap>

            <div className="grid gap-3 sm:grid-cols-2">
              <FieldWrap id={`${uid}-ds-rule`} label="Retail price rule">
                <input
                  id={`${uid}-ds-rule`}
                  value={dsPriceRule}
                  onChange={(e) => setDsPriceRule(e.target.value)}
                  placeholder="e.g. 2.5x landed cost"
                  className={INPUT_CLS}
                />
              </FieldWrap>
              <FieldWrap id={`${uid}-ds-carrier`} label="Carrier preference">
                <select id={`${uid}-ds-carrier`} value={dsCarrier} onChange={(e) => setDsCarrier(e.target.value as typeof dsCarrier)} className={INPUT_CLS}>
                  <option value="cheapest">Best available tracked line</option>
                  <option value="yunexpress">YunExpress</option>
                  <option value="4px">4PX</option>
                  <option value="express">Express courier (DHL / FedEx)</option>
                </select>
              </FieldWrap>
            </div>
          </form>
        )}

        {globalErr ? (
          <div role="alert" className="flex items-start gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[13px] font-medium text-[#B42318]" data-testid="drawer-error">
            <Icon icon={FileText} size="sm" className="mt-0.5 shrink-0" />
            <span>{globalErr}</span>
          </div>
        ) : null}

        {actor.signedIn && !done ? (
          <div className="flex items-center gap-2 border-t border-[#DCE4EF] pt-3 text-[12px] text-[#5A6475]">
            <Icon icon={ShieldCheck} size="sm" className="shrink-0 text-[#15803D]" />
            <span>Protected under Hong Kong law · Octopus is the seller</span>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}

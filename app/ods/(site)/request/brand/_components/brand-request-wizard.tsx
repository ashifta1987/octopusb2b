'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Check, FileText, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { Icon } from '@octopus/ui/icon';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { createClient } from '@/lib/supabase/client';
import {
  BRAND_ARTWORK_ROUTE,
  BRAND_ARTWORK_ROUTE_OPTIONS,
  BRAND_SURFACES,
  localTodayIso,
  validateBrandFields,
  type BrandArtworkRoute,
  type BrandFieldErrors,
} from '@/lib/brand-projects';
import type { BrandProduct, MethodOpt } from '@/components/store/brand-request';
import { createBrandProject, type BrandPayload } from '@/app/(store)/request/brand/actions';

const PACKAGING = [
  { key: 'standard', name: 'Plain box with your label', body: 'Factory box with your sticker or printed label.' },
  { key: 'colour_box', name: 'Branded colour box', body: 'Retail box printed with your brand and product details.' },
  { key: 'gift_box', name: 'Premium gift box', body: 'Rigid box for gifting and higher price points.' },
  { key: 'unsure', name: 'Not sure yet', body: 'Your account manager suggests options.' },
];
const MARKETS: [string, string][] = [
  ['AE', 'UAE'],
  ['SA', 'Saudi Arabia'],
  ['KW', 'Kuwait'],
  ['QA', 'Qatar'],
  ['US', 'United States'],
  ['GB', 'United Kingdom'],
  ['DE', 'Germany'],
  ['AU', 'Australia'],
];
const STORES = ['Shopify', 'WooCommerce', 'Not yet'];
const LOGO = /\.(svg|ai|eps|pdf|png)$/i;
const STEP_NAMES = ['Product', 'Brand', 'Delivery and stores'];
const subscribeNoop = () => () => {};
const getClientToday = () => localTodayIso();
const getServerToday = () => '';

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'inline-flex min-h-11 items-center rounded-ods-pill border px-4 text-ods-table font-medium',
        on ? 'border-ods-navy bg-ods-navy text-white' : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
      )}
    >
      {children}
    </button>
  );
}

function OdsRadioCard({
  name,
  value,
  checked,
  onChange,
  title,
  body,
  extra,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  body?: string;
  extra?: React.ReactNode;
}) {
  return (
    <label
      className={cx(
        'flex min-h-11 cursor-pointer gap-3 rounded-ods-card border p-ods-pad-card transition-colors',
        checked ? 'border-ods-blue bg-ods-blue-tint ring-1 ring-ods-blue' : 'border-ods-line-strong bg-ods-surface hover:border-ods-navy',
      )}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="mt-1 size-4 shrink-0 accent-ods-blue" />
      <span className="min-w-0">
        <span className="block text-ods-body font-semibold text-ods-navy">{title}</span>
        {body ? <span className="mt-0.5 block text-ods-small text-ods-slate">{body}</span> : null}
        {extra}
      </span>
    </label>
  );
}

/**
 * ODS Make My Brand 3-step request wizard (`/request/brand`).
 * Preserves exact `createBrandProject` action, `brand-logos` private upload, `#mb-*` IDs, and `brand-*` testids.
 */
export function OdsBrandRequestWizard({
  products,
  methods,
  initialProduct,
  initialMethod,
  initialDsModel,
  initialDsTitle,
  orgId,
  mode,
  loginHref,
  countries,
}: {
  products: BrandProduct[];
  methods: MethodOpt[];
  initialProduct: string | null;
  initialMethod?: string | null;
  initialDsModel?: string | null;
  initialDsTitle?: string | null;
  orgId: string | null;
  mode: 'ready' | 'guest' | 'no-org';
  loginHref: string;
  countries: [string, string][];
}) {
  const defaultDsLink = initialDsModel ? `https://www.hostoctopus.com/account/dropship/catalogue?q=${encodeURIComponent(initialDsModel)}` : '';
  const defaultDsNote = initialDsModel ? `Dropship model no. ${initialDsModel}${initialDsTitle ? ` (${initialDsTitle})` : ''}` : '';
  const [step, setStep] = useState(0);
  const [productId, setProductId] = useState<string | null>(initialProduct);
  const [link, setLink] = useState(defaultDsLink);
  const [useLink, setUseLink] = useState(Boolean(initialDsModel && !initialProduct));
  const [qty, setQty] = useState('');
  const [markets, setMarkets] = useState<string[]>([]);
  const [brandName, setBrandName] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const minDate = useSyncExternalStore(subscribeNoop, getClientToday, getServerToday);
  const [artworkRoute, setArtworkRoute] = useState<BrandArtworkRoute | ''>('');
  const [brandCarriers, setBrandCarriers] = useState<string[]>([]);
  const [method, setMethod] = useState(initialMethod ?? '');
  const [packaging, setPackaging] = useState('');
  const [colours, setColours] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [dest, setDest] = useState<'warehouse' | 'bulk' | ''>('');
  const [bulkCountry, setBulkCountry] = useState('');
  const [stores, setStores] = useState<string[]>([]);
  const [note, setNote] = useState(defaultDsNote);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<BrandFieldErrors>({});
  const [done, setDone] = useState<string | null>(null);

  const toggle = (arr: string[], v: string, set: (x: string[]) => void) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const product = products.find((p) => p.id === productId) ?? null;
  const qtyOk = qty === '' || (/^\d+$/.test(qty) && +qty > 0);
  const todayIso = minDate || localTodayIso();
  const neededByLiveErr = neededBy.trim() ? validateBrandFields({ brandName: 'ok', artworkRoute: 'send_ready', neededBy }, todayIso).neededBy : undefined;
  const reasons = [
    [!(useLink ? /^https?:\/\/\S+/.test(link) : productId) && (useLink ? 'Paste a product link starting with https://' : 'Choose a product'), !qtyOk && 'Enter the quantity as a whole number', markets.length === 0 && 'Choose at least one target market'].filter(Boolean) as string[],
    [!brandName.trim() && 'Enter your brand name', !method && 'Choose a branding method', !artworkRoute && 'Choose an artwork route', !packaging && 'Choose packaging', files.length === 0 && 'Upload your logo', neededByLiveErr].filter(Boolean) as string[],
    [!dest && 'Choose where your stock goes', dest === 'bulk' && !bulkCountry && 'Choose the country for the bulk shipment', stores.length === 0 && 'Tell us about your store'].filter(Boolean) as string[],
  ];

  async function addFiles(list: FileList | null) {
    setFileErr(null);
    const picked = Array.from(list ?? []);
    for (const f of picked) {
      if (!LOGO.test(f.name)) {
        setFileErr(`${f.name}: use SVG, AI, EPS, PDF or PNG.`);
        return;
      }
      if (f.size > 20 * 1024 * 1024) {
        setFileErr(`${f.name}: files up to 20 MB.`);
        return;
      }
      if (/\.png$/i.test(f.name)) {
        const dims = await new Promise<{ w: number; h: number }>((res) => {
          const img = new Image();
          img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
          img.onerror = () => res({ w: 0, h: 0 });
          img.src = URL.createObjectURL(f);
        });
        if (Math.max(dims.w, dims.h) < 2000) {
          setFileErr(`${f.name} is ${dims.w} × ${dims.h} px. PNG logos need at least 2000 px on the long side, or send SVG, AI or PDF.`);
          return;
        }
      }
    }
    setFiles((x) => [...x, ...picked].slice(0, 5));
  }

  async function send() {
    if (!orgId) return;
    setErr(null);
    const vErrs = validateBrandFields({ brandName, artworkRoute, neededBy }, todayIso);
    if (Object.keys(vErrs).length > 0) {
      setFieldErrors(vErrs);
      setStep(1);
      return;
    }
    setFieldErrors({});
    const paths: string[] = [];
    try {
      const sb = createClient();
      for (const [i, f] of files.entries()) {
        setBusy(`Uploading logo ${i + 1} of ${files.length}…`);
        const path = `${orgId}/${crypto.randomUUID()}-${f.name.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-60)}`;
        const up = await sb.storage.from('brand-logos').upload(path, f, { contentType: f.type || 'application/octet-stream' });
        if (up.error) throw new Error(`Upload failed for ${f.name}: ${up.error.message}`);
        paths.push(path);
      }
      setBusy('Sending your request…');
      const payload: BrandPayload = {
        product_id: useLink ? null : productId,
        product_link: useLink ? link : undefined,
        quantity: qty || undefined,
        markets,
        brand_name: brandName.trim(),
        needed_by: neededBy.trim() || undefined,
        artwork_route: artworkRoute as BrandArtworkRoute,
        brand_carriers: brandCarriers,
        method,
        packaging,
        colours: colours || undefined,
        logo_paths: paths,
        stock_destination: dest as 'warehouse' | 'bulk',
        bulk_country: dest === 'bulk' ? bulkCountry : undefined,
        stores,
        note: note || undefined,
      };
      const r = await createBrandProject(payload);
      if (!r.ok) {
        if (r.code === 'BRAND_NAME_REQUIRED') { setFieldErrors({ brandName: r.error }); setStep(1); }
        else if (r.code === 'ARTWORK_ROUTE_REQUIRED') { setFieldErrors({ artworkRoute: r.error }); setStep(1); }
        else if (r.code === 'NEEDED_BY_INVALID' || r.code === 'NEEDED_BY_PAST') { setFieldErrors({ neededBy: r.error }); setStep(1); }
        throw new Error(r.error);
      }
      setDone(r.ref);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send the request.');
    } finally {
      setBusy(null);
    }
  }

  if (done) {
    return (
      <Card className="p-ods-pad-card text-center" data-testid="brand-success">
        <span aria-hidden="true" className="mx-auto grid size-12 place-items-center rounded-full bg-ods-success-tint text-ods-success">
          <Icon icon={Check} />
        </span>
        <h2 className="m-0 mt-3 text-ods-h2 font-bold text-ods-navy">Request sent</h2>
        <p className="m-0 mt-1 text-ods-body text-ods-text">
          Your brand project reference is <b className="text-ods-navy tabular-nums" data-testid="brand-ref">{done}</b>. Your account manager has been told and sends a proof and a quote before you pay anything.
        </p>
        <div className="mt-5">
          <Link href={`/account/brand?project=${done}`} className={buttonClass('primary')}>
            Open my brand project
          </Link>
        </div>
      </Card>
    );
  }

  const section = (title: string, n: number) => (
    <div className="flex items-center justify-between gap-2 border-b border-ods-line pb-2">
      <h3 className="m-0 text-ods-body font-bold text-ods-navy">{title}</h3>
      <button
        type="button"
        onClick={() => setStep(n)}
        className="min-h-11 px-2 text-ods-small font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0"
      >
        Edit
      </button>
    </div>
  );

  return (
    <Card data-testid="brand-wizard">
      <div className="flex flex-col gap-6">
        {mode === 'guest' ? (
          <div className="rounded-ods-control border border-ods-info bg-ods-info-tint px-4 py-3 text-ods-table text-ods-navy">
            Sign in to send a brand request.{' '}
            <Link href={loginHref} className="inline-flex min-h-11 items-center font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0">
              Sign in or create an account
            </Link>
            .
          </div>
        ) : null}
        {mode === 'no-org' ? (
          <div className="rounded-ods-control border border-ods-warning bg-ods-warning-tint px-4 py-3 text-ods-table text-ods-navy">
            Please{' '}
            <Link href="/welcome/setup" className="font-semibold text-ods-info underline underline-offset-4">
              complete your company profile
            </Link>{' '}
            before sending requests.
          </div>
        ) : null}

        <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0" aria-label="Progress">
          {STEP_NAMES.map((n, i) => (
            <li key={n} aria-current={i === step ? 'step' : undefined}>
              <div className={cx('h-1.5 rounded-full', i <= step ? 'bg-ods-blue' : 'bg-ods-line')} />
              <div className={cx('mt-2 text-ods-small', i === step ? 'font-bold text-ods-navy' : 'text-ods-slate')}>
                <span className="tabular-nums">{i + 1}</span> · {n}
              </div>
            </li>
          ))}
        </ol>

        {step === 0 ? (
          <div className="flex flex-col gap-6">
            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Product{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              {!useLink ? (
                <div className="grid grid-cols-2 gap-3 ods-tablet:grid-cols-3" data-testid="brand-products">
                  {products.map((p) => (
                    <label
                      key={p.id}
                      className={cx(
                        'cursor-pointer overflow-hidden rounded-ods-card border transition-colors',
                        productId === p.id ? 'border-ods-blue ring-2 ring-ods-blue' : 'border-ods-line-strong hover:border-ods-navy',
                      )}
                    >
                      <input type="radio" name="product" value={p.id} checked={productId === p.id} onChange={() => setProductId(p.id)} className="sr-only" />
                      <div className="relative aspect-square bg-ods-canvas">
                        {/* eslint-disable-next-line @next/next/no-img-element -- product media */}
                        {p.image_url ? <img src={p.image_url} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" /> : null}
                        {productId === p.id ? (
                          <span className="absolute top-2 end-2 grid size-6 place-items-center rounded-full bg-ods-blue text-white">
                            <Icon icon={Check} size="xs" />
                          </span>
                        ) : null}
                      </div>
                      <div className="p-2.5 text-ods-small font-semibold text-ods-navy line-clamp-2">{p.title}</div>
                    </label>
                  ))}
                </div>
              ) : (
                <Input placeholder="https://…" value={link} onChange={(e) => setLink(e.target.value)} aria-label="Product link" />
              )}
              <button
                type="button"
                className="mt-2 min-h-11 text-ods-small font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0"
                onClick={() => setUseLink((x) => !x)}
              >
                {useLink ? 'Choose from verified products instead' : 'I have a product link'}
              </button>
              <p className="m-0 mt-1 text-ods-small text-ods-slate">Only products from verified suppliers can be branded. A link is checked by your account manager first.</p>
            </fieldset>

            <div className="grid gap-4 ods-tablet:grid-cols-2">
              <Field id="mb-qty" label="Quantity (units)">
                <Input
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="Your account manager confirms the minimum"
                />
              </Field>
            </div>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Target markets{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="flex flex-wrap gap-2">
                {MARKETS.map(([c, n]) => (
                  <Chip key={c} on={markets.includes(c)} onClick={() => toggle(markets, c, setMarkets)}>
                    {n}
                  </Chip>
                ))}
              </div>
            </fieldset>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="flex flex-col gap-6">
            <div className="grid gap-4 ods-tablet:grid-cols-2">
              <Field id="mb-brand-name" label="Brand name" required error={fieldErrors.brandName}>
                <Input
                  name="brandName"
                  maxLength={120}
                  value={brandName}
                  onChange={(e) => {
                    setBrandName(e.target.value);
                    if (fieldErrors.brandName) setFieldErrors((x) => ({ ...x, brandName: undefined }));
                  }}
                  placeholder="e.g. Nordik Home"
                />
              </Field>
              <Field id="mb-needed-by" label="Needed-by date" error={fieldErrors.neededBy ?? neededByLiveErr}>
                <Input
                  name="neededBy"
                  type="date"
                  min={minDate || undefined}
                  value={neededBy}
                  onChange={(e) => {
                    setNeededBy(e.target.value);
                    if (fieldErrors.neededBy) setFieldErrors((x) => ({ ...x, neededBy: undefined }));
                  }}
                />
              </Field>
            </div>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Artwork route{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="grid gap-3 ods-tablet:grid-cols-3">
                {BRAND_ARTWORK_ROUTE_OPTIONS.map((opt) => (
                  <OdsRadioCard
                    key={opt.value}
                    name="artworkRoute"
                    value={opt.value}
                    checked={artworkRoute === opt.value}
                    onChange={() => {
                      setArtworkRoute(opt.value);
                      if (fieldErrors.artworkRoute) setFieldErrors((x) => ({ ...x, artworkRoute: undefined }));
                    }}
                    title={opt.label}
                  />
                ))}
              </div>
              {fieldErrors.artworkRoute ? (
                <p className="m-0 mt-1.5 text-ods-small font-medium text-ods-danger" role="alert">
                  {fieldErrors.artworkRoute}
                </p>
              ) : null}
            </fieldset>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">What carries the brand</legend>
              <div className="grid gap-2 ods-tablet:grid-cols-2" data-testid="brand-carriers">
                {BRAND_SURFACES.map((s) => {
                  const on = brandCarriers.includes(s.id);
                  return (
                    <label
                      key={s.id}
                      className={cx(
                        'flex min-h-11 cursor-pointer items-center gap-3 rounded-ods-card border px-4 py-2.5 text-ods-body transition-colors',
                        on ? 'border-ods-blue bg-ods-blue-tint text-ods-navy ring-1 ring-ods-blue' : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
                      )}
                    >
                      <input
                        type="checkbox"
                        name="brandCarriers"
                        value={s.id}
                        checked={on}
                        onChange={() => toggle(brandCarriers, s.id, setBrandCarriers)}
                        className="size-4 shrink-0 accent-ods-blue"
                      />
                      <span className="font-medium">{s.id}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Branding method{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="grid gap-3 ods-tablet:grid-cols-2">
                {[...methods, { key: 'unsure', name: 'Not sure yet', body: 'Your account manager recommends what works for this product.', moq: null, days: null }].map(
                  (m) => (
                    <OdsRadioCard
                      key={m.key}
                      name="method"
                      value={m.key}
                      checked={method === m.key}
                      onChange={() => setMethod(m.key)}
                      title={m.name}
                      body={m.body}
                      extra={
                        m.key !== 'unsure' ? (
                          <span className="mt-1 block text-ods-small text-ods-slate">
                            Minimum {m.moq ? `${m.moq.toLocaleString('en-US')} units` : 'to be confirmed'} · extra time {m.days ?? 'to be confirmed'}
                          </span>
                        ) : null
                      }
                    />
                  ),
                )}
              </div>
            </fieldset>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Packaging{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="grid gap-3 ods-tablet:grid-cols-2">
                {PACKAGING.map((p) => (
                  <OdsRadioCard key={p.key} name="packaging" value={p.key} checked={packaging === p.key} onChange={() => setPackaging(p.key)} title={p.name} body={p.body} />
                ))}
              </div>
            </fieldset>

            <div>
              <label htmlFor="mb-logo" className="mb-2 block text-ods-label font-semibold text-ods-navy">
                Your logo{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </label>
              <label
                htmlFor="mb-logo"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void addFiles(e.dataTransfer.files);
                }}
                data-testid="logo-drop"
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-ods-card border-2 border-dashed border-ods-slate/70 bg-ods-canvas p-6 text-center hover:border-ods-navy"
              >
                <Icon icon={FileText} size="lg" className="text-ods-blue" />
                <span className="font-semibold text-ods-navy">Drop your logo here or choose a file</span>
                <span className="text-ods-small text-ods-slate">SVG, AI, EPS, PDF, or PNG at least 2000 px · up to 20 MB</span>
              </label>
              <input id="mb-logo" type="file" multiple accept=".svg,.ai,.eps,.pdf,.png" className="sr-only" onChange={(e) => void addFiles(e.target.files)} />
              {fileErr ? (
                <p className="m-0 mt-1.5 text-ods-small font-medium text-ods-danger" role="alert">
                  {fileErr}
                </p>
              ) : null}
              {files.length > 0 ? (
                <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0">
                  {files.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-ods-control border border-ods-line bg-ods-surface px-3 py-2 text-ods-table">
                      <span className="truncate">{f.name}</span>
                      <button
                        type="button"
                        className="min-h-11 px-2 text-ods-small font-semibold text-ods-danger ods-tablet:min-h-0"
                        onClick={() => setFiles((x) => x.filter((_, k) => k !== i))}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="m-0 mt-2 flex items-center gap-1.5 text-ods-small text-ods-slate">
                <Icon icon={ShieldCheck} size="xs" />
                Your files are private: only you, your account manager and the approved proof go to the factory.
              </p>
            </div>

            <Field id="mb-col" label="Brand colours">
              <Input value={colours} onChange={(e) => setColours(e.target.value)} placeholder="Pantone or hex codes, e.g. Pantone 2945 C" />
            </Field>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="flex flex-col gap-6">
            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Where does your stock go?{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="grid gap-3 ods-tablet:grid-cols-2">
                <OdsRadioCard
                  name="dest"
                  value="warehouse"
                  checked={dest === 'warehouse'}
                  onChange={() => setDest('warehouse')}
                  title="Octopus warehouse"
                  body="Kept as your stock and shipped order by order from your store."
                />
                <OdsRadioCard
                  name="dest"
                  value="bulk"
                  checked={dest === 'bulk'}
                  onChange={() => setDest('bulk')}
                  title="Bulk to a country"
                  body="Cartons shipped to your own warehouse or distributor."
                />
              </div>
              {dest === 'bulk' ? (
                <div className="mt-3 max-w-[320px]">
                  <Field id="mb-country" label="Country">
                    <Select value={bulkCountry} onChange={(e) => setBulkCountry(e.target.value)}>
                      <option value="">Select country</option>
                      {countries.map(([c, n]) => (
                        <option key={c} value={c}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              ) : null}
            </fieldset>

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
                Your store{' '}
                <span aria-hidden="true" className="text-ods-danger">
                  *
                </span>
              </legend>
              <div className="flex flex-wrap gap-2">
                {STORES.map((s) => (
                  <Chip
                    key={s}
                    on={stores.includes(s)}
                    onClick={() =>
                      setStores(
                        s === 'Not yet'
                          ? ['Not yet']
                          : [...stores.filter((x) => x !== 'Not yet' && x !== s), ...(stores.includes(s) ? [] : [s])],
                      )
                    }
                  >
                    {s}
                  </Chip>
                ))}
              </div>
            </fieldset>

            <Field id="mb-note" label="Anything else?">
              <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Deadline, inspiration, questions" />
            </Field>

            <div className="flex flex-col gap-4 rounded-ods-control border border-ods-line p-4" data-testid="brand-summary">
              <div>
                {section('Product', 0)}
                <p className="m-0 mt-2 text-ods-table text-ods-text">
                  {useLink ? link : product?.title}
                  {qty ? ` · ${(+qty).toLocaleString('en-US')} units` : ''} · {markets.map((m) => MARKETS.find(([c]) => c === m)?.[1]).join(', ')}
                </p>
              </div>
              <div>
                {section('Brand', 1)}
                <p className="m-0 mt-2 text-ods-table text-ods-text">
                  {[
                    brandName.trim(),
                    [...methods, { key: 'unsure', name: 'Not sure yet' }].find((m) => m.key === method)?.name,
                    artworkRoute ? BRAND_ARTWORK_ROUTE[artworkRoute] : '',
                    brandCarriers.length ? brandCarriers.join(', ') : '',
                    PACKAGING.find((p) => p.key === packaging)?.name,
                    `${files.length} logo file${files.length === 1 ? '' : 's'}`,
                    colours,
                    neededBy ? `Needed by ${neededBy}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>

            <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-4 text-ods-table">
              <div className="flex items-center justify-between font-semibold text-ods-navy">
                <span className="flex items-center gap-2">
                  Make My Brand request
                  <span className="rounded-ods-pill bg-ods-info-tint px-2 py-0.5 text-[11px] font-bold text-ods-info uppercase">New</span>
                </span>
                <span>Free</span>
              </div>
              <p className="m-0 mt-1 text-ods-text">Your account manager sends a quote with the final price, delivery date and shipping before you pay anything. Duty and import tax are paid by our shipping partner and included in the shipping price.</p>
            </div>
          </div>
        ) : null}

        {err ? (
          <p role="alert" className="m-0 rounded-ods-control border border-ods-danger bg-ods-danger-tint px-4 py-3 text-ods-table text-ods-danger">
            {err}
          </p>
        ) : null}

        {reasons[step].length > 0 ? (
          <p className="m-0 text-ods-small text-ods-slate" data-testid="next-reason">
            To continue: {reasons[step].join(' · ')}.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0 || !!busy}>
            Back
          </Button>
          {step < 2 ? (
            <Button variant="primary" disabled={reasons[step].length > 0} onClick={() => setStep((s) => s + 1)} data-testid="brand-next">
              Next
            </Button>
          ) : mode === 'ready' ? (
            <Button
              variant="primary"
              disabled={reasons[2].length > 0 || reasons[1].length > 0 || reasons[0].length > 0 || !!busy}
              loading={!!busy}
              loadingText={busy ?? 'Sending…'}
              onClick={send}
              data-testid="brand-send"
            >
              Send request
            </Button>
          ) : (
            <Link href={loginHref} className={buttonClass('primary')}>
              Sign in to send
            </Link>
          )}
        </div>

        <p className="m-0 text-ods-small text-ods-slate">You get a reference number right away. Follow it in My account › Make My Brand.</p>
      </div>
    </Card>
  );
}

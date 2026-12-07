'use client';

import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';
import {
  Award,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ImageIcon,
  Layers,
  Minus,
  Package,
  Play,
  Plus,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Icon } from '@octopus/ui/icon';
import { Money } from '@octopus/ui/components/money';
import { Tabs } from '@octopus/ui/components/tabs';
import { cx } from '@octopus/ui/cx';
import { formatMoney } from '@octopus/ui/format';
import { priceForQuantity } from '../../_lib/price';
import type {
  AddToCartFn,
  LoadSimilarFn,
  ProductPageVM,
  RequestPathKind,
  ShopActor,
  SubmitDropshipFn,
  SubmitPrivatePoolFn,
  SubmitRfqFn,
  SubmitSampleFn,
} from '../../_lib/types';
import { useMiniCart } from '../../../_components/mini-cart';
import { ShopCard } from '../../../_components/shop-card';
import { cartTabHref, isCartNotReady, type CartAddFn, type QuoteAddFn } from '../../../cart/_lib/cart-ui';
import { INCOTERM_CARDS, buildBuyerGuideSections, type IncotermCode } from './product-content';
import { DRAFT_KEY, PATH_META, type StoredDraft } from './request-path-drawers';
import { PRIVATE_META } from './private-dropship-drawer';
import { SimilarProducts } from './similar-products';
import './product-page-v2.css';

const RequestPathDrawers = dynamic(() => import('./request-path-drawers').then((m) => m.RequestPathDrawers));
const PrivateDropshipDrawer = dynamic(() => import('./private-dropship-drawer').then((m) => m.PrivateDropshipDrawer));

export type ProductPageViewProps = {
  product: ProductPageVM;
  actor: ShopActor;
  submitRfq?: SubmitRfqFn;
  submitSample?: SubmitSampleFn;
  submitDropship?: SubmitDropshipFn;
  /** 298: only passed on the signed-in Shop page; the option shows only when actor.privateDropship is true */
  submitPrivatePool?: SubmitPrivatePoolFn;
  addToCart?: AddToCartFn;
  quoteAdd?: QuoteAddFn;
  cartAdd?: CartAddFn;
  loadSimilar?: LoadSimilarFn;
  onView?: (productId: string) => Promise<void>;
  initialQuantity?: number;
  openQuote?: boolean;
  openPathInitial?: RequestPathKind | null;
  demo?: boolean;
  estimatePanel?: ReactNode;
};

const n = (x: number) => x.toLocaleString('en-US');
const leadText = (days: number | null | undefined) => (days != null && days > 0 ? `${days} days` : 'Not set');
const PATH_ORDER: RequestPathKind[] = ['rfq', 'pool', 'sample', 'brand', 'dropship'];
const PATH_HINTS: Record<RequestPathKind, string> = {
  rfq: 'Best unit rate',
  pool: 'Below MOQ',
  sample: 'Evaluate first',
  brand: 'OEM / logo',
  dropship: '1+ units',
};

function factText(v: string | null | undefined): string {
  const s = (v ?? '').trim();
  return s || 'Not set';
}

export function ProductPageView({
  product: p,
  actor,
  submitRfq,
  submitSample,
  submitDropship,
  submitPrivatePool,
  addToCart,
  quoteAdd,
  loadSimilar,
  onView,
  initialQuantity,
  openQuote,
  openPathInitial,
  demo,
  estimatePanel,
}: ProductPageViewProps) {
  const mini = useMiniCart();
  const [qty, setQty] = useState(String(initialQuantity ?? p.moq));
  const [openPath, setOpenPath] = useState<RequestPathKind | null>(openPathInitial ?? (openQuote ? 'rfq' : null));
  const [restoredDraft, setRestoredDraft] = useState<StoredDraft | null>(null);
  const [privateOpen, setPrivateOpen] = useState(false);
  // approved dropship merchants only: for everyone else the option is absent (not disabled)
  const showPrivate = Boolean(actor.signedIn && actor.privateDropship && (submitPrivatePool || demo));
  const [videoOpen, setVideoOpen] = useState(false);
  const [mobileAccordion, setMobileAccordion] = useState<string>('details');
  const [openFaqs, setOpenFaqs] = useState<Record<number, boolean>>({ 0: true, 1: true });
  const [showSticky, setShowSticky] = useState(false);
  const [cartPending, startCart] = useTransition();
  const [cartMsg, setCartMsg] = useState<{ ok: boolean; text: string; href?: string } | null>(null);
  const heroWatchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onView?.(p.id).catch(() => {});
  }, [onView, p.id]);

  // Sync deep links (#request / #sample / ?quote=1 / ?open=) + restore guest draft after sign-in return
  useEffect(() => {
    const sync = () => {
      const h = window.location.hash;
      const sp = new URLSearchParams(window.location.search);
      const qOpen = sp.get('open');
      if (qOpen && PATH_ORDER.includes(qOpen as RequestPathKind)) {
        setOpenPath(qOpen as RequestPathKind);
      } else if (h === '#request') {
        setOpenPath('rfq');
      } else if (h === '#sample' && p.samplesAvailable) {
        setOpenPath('sample');
      }
      try {
        const raw = sessionStorage.getItem(DRAFT_KEY(p.slug));
        if (raw) {
          const parsed = JSON.parse(raw) as StoredDraft;
          if (parsed && PATH_ORDER.includes(parsed.path)) {
            setRestoredDraft(parsed);
            setOpenPath(parsed.path);
          }
          // Consume draft once restored into React state so later visits/tabs start clean
          sessionStorage.removeItem(DRAFT_KEY(p.slug));
        }
      } catch {
        /* ignore malformed sessionStorage */
      }
    };
    const t = window.setTimeout(sync, 0);
    window.addEventListener('hashchange', sync);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('hashchange', sync);
    };
  }, [p.slug, p.samplesAvailable]);

  // Show sticky order bar once buyer scrolls past the price panel
  useEffect(() => {
    const update = () => {
      const el = heroWatchRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setShowSticky(rect.bottom < 140 || window.scrollY > 950);
    };
    const t = window.setTimeout(update, 0);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  const clearDraft = () => {
    setRestoredDraft(null);
    try {
      sessionStorage.removeItem(DRAFT_KEY(p.slug));
    } catch {
      /* ignore */
    }
  };

  const rawQtyNum = Number(qty.replace(/,/g, ''));
  const quantity = Number.isInteger(rawQtyNum) && rawQtyNum > 0 ? rawQtyNum : p.moq;
  const priceResult = useMemo(
    () => priceForQuantity(p.tiers, qty.trim() === '' ? null : rawQtyNum, p.moq),
    [p.tiers, p.moq, qty, rawQtyNum],
  );
  const qtyOk = priceResult.status === 'ok' || priceResult.status === 'no-tiers';
  const sortedTiers = useMemo(() => [...p.tiers].filter((t) => t.unitCents > 0).sort((a, b) => a.minQty - b.minQty), [p.tiers]);
  const fromCents = sortedTiers.length ? Math.min(...sortedTiers.map((t) => t.unitCents)) : null;
  const topTier = sortedTiers[sortedTiers.length - 1] ?? null;
  const activeUnitCents = priceResult.status === 'ok' ? priceResult.unitCents : (sortedTiers[0]?.unitCents ?? fromCents);
  const activeTotalCents = activeUnitCents != null && rawQtyNum > 0 && Number.isInteger(rawQtyNum) ? activeUnitCents * rawQtyNum : null;
  const activeIncoterm: IncotermCode = (['EXW', 'FOB', 'CIF', 'DDP'].includes(p.incoterm ?? '') ? p.incoterm : 'FOB') as IncotermCode;

  const sampleText = !p.samplesAvailable
    ? 'Not offered'
    : p.sampleCents == null
      ? 'On request'
      : p.sampleCents === 0
        ? 'Free'
        : `From ${formatMoney(p.sampleCents / 100, { currency: p.currency })}`;

  const addCartReason = !actor.canAct
    ? (actor.reason ?? 'Your role can browse only.')
    : !qtyOk
      ? `Raise quantity to MOQ (${n(p.moq)}) to add to quote cart.`
      : undefined;

  const handleAddToCart = () => {
    const legacyAdd = async () => {
      if (!addToCart) return;
      const r = await addToCart(p.id, quantity);
      setCartMsg(r.ok ? { ok: true, text: `Added to quote cart (${r.count}).`, href: cartTabHref('quote') } : { ok: false, text: r.error });
    };
    startCart(async () => {
      setCartMsg(null);
      if (!quoteAdd) return legacyAdd();
      const r = await quoteAdd({ productId: p.id, qty: quantity });
      if (isCartNotReady(r)) return legacyAdd();
      if (!r.ok) return setCartMsg({ ok: false, text: r.message });
      const added = `${p.title} × ${n(quantity)} added to Get a quote`;
      if (mini) mini.show(r.cart, added);
      setCartMsg({ ok: true, text: `${added}.`, href: cartTabHref('quote') });
    });
  };

  const quickPicks = useMemo(() => {
    const set = new Set<number>([p.moq, ...sortedTiers.map((t) => t.minQty)]);
    return [...set].filter((x) => x > 0).sort((a, b) => a - b).slice(0, 4);
  }, [p.moq, sortedTiers]);

  const guide = useMemo(
    () =>
      buildBuyerGuideSections({
        title: p.title,
        moq: p.moq,
        unitPlural: p.unitPlural,
        incoterm: activeIncoterm,
        factoryCode: p.factoryCode,
      }),
    [p.title, p.moq, p.unitPlural, activeIncoterm, p.factoryCode],
  );

  const mainImage = p.images[0] ?? null;

  // ── Shared Tab/Accordion panels (zero duplication between desktop tabs and mobile accordion) ──
  const detailsPanel = (
    <div className="min-h-[320px] rounded-[16px] border border-[#DCE4EF] bg-white p-5 md:p-6">
      <h3 className="m-0 text-[18px] font-semibold text-[#1A174A]">Product overview & sourcing highlights</h3>
      {p.sellingPoints.length > 0 ? (
        <ul className="m-0 mt-3 grid gap-2 p-0 sm:grid-cols-2">
          {p.sellingPoints.map((pt, i) => (
            <li key={i} className="flex items-start gap-2.5 rounded-[10px] bg-[#F5F8FC] p-3 text-[14px] text-[#231F20]">
              <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#1A174A] text-[11px] font-semibold text-white">
                {i + 1}
              </span>
              <span>{pt}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {p.description ? (
        <p className="m-0 mt-4 max-w-[75ch] whitespace-pre-line text-[15px] leading-relaxed text-[#231F20]">{p.description}</p>
      ) : (
        <p className="m-0 mt-4 text-[14px] text-[#5A6475]">Full factory datasheet and detailed bill of materials are sent directly inside your RFQ response.</p>
      )}
    </div>
  );

  const specsPanel = (
    <div className="min-h-[320px] rounded-[16px] border border-[#DCE4EF] bg-white p-5 md:p-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-[18px] font-semibold text-[#1A174A]">Technical specifications</h3>
        <span className="text-[12px] text-[#5A6475]">Indicative factory datasheet · confirmed on quote</span>
      </div>
      {p.specs.length > 0 || p.logistics.productSizeMm || p.logistics.netWeight ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[14px]" data-testid="specs-table">
            <caption className="sr-only">{p.title} technical specifications</caption>
            <thead>
              <tr className="border-b border-[#DCE4EF] bg-[#F5F8FC] text-left text-[12px] font-semibold uppercase tracking-[0.06em] text-[#5A6475]">
                <th scope="col" className="w-[38%] px-4 py-2.5">Specification</th>
                <th scope="col" className="px-4 py-2.5">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCE4EF]">
              {p.specs.map((s, i) => (
                <tr key={s.name + i}>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium text-[#5A6475]">{s.name}</th>
                  <td className="px-4 py-2.5 text-[#231F20]">{s.value}</td>
                </tr>
              ))}
              {p.logistics.productSizeMm ? (
                <tr>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium text-[#5A6475]">Product dimensions</th>
                  <td className="px-4 py-2.5 text-[#231F20]">{p.logistics.productSizeMm}</td>
                </tr>
              ) : null}
              {p.logistics.netWeight ? (
                <tr>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium text-[#5A6475]">Net weight</th>
                  <td className="px-4 py-2.5 text-[#231F20]">{p.logistics.netWeight}</td>
                </tr>
              ) : null}
              {p.logistics.grossWeight ? (
                <tr>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium text-[#5A6475]">Gross weight</th>
                  <td className="px-4 py-2.5 text-[#231F20]">{p.logistics.grossWeight}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-0 text-[14px] text-[#5A6475]">Ask for engineering drawings and material tolerances inside your bulk RFQ.</p>
      )}
    </div>
  );

  const customisePanel = (
    <div className="min-h-[320px] rounded-[16px] border border-[#DCE4EF] bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="m-0 text-[18px] font-semibold text-[#1A174A]">OEM customisation & Make My Brand</h3>
          <p className="m-0 mt-1 text-[14px] text-[#5A6475]">
            Add logo printing, custom Pantone finishes, retail colour boxes, manuals or compliance labels directly into the factory production run.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpenPath('brand')}
          style={{ backgroundColor: PATH_META.brand.ink }}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-[10px] px-4 text-[14px] font-semibold text-white"
        >
          <Icon icon={Sparkles} size="sm" />
          Start a brand job
        </button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {p.customise.map((c) => (
          <div key={c.value} className="rounded-[12px] border border-[#DCE4EF] bg-[#F5F8FC] p-4">
            <div className="font-semibold text-[#1A174A]">{c.label}</div>
            <p className="m-0 mt-1 text-[13px] text-[#5A6475]">{c.description}</p>
            <p className="m-0 mt-2 text-[12px] font-medium text-[#942959]">{c.minimum}</p>
          </div>
        ))}
      </div>
    </div>
  );

  const shippingPanel = (
    <div className="min-h-[320px] rounded-[16px] border border-[#DCE4EF] bg-white p-5 md:p-6">
      <h3 className="m-0 text-[18px] font-semibold text-[#1A174A]">Export packing, Incoterms & customs</h3>
      <dl className="m-0 mt-3 divide-y divide-[#DCE4EF] text-[14px]">
        {[
          ['Ships from', p.shipsFrom],
          ['Default Incoterm', `${activeIncoterm} China (Incoterms 2020) — selectable in RFQ`],
          ['Lead time', leadText(p.leadDays)],
          ['HS code', p.hsCode ? `${p.hsCode} — indicative only; the customs broker confirms the code at clearance.` : 'Not set — confirmed during quoting'],
          ['Carton dimensions', factText(p.logistics.cartonSizeMm)],
          ['Qty per master carton', factText(p.logistics.qtyPerCarton ?? p.packing)],
          ['Colour box size', factText(p.logistics.colourBoxMm)],
        ].map(([k, v]) => (
          <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
            <dt className="font-medium text-[#5A6475]">{k}</dt>
            <dd className="m-0 text-right font-semibold text-[#1A174A]">{v}</dd>
          </div>
        ))}
      </dl>
      {p.shippingNotes.map((note) => (
        <p key={note} className="m-0 mt-3 text-[13px] text-[#5A6475]">{note}</p>
      ))}
    </div>
  );

  const similarTabPanel = (
    <div className="min-h-[320px] rounded-[16px] border border-[#DCE4EF] bg-white p-5 md:p-6">
      <h3 className="m-0 mb-4 text-[18px] font-semibold text-[#1A174A]">Similar sourcing products</h3>
      <SimilarProducts productId={p.id} categoryId={p.categoryId} load={loadSimilar} canAct={actor.canAct} demo={demo} />
    </div>
  );

  const tabItems = [
    { id: 'details', label: 'Details', panel: detailsPanel, testId: 'tab-details' },
    { id: 'specifications', label: 'Specifications', panel: specsPanel, testId: 'tab-specifications' },
    { id: 'customise', label: 'Customise', panel: customisePanel, testId: 'tab-customise' },
    { id: 'shipping', label: 'Shipping and duties', panel: shippingPanel, testId: 'tab-shipping' },
    { id: 'similar', label: 'Similar products', panel: () => similarTabPanel, testId: 'tab-similar' },
  ];

  return (
    <div className={cx('pp-v2 relative', actor.area === 'shop' ? 'pb-28 md:pb-20' : 'pb-24 md:pb-20')} data-testid="product-page">
      {/* 4.1 Breadcrumb */}
      <div className="border-b border-[#DCE4EF] bg-[#F5F8FC]">
        <div className="pp-wrap py-3">
          <Breadcrumbs items={p.breadcrumbs} />
        </div>
      </div>

      {/* 4.2 Hero Two Columns, 44px desktop gap */}
      <section className="pp-wrap pt-6 pb-8 md:pt-8 md:pb-10" aria-label="Product overview">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-[44px]">
          {/* LEFT COLUMN (max 660px) */}
          <div className="flex min-w-0 flex-1 flex-col gap-5 lg:max-w-[660px]">
            {/* Single 1:1 product image — NO gallery strip, NO thumbnails, hover zoom, top-left badges */}
            <div
              className="group relative overflow-hidden rounded-[16px] border border-[#DCE4EF] bg-[#E9EFF7]"
              data-testid="product-hero-image"
            >
              <div className="absolute top-3 start-3 z-10 flex flex-wrap gap-2">
                {p.verified ? (
                  <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#1A174A] px-2.5 py-1 text-[12px] font-semibold text-white shadow-sm">
                    <Icon icon={ShieldCheck} size="xs" />
                    Verified supplier
                  </span>
                ) : null}
                {p.samplesAvailable ? (
                  <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#15803D] px-2.5 py-1 text-[12px] font-semibold text-white shadow-sm">
                    <Icon icon={Check} size="xs" />
                    Samples available
                  </span>
                ) : null}
              </div>

              {mainImage ? (
                <div className="aspect-square max-h-[450px] w-full overflow-hidden bg-white md:max-h-none">
                  <Image
                    src={mainImage.src}
                    alt={mainImage.alt}
                    width={660}
                    height={660}
                    priority
                    fetchPriority="high"
                    unoptimized={mainImage.unoptimized}
                    sizes="(min-width: 1024px) 660px, 100vw"
                    className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-105"
                  />
                </div>
              ) : (
                <div
                  role="img"
                  aria-label={`${p.title}: no photo yet`}
                  className="grid aspect-square max-h-[450px] w-full place-items-center bg-[#E9EFF7] text-[#5A6475] md:max-h-none"
                >
                  <span className="flex flex-col items-center gap-2 text-[13px] font-medium">
                    <Icon icon={ImageIcon} size="xl" />
                    Product image pending upload
                  </span>
                </div>
              )}
            </div>

            {/* Octopus Verified Factory Panel (#EBF1FB / #C9D9F2) */}
            <section
              aria-labelledby="vf-heading"
              className="rounded-[16px] border border-[#C9D9F2] bg-[#EBF1FB] p-5"
              data-testid="verified-factory-panel"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-[#1A174A] text-[#7ED0C9]">
                    <Icon icon={ShieldCheck} />
                  </span>
                  <div>
                    <h2 id="vf-heading" className="m-0 text-[18px] font-semibold text-[#1A174A]">
                      Octopus Verified Factory
                    </h2>
                    <div className="mt-2 flex flex-wrap items-center gap-2.5">
                      <span
                        data-testid="factory-code-chip"
                        className="pp-mono inline-flex items-center rounded-[6px] bg-[#1A174A] px-3 py-1 text-[14px] font-semibold text-white"
                      >
                        {p.factoryCode ?? 'Assigned on quote'}
                      </span>
                      <span className="text-[13px] text-[#5A6475]">Quote this number · name released with your quote</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setVideoOpen((v) => !v)}
                  aria-expanded={videoOpen}
                  data-testid="factory-video-btn"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-[#C3D0E2] bg-white px-3.5 text-[13px] font-semibold text-[#1A174A] hover:border-[#1A174A]"
                >
                  <Icon icon={Play} size="xs" />
                  Factory video
                </button>
              </div>

              {videoOpen ? (
                <div className="mt-3 rounded-[10px] border border-[#C9D9F2] bg-white p-3.5 text-[13px] text-[#231F20]">
                  {p.factoryVideoUrl ? (
                    <video src={p.factoryVideoUrl} controls className="w-full rounded-[8px]" />
                  ) : (
                    <p className="m-0">
                      Factory floor video walkthroughs are shared on request with your RFQ quote packet so factory signage remains white-labelled beforehand.
                    </p>
                  )}
                </div>
              ) : null}

              <ul className="m-0 mt-4 grid list-none gap-x-6 gap-y-2 border-t border-[#C9D9F2] pt-3.5 p-0 text-[13px] text-[#231F20] sm:grid-cols-2">
                {[
                  `Supplier verification: ${p.verified ? 'Octopus verified' : 'Review in progress'}`,
                  `Manufacturing region: ${p.shipsFrom}`,
                  `Business licence & ID: ${p.verified ? 'Verified before listing' : 'Pending'}`,
                  'Seller: Octopus (principal)',
                  'Payment security: Prepaid Wallet escrow',
                  'RFQ quote response: Within 24 working hours',
                ].map((line) => (
                  <li key={line} className="flex items-start gap-2">
                    <Icon icon={Check} size="xs" className="mt-1 shrink-0 text-[#15803D]" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </section>

            {/* Three Fill Cards: In the box · Certifications held · Carton and logistics */}
            <div className="grid gap-3.5 sm:grid-cols-3" data-testid="product-fill-cards">
              <div className="rounded-[16px] border border-[#DCE4EF] bg-[#F5F8FC] p-4">
                <div className="flex items-center gap-2 text-[#1A174A]">
                  <Icon icon={Package} size="sm" />
                  <h3 className="m-0 text-[14px] font-semibold">In the box</h3>
                </div>
                <p className="m-0 mt-2 text-[13px] text-[#231F20]">
                  {p.inTheBox ?? 'Not set — full itemised accessories & packing list confirmed on quote.'}
                </p>
              </div>

              <div className="rounded-[16px] border border-[#DCE4EF] bg-[#F5F8FC] p-4">
                <div className="flex items-center gap-2 text-[#1A174A]">
                  <Icon icon={Award} size="sm" />
                  <h3 className="m-0 text-[14px] font-semibold">Certifications held</h3>
                </div>
                {p.certifications.length > 0 ? (
                  <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
                    {p.certifications.map((c) => (
                      <li
                        key={c.name}
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[#86EFAC] bg-[#DCFCE7] px-2 py-0.5 text-[12px] font-semibold text-[#15803D]"
                      >
                        <Icon icon={Check} size="xs" />
                        {c.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 mt-2 text-[13px] text-[#5A6475]">Not set — request CE/FCC/RoHS check on RFQ.</p>
                )}
              </div>

              <div className="rounded-[16px] border border-[#DCE4EF] bg-[#F5F8FC] p-4">
                <div className="flex items-center gap-2 text-[#1A174A]">
                  <Icon icon={Scale} size="sm" />
                  <h3 className="m-0 text-[14px] font-semibold">Carton and logistics</h3>
                </div>
                <dl className="m-0 mt-2 flex flex-col gap-1 text-[12px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5A6475]">Product size</dt>
                    <dd className="m-0 font-medium text-[#1A174A]">{factText(p.logistics.productSizeMm)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5A6475]">Colour box</dt>
                    <dd className="m-0 font-medium text-[#1A174A]">{factText(p.logistics.colourBoxMm)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5A6475]">Master carton</dt>
                    <dd className="m-0 font-medium text-[#1A174A]">{factText(p.logistics.cartonSizeMm)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5A6475]">Qty / carton</dt>
                    <dd className="m-0 font-medium text-[#1A174A]">{factText(p.logistics.qtyPerCarton ?? p.packing)}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN (~456px) */}
          <div className="flex w-full min-w-0 flex-col gap-5 lg:w-[456px] lg:shrink-0">
            <div>
              <h1 className="m-0 text-[#1A174A]">{p.title}</h1>
              {p.sellingPoints.length > 0 ? (
                <ol className="m-0 mt-3.5 flex list-none flex-col gap-2 p-0" data-testid="selling-points">
                  {p.sellingPoints.slice(0, 6).map((pt, i) => (
                    <li key={i} className="flex items-start gap-2.5 text-[14px] text-[#231F20]">
                      <span className="pp-mono mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-[#EBF1FB] text-[11px] font-semibold text-[#2A4D95]">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <span>{pt}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>

            {/* 4.3 Price Panel */}
            <section
              ref={heroWatchRef}
              aria-labelledby="price-panel-h"
              className="rounded-[16px] border border-[#DCE4EF] bg-white p-5 shadow-xs"
              data-testid="price-calculator"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#DCE4EF] pb-3">
                <h2 id="price-panel-h" className="m-0 text-[16px] font-semibold text-[#1A174A]">
                  Price by quantity
                </h2>
                <span className="text-[12px] font-medium text-[#5A6475]">
                  Starting price · {activeIncoterm} China
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-baseline gap-2" data-testid="unit-price">
                {fromCents != null ? (
                  <p className="m-0 text-[15px] text-[#231F20]">
                    From{' '}
                    <strong className="text-[24px] font-semibold text-[#1A174A] tabular-nums">
                      <Money amount={(activeUnitCents ?? fromCents) / 100} currency={p.currency} />
                    </strong>{' '}
                    <span className="text-[#5A6475]">
                      per {p.unit} ·{' '}
                      {priceResult.status === 'ok'
                        ? `${n(priceResult.range.from)}${priceResult.range.to ? `–${n(priceResult.range.to)}` : '+'} tier`
                        : `${n(topTier?.minQty ?? p.moq)}+ tier`}
                    </span>
                  </p>
                ) : (
                  <p className="m-0 text-[16px] font-semibold text-[#1A174A]" data-testid="price-on-request">
                    From <span className="underline decoration-[#7ED0C9]">Price on request</span> · {activeIncoterm} China
                  </p>
                )}
              </div>

              {quickPicks.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Volume price tiers">
                  {quickPicks.map((q) => {
                    const matched = priceForQuantity(p.tiers, q, p.moq);
                    const pressed = quantity === q;
                    return (
                      <button
                        key={q}
                        type="button"
                        data-testid="qty-chip"
                        aria-pressed={pressed}
                        onClick={() => setQty(String(q))}
                        className={cx(
                          'inline-flex min-h-[44px] flex-col justify-center rounded-[10px] border px-3 py-1.5 text-left text-[12px] transition-colors',
                          pressed
                            ? 'border-[#2A4D95] bg-[#EBF1FB] text-[#1A174A]'
                            : 'border-[#DCE4EF] bg-[#F5F8FC] text-[#231F20] hover:border-[#2A4D95]',
                        )}
                      >
                        <span className="font-semibold tabular-nums">{n(q)}+</span>
                        <span className="text-[11px] text-[#5A6475] tabular-nums">
                          {matched.status === 'ok' ? formatMoney(matched.unitCents / 100, { currency: p.currency }) : 'Quote'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="pp-qty-input" className="block text-[12px] font-semibold text-[#1A174A]">
                    Quantity ({p.unitPlural})
                  </label>
                  <input
                    id="pp-qty-input"
                    data-testid="qty-input"
                    type="number"
                    min={1}
                    step={100}
                    inputMode="numeric"
                    value={qty}
                    onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))}
                    className="mt-1 min-h-[44px] w-full rounded-[10px] border border-[#C3D0E2] bg-white px-3 text-[15px] font-semibold text-[#1A174A] tabular-nums focus:border-[#2A4D95] focus:outline-none"
                  />
                </div>
                <div className="rounded-[10px] border border-[#DCE4EF] bg-[#F5F8FC] px-3.5 py-2">
                  <div className="text-[12px] font-medium text-[#5A6475]">Product total</div>
                  <div className="mt-0.5 text-[18px] font-semibold text-[#1A174A] tabular-nums" data-testid="calc-total">
                    {activeTotalCents != null
                      ? formatMoney(activeTotalCents / 100, { currency: p.currency })
                      : priceResult.status === 'no-tiers'
                        ? 'Quoted on RFQ'
                        : '—'}
                  </div>
                </div>
              </div>

              {/* Dynamic Green / Amber band note */}
              <div
                data-testid="calc-reason"
                aria-live="polite"
                className={cx(
                  'mt-3 rounded-[10px] border px-3.5 py-2.5 text-[13px]',
                  priceResult.status === 'below-moq'
                    ? 'border-[#E3B261] bg-[#FFF4E5] text-[#92400E]'
                    : priceResult.status === 'invalid'
                      ? 'border-[#FCA5A5] bg-[#FEF2F2] text-[#B42318]'
                      : 'border-[#86EFAC] bg-[#DCFCE7] text-[#15803D]',
                )}
              >
                {priceResult.status === 'below-moq' ? (
                  <div className="flex flex-col gap-2">
                    <p className="m-0 font-medium">
                      Below the {n(p.moq)}-{p.unit} minimum. Join an MOQ pool, or ask about dropshipping with no minimum.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setOpenPath('pool')}
                        className="min-h-[44px] rounded-[8px] bg-[#2A5E5B] px-3 text-[12px] font-semibold text-white"
                      >
                        Reserve in MOQ pool
                      </button>
                      <button
                        type="button"
                        onClick={() => setOpenPath('dropship')}
                        className="min-h-[44px] rounded-[8px] bg-[#563BA2] px-3 text-[12px] font-semibold text-white"
                      >
                        Dropship (no MOQ)
                      </button>
                    </div>
                  </div>
                ) : priceResult.status === 'invalid' ? (
                  <p className="m-0 font-medium">Enter a whole number quantity above 0.</p>
                ) : (
                  <p className="m-0 font-medium">
                    At or above factory MOQ ({n(p.moq)} {p.unitPlural}). Submit an RFQ to negotiate binding bulk pricing.
                  </p>
                )}
              </div>

              {/* 8-item Facts Grid */}
              <dl className="m-0 mt-4 grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-[#DCE4EF] pt-3.5 text-[13px]" data-testid="product-facts">
                {[
                  ['Minimum order', `${n(p.moq)} ${p.moq === 1 ? p.unit : p.unitPlural}`],
                  ['Sample', sampleText],
                  ['Incoterm', activeIncoterm],
                  ['Delivery', leadText(p.leadDays)],
                  ['HS code', p.hsCode ? (p.hsIndicative ? `${p.hsCode} (ind.)` : p.hsCode) : 'Not set'],
                  ['Packing', factText(p.packing)],
                  ['Ships from', p.shipsFrom, 'ships-from'],
                  ['Factory No.', p.factoryCode ?? 'On quote'],
                ].map(([label, val, tid]) => (
                  <div key={label} data-testid={tid} className="min-w-0">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5A6475]">{label}</dt>
                    <dd className={cx('m-0 mt-0.5 truncate font-semibold text-[#1A174A]', label === 'HS code' || label === 'Factory No.' ? 'pp-mono' : '')}>
                      {val}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            {estimatePanel}

            {/* Section 5: Five Request Path Cards */}
            <section aria-labelledby="request-paths-h" id="request" data-testid="product-ways">
              <div className="mb-2.5 flex items-baseline justify-between gap-2">
                <h2 id="request-paths-h" className="m-0 text-[18px] font-semibold text-[#1A174A]">
                  Choose how you want to order
                </h2>
                <span className="pp-micro text-[#5A6475]">{showPrivate ? 6 : 5} paths</span>
              </div>

              <div className="flex flex-col gap-2.5">
                {PATH_ORDER.map((kind) => {
                  const m = PATH_META[kind];
                  const isRfq = kind === 'rfq';
                  return (
                    <Fragment key={kind}>
                      <button
                        type="button"
                        onClick={() => setOpenPath(kind)}
                        data-testid={isRfq ? 'request-quote' : `path-card-${kind}`}
                        style={{
                          borderColor: isRfq ? m.ink : m.border,
                          backgroundColor: isRfq ? m.tint : '#FFFFFF',
                          borderLeftWidth: '5px',
                          borderLeftColor: m.ink,
                        }}
                        className="group flex min-h-[60px] w-full items-center gap-3 rounded-[16px] border px-3.5 py-2.5 text-left transition-shadow hover:shadow-sm"
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: m.ink }}
                          className="grid size-10 shrink-0 place-items-center rounded-[10px] text-white"
                        >
                          <Icon icon={m.icon} size="sm" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="pp-heading text-[15px] font-semibold text-[#1A174A]">{m.title}</span>
                            <span
                              style={{ color: m.ink, backgroundColor: isRfq ? '#FFFFFF' : m.tint }}
                              className="rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold"
                            >
                              {PATH_HINTS[kind]}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-[12px] text-[#5A6475]">{m.promise}</span>
                        </span>
                        <Icon icon={ChevronRight} size="sm" className="shrink-0 text-[#5A6475] transition-transform group-hover:translate-x-0.5" />
                      </button>
                      {isRfq && showPrivate ? (
                        <button
                          type="button"
                          onClick={() => setPrivateOpen(true)}
                          data-testid="request-private-dropship"
                          style={{ borderColor: PRIVATE_META.border, backgroundColor: '#FFFFFF', borderLeftWidth: '5px', borderLeftColor: PRIVATE_META.ink }}
                          className="group flex min-h-[60px] w-full items-center gap-3 rounded-[16px] border px-3.5 py-2.5 text-left transition-shadow hover:shadow-sm"
                        >
                          <span aria-hidden="true" style={{ backgroundColor: PRIVATE_META.ink }} className="grid size-10 shrink-0 place-items-center rounded-[10px] text-white">
                            <Icon icon={PRIVATE_META.icon} size="sm" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="pp-heading text-[15px] font-semibold text-[#1A174A]">{PRIVATE_META.title}</span>
                              <span style={{ color: PRIVATE_META.ink, backgroundColor: PRIVATE_META.tint }} className="rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold">
                                {PRIVATE_META.hint}
                              </span>
                            </span>
                            <span className="mt-0.5 block text-[12px] text-[#5A6475]">{PRIVATE_META.promise}</span>
                          </span>
                          <Icon icon={ChevronRight} size="sm" className="shrink-0 text-[#5A6475] transition-transform group-hover:translate-x-0.5" />
                        </button>
                      ) : null}
                    </Fragment>
                  );
                })}
              </div>

              {/* Secondary Quote Cart action preserving T5 mini-cart integration */}
              {addCartReason !== undefined || addToCart || quoteAdd || demo ? (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleAddToCart}
                    disabled={cartPending || !!addCartReason}
                    aria-disabled={cartPending || !!addCartReason || undefined}
                    data-testid="add-to-cart"
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-[10px] border border-[#C3D0E2] bg-white px-4 text-[13px] font-semibold text-[#1A174A] hover:border-[#1A174A] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Icon icon={Plus} size="xs" />
                    {cartPending ? 'Adding…' : 'Add to multi-product quote cart'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpenPath('pool')}
                    className="inline-flex min-h-[44px] items-center text-[13px] font-semibold text-[#2A5E5B] underline underline-offset-4 hover:text-[#1A174A]"
                  >
                    Need fewer than {n(p.moq)} {p.unitPlural}? See open MOQ pools →
                  </button>
                </div>
              ) : null}

              <p role="status" aria-live="polite" className={cartMsg ? (cartMsg.ok ? 'm-0 mt-2 text-[13px] text-[#15803D]' : 'm-0 mt-2 text-[13px] text-[#B42318]') : 'sr-only'}>
                {cartMsg?.text ?? ''}
                {cartMsg?.ok && cartMsg.href ? (
                  <>
                    {' '}
                    <Link href={cartMsg.href} className="font-semibold text-[#2A4D95] underline underline-offset-4">
                      View cart
                    </Link>
                  </>
                ) : null}
              </p>
            </section>

            {/* How the order is structured (no commission wording) */}
            <aside
              aria-labelledby="order-struct-h"
              className="rounded-[16px] border border-[#DCE4EF] bg-[#F5F8FC] p-4 text-[13px]"
              data-testid="how-order-structured"
            >
              <div className="flex items-center gap-2 text-[#1A174A]">
                <Icon icon={Layers} size="sm" />
                <h3 id="order-struct-h" className="m-0 text-[14px] font-semibold">How the order is structured</h3>
              </div>
              <p className="m-0 mt-1.5 text-[#231F20]">
                Octopus is the seller on every order. We buy from the verified factory and sell to you, so your invoice, payment and any claim run through Octopus. Wallet credit is prepayment only: refundable, never withdrawable as cash.
              </p>
              <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
                {[`${activeIncoterm} INCOTERMS 2020`, 'HONG KONG LAW', 'HKIAC ARBITRATION', 'WALLET PREPAYMENT'].map((chip) => (
                  <li
                    key={chip}
                    className="pp-mono rounded-[5px] border border-[#C3D0E2] bg-white px-2 py-1 text-[11px] font-semibold text-[#1A174A]"
                  >
                    {chip}
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </div>
      </section>

      {/* 4.4 / 4.8 Tabs (Desktop ≥768px) / Accordion (Mobile <768px) */}
      <section className="pp-wrap pp-band border-t border-[#DCE4EF]" aria-label="Product specifications and shipping">
        <div className="hidden md:block">
          <Tabs
            label="Product sections"
            param="tab"
            defaultValue="details"
            data-testid="product-tabs"
            items={tabItems}
          />
        </div>

        {/* Mobile <768px Accordion including FOB, CIF and DDP explained panel */}
        <div className="flex flex-col gap-2.5 md:hidden" data-testid="product-mobile-accordion">
          {[
            ...tabItems.map((it) => ({ id: it.id, label: String(it.label), body: typeof it.panel === 'function' ? it.panel() : it.panel })),
            {
              id: 'incoterms-mobile',
              label: 'FOB, CIF and DDP explained',
              body: (
                <div className="grid gap-3">
                  {INCOTERM_CARDS.map((card) => (
                    <div key={card.code} className="rounded-[12px] border border-[#DCE4EF] bg-[#F5F8FC] p-3.5 text-[13px]">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-[#1A174A]">{card.code} · {card.name}</strong>
                        {card.code === activeIncoterm ? (
                          <span className="rounded-[4px] bg-[#1A174A] px-2 py-0.5 text-[10px] font-semibold text-white">THIS PRODUCT</span>
                        ) : null}
                      </div>
                      <p className="m-0 mt-1 text-[#231F20]">{card.summary}</p>
                    </div>
                  ))}
                </div>
              ),
            },
          ].map((sec) => {
            const expanded = mobileAccordion === sec.id;
            return (
              <div key={sec.id} className="overflow-hidden rounded-[12px] border border-[#DCE4EF] bg-white">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setMobileAccordion(expanded ? '' : sec.id)}
                  className="flex min-h-[48px] w-full items-center justify-between px-4 py-3 text-left text-[15px] font-semibold text-[#1A174A]"
                >
                  <span>{sec.label}</span>
                  <Icon icon={ChevronDown} size="sm" className={cx('transition-transform', expanded ? 'rotate-180' : '')} />
                </button>
                {expanded ? <div className="border-t border-[#DCE4EF] p-3">{sec.body}</div> : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* 4.5 Incoterms Explainer */}
      <section className="pp-band border-t border-[#DCE4EF] bg-[#F5F8FC]" aria-labelledby="incoterms-h" data-testid="incoterms-section">
        <div className="pp-wrap">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <span className="pp-micro text-[#2A4D95]">International shipping terms</span>
              <h2 id="incoterms-h" className="pp-section-h2 m-0 mt-1">
                FOB, CIF and DDP
              </h2>
            </div>
            <Link href="/shipping" className="inline-flex min-h-[44px] items-center text-[14px] font-semibold text-[#2A4D95] underline underline-offset-4 md:min-h-0">
              Read full shipping & duties guide →
            </Link>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {INCOTERM_CARDS.map((card) => {
              const isProductTerm = card.code === activeIncoterm;
              return (
                <article
                  key={card.code}
                  className={cx(
                    'flex flex-col rounded-[16px] border p-5',
                    isProductTerm ? 'border-[#2A4D95] bg-white shadow-sm ring-1 ring-[#2A4D95]' : 'border-[#DCE4EF] bg-white',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="pp-mono text-[18px] font-semibold text-[#1A174A]">{card.code}</span>
                    {isProductTerm ? (
                      <span className="pp-micro rounded-[4px] bg-[#1A174A] px-2 py-0.5 text-white">THIS PRODUCT</span>
                    ) : null}
                  </div>
                  <h3 className="m-0 mt-1 text-[15px] font-semibold text-[#1A174A]">{card.name}</h3>
                  <p className="m-0 mt-2 flex-1 text-[13px] text-[#5A6475]">{card.summary}</p>
                  <ul className="m-0 mt-4 flex list-none flex-col gap-1.5 border-t border-[#DCE4EF] pt-3 p-0 text-[12px]">
                    {card.covered.map((item) => (
                      <li key={item.label} className="flex items-start gap-2">
                        <Icon
                          icon={item.included ? Check : Minus}
                          size="xs"
                          className={cx('mt-0.5 shrink-0', item.included ? 'text-[#15803D]' : 'text-[#5A6475]')}
                        />
                        <span className={item.included ? 'font-medium text-[#1A174A]' : 'text-[#5A6475]'}>{item.label}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4.6 Buyer Guide — H2, lead, 4 H3s in 2x2 grid, 3-up row */}
      <section className="pp-wrap pp-band" aria-labelledby="guide-h" data-testid="buyer-guide">
        <span className="pp-micro text-[#2A4D95]">Procurement notes</span>
        <h2 id="guide-h" className="pp-section-h2 m-0 mt-1">
          Buyer guide
        </h2>
        <p className="m-0 mt-2 max-w-[78ch] text-[15px] text-[#231F20]">{guide.lead}</p>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {guide.cards.map((c) => (
            <article key={c.title} className="rounded-[16px] border border-[#DCE4EF] bg-[#F5F8FC] p-5">
              <h3 className="m-0 text-[17px] font-semibold text-[#1A174A]">{c.title}</h3>
              <p className="m-0 mt-2 text-[14px] leading-relaxed text-[#231F20]">{c.body}</p>
            </article>
          ))}
        </div>

        {/* Three-up row: At a glance · Sourcing guides · Not sure which path */}
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          <div className="rounded-[16px] border border-[#DCE4EF] bg-white p-5">
            <h3 className="m-0 text-[16px] font-semibold text-[#1A174A]">At a glance</h3>
            <dl className="m-0 mt-3 flex flex-col gap-2 text-[13px]">
              <div className="flex justify-between gap-2">
                <dt className="text-[#5A6475]">Starting tier</dt>
                <dd className="m-0 font-semibold text-[#1A174A]">
                  {fromCents != null ? `From ${formatMoney(fromCents / 100, { currency: p.currency })}` : 'On request'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#5A6475]">Factory minimum</dt>
                <dd className="m-0 font-semibold text-[#1A174A]">{n(p.moq)} {p.unitPlural}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#5A6475]">Default term</dt>
                <dd className="m-0 font-semibold text-[#1A174A]">{activeIncoterm} China</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#5A6475]">Factory No.</dt>
                <dd className="pp-mono m-0 font-semibold text-[#1A174A]">{p.factoryCode ?? 'Assigned on quote'}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-[16px] border border-[#DCE4EF] bg-white p-5">
            <h3 className="m-0 text-[16px] font-semibold text-[#1A174A]">Sourcing guides</h3>
            <ul className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0 text-[13px]">
              {[
                ['How Octopus Sourcing works', '/services/sourcing'],
                ['Shared MOQ group-buy rules', '/services/pools'],
                ['FOB vs CIF vs DDP shipping guide', '/shipping'],
                ['Private label & Make My Brand', '/services/brand'],
                ['White-label Dropshipping from China', '/services/dropship'],
              ].map(([lbl, href]) => (
                <li key={href}>
                  <Link href={href} className="inline-flex min-h-[44px] items-center font-medium text-[#2A4D95] underline underline-offset-4 hover:text-[#1A174A] md:min-h-0">
                    {lbl} →
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-[16px] border border-[#C9D9F2] bg-white p-5">
            <h3 className="m-0 text-[16px] font-semibold text-[#1A174A]">Not sure which path?</h3>
            <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0 text-[13px]">
              {PATH_ORDER.map((k) => (
                <li key={k} className="flex items-center justify-between gap-2">
                  <span className="text-[#231F20]">{PATH_META[k].audience}</span>
                  <button
                    type="button"
                    onClick={() => setOpenPath(k)}
                    style={{ color: PATH_META[k].ink }}
                    className="min-h-[44px] font-semibold underline underline-offset-4 md:min-h-0"
                  >
                    {PATH_META[k].shortTitle}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 4.6 Similar Products (6 real cards, "from US$", zero factory code) */}
      {p.similar.length > 0 ? (
        <section className="pp-band border-t border-[#DCE4EF] bg-[#F5F8FC]" aria-labelledby="similar-section-h" data-testid="similar-section">
          <div className="pp-wrap">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div>
                <span className="pp-micro text-[#2A4D95]">Compare alternatives</span>
                <h2 id="similar-section-h" className="pp-section-h2 m-0 mt-1">
                  Similar products
                </h2>
              </div>
              <Link
                href={p.categorySlug ? (actor.area === 'shop' ? `/shop/products?category=${encodeURIComponent(p.categorySlug)}` : `/c/${p.categorySlug}`) : actor.area === 'shop' ? '/shop/products' : '/products'}
                className="inline-flex min-h-[44px] items-center text-[14px] font-semibold text-[#2A4D95] underline underline-offset-4 md:min-h-0"
              >
                Browse full category →
              </Link>
            </div>
            <ul role="list" className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
              {p.similar.slice(0, 6).map((item) => (
                <li key={item.id} className="flex min-w-0">
                  <ShopCard
                    model={actor.area === 'public' ? { ...item, href: `/p/${item.href.split('/').pop()}` } : item}
                    canAct={actor.canAct}
                    demo={demo}
                    className="flex h-full w-full min-w-0 flex-col gap-1"
                  />
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* 4.6 FAQ — full-width 2-column accordion matching FAQPage JSON-LD 1:1 */}
      <section className="pp-wrap pp-band border-t border-[#DCE4EF]" aria-labelledby="faq-h" data-testid="product-faq">
        <span className="pp-micro text-[#2A4D95]">Clear answers</span>
        <h2 id="faq-h" className="pp-section-h2 m-0 mt-1">
          Questions buyers ask
        </h2>
        <div className="mt-5 grid gap-3.5 md:grid-cols-2">
          {p.questions.map((item, idx) => {
            const isOpen = !!openFaqs[idx];
            return (
              <div key={item.q} className="rounded-[16px] border border-[#DCE4EF] bg-white">
                <h3 className="m-0 text-[15px]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaqs((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    className="flex min-h-[52px] w-full items-center justify-between gap-3 px-5 py-3.5 text-left font-semibold text-[#1A174A]"
                  >
                    <span>{item.q}</span>
                    <Icon icon={ChevronDown} size="sm" className={cx('shrink-0 transition-transform', isOpen ? 'rotate-180' : '')} />
                  </button>
                </h3>
                {isOpen ? <p className="m-0 border-t border-[#DCE4EF] px-5 py-3.5 text-[14px] leading-relaxed text-[#231F20]">{item.a}</p> : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* 4.7 / 4.8 Sticky Bar on scroll */}
      {showSticky ? (
        <div
          role="region"
          aria-label="Quick order bar"
          data-testid="sticky-bar"
          className={cx(
            'fixed inset-x-0 z-20 border-t border-[#C3D0E2] bg-white/98 shadow-[0_-8px_24px_rgba(26,23,74,0.1)] backdrop-blur-xs',
            actor.area === 'shop' ? 'bottom-[calc(60px+env(safe-area-inset-bottom))] md:bottom-0' : 'bottom-0',
          )}
        >
          {/* Desktop sticky bar */}
          <div className="pp-wrap hidden items-center gap-4 py-2.5 md:flex">
            {mainImage ? (
              <Image
                src={mainImage.src}
                alt=""
                width={44}
                height={44}
                unoptimized={mainImage.unoptimized}
                className="size-11 shrink-0 rounded-[8px] border border-[#DCE4EF] object-contain"
              />
            ) : (
              <span className="grid size-11 shrink-0 place-items-center rounded-[8px] bg-[#E9EFF7] text-[#5A6475]">
                <Icon icon={Box} size="sm" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold text-[#1A174A]">{p.title}</div>
              <div className="text-[12px] text-[#5A6475] tabular-nums">
                {fromCents != null ? `From ${formatMoney((activeUnitCents ?? fromCents) / 100, { currency: p.currency })}/${p.unit}` : 'Price on request'} ·{' '}
                Total <strong className="text-[#1A174A]">{activeTotalCents != null ? formatMoney(activeTotalCents / 100, { currency: p.currency }) : '—'}</strong>
              </div>
            </div>
            <label htmlFor="sticky-qty-input" className="sr-only">Quantity</label>
            <input
              id="sticky-qty-input"
              type="number"
              min={1}
              step={100}
              value={qty}
              onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))}
              className="h-[44px] w-24 rounded-[10px] border border-[#C3D0E2] px-2.5 text-[14px] font-semibold text-[#1A174A] tabular-nums"
            />
            <div className="flex shrink-0 items-center gap-1.5">
              {PATH_ORDER.map((k) => {
                const m = PATH_META[k];
                const filled = k === 'rfq';
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setOpenPath(k)}
                    style={
                      filled
                        ? { backgroundColor: m.ink, color: '#FFFFFF', borderColor: m.ink }
                        : { backgroundColor: m.tint, color: m.ink, borderColor: m.border }
                    }
                    className="min-h-[44px] rounded-[10px] border px-3 text-[12px] font-semibold whitespace-nowrap hover:opacity-90"
                  >
                    {m.shortTitle}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Phone (390px) sticky bar: from-price + Sample + Apply for RFQ */}
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 md:hidden">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[#1A174A] tabular-nums">
                {fromCents != null ? `From ${formatMoney((activeUnitCents ?? fromCents) / 100, { currency: p.currency })}` : 'From RFQ'}
              </div>
              <div className="text-[11px] text-[#5A6475]">per {p.unit} · MOQ {n(p.moq)}</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setOpenPath('sample')}
                style={{ borderColor: PATH_META.sample.border, backgroundColor: PATH_META.sample.tint, color: PATH_META.sample.ink }}
                className="min-h-[44px] rounded-[10px] border px-3 text-[13px] font-semibold"
              >
                Sample
              </button>
              <button
                type="button"
                onClick={() => setOpenPath('rfq')}
                style={{ backgroundColor: PATH_META.rfq.ink }}
                className="min-h-[44px] rounded-[10px] px-3.5 text-[13px] font-semibold text-white"
              >
                Apply for RFQ
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showPrivate && privateOpen ? (
        <PrivateDropshipDrawer
          open
          onClose={() => setPrivateOpen(false)}
          product={p}
          defaultQty={quantity}
          defaultMarket={actor.country}
          submit={submitPrivatePool}
          demo={demo}
        />
      ) : null}

      {/* Unified 5-path interactive request drawers (dynamically loaded on open) */}
      {openPath ? (
        <RequestPathDrawers
          key={`${openPath}:${restoredDraft?.path === openPath ? 'restored' : 'clean'}`}
          openPath={openPath}
          onSwitchPath={setOpenPath}
          product={p}
          actor={actor}
          quantity={quantity}
          onQuantityChange={(nextQ) => setQty(String(nextQ))}
          submitRfq={submitRfq}
          submitSample={submitSample}
          submitDropship={submitDropship}
          demo={demo}
          restoredDraft={restoredDraft}
          onClearDraft={clearDraft}
        />
      ) : null}
    </div>
  );
}

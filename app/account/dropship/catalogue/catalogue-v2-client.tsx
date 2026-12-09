'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { DsBadge, DsChip, DsIcon } from '@/components/dropship-ui';
import type { CatalogueRoute, CatalogueVariant, PriceTier, ShipType, StockStatus } from '@/lib/dropship';
import { money } from '@/lib/format';

// Batch 3 (F-16): same US$ format as the rest of the platform (money() → \"US$ 18.00\")
const usdShort = (cents: number) => money(cents, 'USD');

/* lib/dropship is server-only, so the three helpers this client needs are mirrored here.
   Keep them identical to SHIP_LABEL, days() and suggested() in lib/dropship.ts. */
const SHIP_LABEL_CLIENT: Record<ShipType, string> = { express: 'Express', standard: 'Standard', economy: 'Economy' };
const daysLabel = (r: Pick<CatalogueRoute, 'est_days_min' | 'est_days_max'>) => `${r.est_days_min}–${r.est_days_max} days`;
const suggestedPrice = (landedCents: number, markup: number | null) =>
  !markup || landedCents <= 0 ? null : Math.max(99, Math.ceil((landedCents * markup) / 100) * 100 - 1);

export function DsImportSubmitButton({ added }: { added: boolean }) {
  const { pending } = useFormStatus();
  if (added) {
    return (
      <button
        type="submit"
        disabled={pending}
        data-testid="import-added"
        aria-label="Added to import list. Select to remove."
        className="ds-btn ds-btn-secondary w-full justify-center"
      >
        <DsIcon name="check" size={16} />
        <span>{pending ? 'Removing…' : 'Added'}</span>
      </button>
    );
  }
  return (
    <button
      type="submit"
      disabled={pending}
      data-testid="import-add"
      className="ds-btn ds-btn-primary w-full justify-center"
    >
      <DsIcon name="plus" size={16} />
      <span>{pending ? 'Adding…' : 'Add to import list'}</span>
    </button>
  );
}

export function DsQuerySelect({
  id,
  name,
  label,
  value,
  options,
  testId,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  options: [string, string][];
  testId?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  return (
    <div>
      <label className="ds-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        name={name}
        value={value}
        data-testid={testId}
        className="ds-input w-full"
        onChange={(e) => {
          const p = new URLSearchParams(sp?.toString());
          if (e.target.value) p.set(name, e.target.value);
          else p.delete(name);
          p.delete('page');
          router.push(`${pathname}?${p.toString()}`);
        }}
      >
        {options.map(([val, text]) => (
          <option key={val || '__all'} value={val}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

const STOCK_BADGE_MAP: Record<StockStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' }> = {
  in_stock: { label: 'In stock', tone: 'ok' },
  low: { label: 'Low stock', tone: 'warn' },
  out: { label: 'Out of stock', tone: 'bad' },
  extended: { label: 'Extended', tone: 'info' },
};

function formatVariantOptionLabel(v: CatalogueVariant): string {
  const vals = Object.values(v.options ?? {}).filter(Boolean);
  return vals.length > 0 ? vals.join(' / ') : v.model_no;
}

export function ProductDetailHeroClient({
  productId,
  modelNo,
  title,
  images,
  fulfilmentType,
  onlyForYou,
  sourcedRfqCode,
  hsVerified,
  productStockStatus,
  variants,
  priceTiers,
  baseProductCents,
  routes,
  defaultService,
  markupPct,
  suggestedPriceCents,
  country,
  added,
  addAction,
  removeAction,
  showImport = true,
  showSample = true,
}: {
  productId: string;
  modelNo: string;
  title: string;
  images: string[];
  fulfilmentType: 'fast_ship' | 'extended_catalog';
  onlyForYou: boolean;
  sourcedRfqCode: string | null;
  hsVerified: boolean;
  productStockStatus: StockStatus;
  variants: CatalogueVariant[];
  priceTiers: PriceTier[];
  baseProductCents: number | null;
  /** Every active route to the chosen country. The merchant picks one; the import list keeps the choice. */
  routes: CatalogueRoute[];
  defaultService: ShipType | null;
  /** dropship_settings markup, for the suggested retail price of whichever route is chosen. */
  markupPct: number | null;
  suggestedPriceCents: number | null;
  country: string;
  added: boolean;
  addAction: (fd: FormData) => Promise<void>;
  removeAction: (fd: FormData) => Promise<void>;
  /** EA-2: hidden while the Import list / Sample orders features are off */
  showImport?: boolean;
  showSample?: boolean;
}) {
  const firstInStock = variants.find((v) => v.stock_status !== 'out') ?? variants[0] ?? null;
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(firstInStock?.id ?? null);
  const [activeImageIdx, setActiveImageIdx] = useState(0);

  // Route choice is the merchant's. Routes arrive sorted fastest-then-cheapest; the server's pick is only the default.
  const [selectedMethod, setSelectedMethod] = useState<ShipType | null>(
    defaultService ?? routes[0]?.shipping_method ?? null,
  );
  const selectedRoute = routes.find((r) => r.shipping_method === selectedMethod) ?? routes[0] ?? null;
  // The price the merchant pays for THIS route, and what we suggest they sell it at. Falls back to the server's
  // figures when there is no route to price (no rate card for this lane yet).
  const routeLandedCents = selectedRoute?.landed_price_cents ?? null;
  const routeSuggestedCents =
    routeLandedCents != null ? (suggestedPrice(routeLandedCents, markupPct) ?? suggestedPriceCents) : suggestedPriceCents;
  const routeService = selectedRoute?.shipping_method ?? defaultService;

  const selectedVariant = variants.find((v) => v.id === selectedVariantId) ?? firstInStock;
  const stockStatus: StockStatus = selectedVariant?.stock_status ?? productStockStatus;
  const stockCfg = STOCK_BADGE_MAP[stockStatus];
  const activeModelNo = selectedVariant?.model_no || modelNo;
  const variantText = selectedVariant ? formatVariantOptionLabel(selectedVariant) : null;

  const optionKeyName = (() => {
    const firstOpts = variants[0]?.options;
    if (!firstOpts) return 'Option';
    const keys = Object.keys(firstOpts);
    return keys[0] || 'Variant';
  })();

  const tierRows = (() => {
    if (!priceTiers.length) return [];
    return priceTiers.map((t, idx) => {
      const next = priceTiers[idx + 1];
      const rangeLabel = next
        ? next.min_qty - 1 === t.min_qty
          ? `${t.min_qty}`
          : `${t.min_qty}–${next.min_qty - 1}`
        : `${t.min_qty} or more`;
      const adj = selectedVariant?.price_adjust_cents ?? 0;
      return {
        rangeLabel,
        unitCents: Math.max(0, t.unit_price_cents + adj),
      };
    });
  })();

  const brandHref = `/request/brand?model=${encodeURIComponent(activeModelNo)}&title=${encodeURIComponent(title)}`;
  const sampleHref = `/account/dropship/sample?product=${encodeURIComponent(productId)}${
    selectedVariant ? `&variant=${encodeURIComponent(selectedVariant.id)}` : ''
  }&country=${encodeURIComponent(country)}`;

  return (
    <div className="flex gap-5 flex-wrap items-start">
      {/* Left Gallery */}
      <div className="flex-1 basis-[340px] min-w-0 flex flex-col gap-2.5">
        <div className="h-[340px] bg-fill rounded-[12px] overflow-hidden flex items-center justify-center text-muted relative border border-line">
          {images[activeImageIdx] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={images[activeImageIdx]}
              alt={title}
              className="w-full h-full object-cover"
            />
          ) : (
            <span className="text-[13px]">Product image</span>
          )}
        </div>
        {images.length > 1 && (
          <div className="grid grid-cols-4 gap-2">
            {images.slice(0, 4).map((src, idx) => (
              <button
                key={`${src}-${idx}`}
                type="button"
                onClick={() => setActiveImageIdx(idx)}
                aria-label={`Show image ${idx + 1}`}
                className={`h-[72px] rounded-[8px] overflow-hidden bg-fill border p-0 cursor-pointer ${
                  activeImageIdx === idx ? 'border-coral ring-2 ring-coral/30' : 'border-line'
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt="" className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right Summary & Actions Card */}
      <div className="ds-card flex-1 basis-[420px] min-w-0 flex flex-col gap-3.5">
        <div className="flex gap-1.5 flex-wrap">
          {onlyForYou ? (
            <DsBadge tone="ok">Only for you</DsBadge>
          ) : fulfilmentType === 'extended_catalog' ? (
            <DsBadge tone="info">Extended catalog</DsBadge>
          ) : (
            <DsBadge tone="ok">Fast-ship stock</DsBadge>
          )}
          {/* Correction 5: Stock label ONLY, never a number */}
          <DsBadge tone={stockCfg.tone} testId="product-stock-status">
            {stockCfg.label}
          </DsBadge>
          {hsVerified && (
            <DsBadge tone="info" testId="hs-verified-badge">
              HS code checked
            </DsBadge>
          )}
        </div>

        <h1 className="m-0 text-[26px] font-bold flex items-center gap-3 flex-wrap text-ink">
          <span
            data-page-icon=""
            aria-hidden="true"
            className="w-10 h-10 rounded-[10px] bg-tint text-coral-text inline-flex items-center justify-center shrink-0"
          >
            <DsIcon name="package" size={20} strokeWidth={2} />
          </span>
          <span>{title}</span>
        </h1>

        <p className="ds-mut m-0 text-[13px]">
          Model no. <span className="mono font-semibold text-ink">{modelNo}</span>
          {selectedVariant && selectedVariant.model_no !== modelNo && (
            <>
              {' '}
              · {variantText ? `${variantText} variant ` : 'Variant '}
              <span className="mono font-semibold text-ink">{selectedVariant.model_no}</span>
            </>
          )}{' '}
          · pushed to your store as SKU <span className="mono">{activeModelNo}</span>, which you can change
        </p>

        {sourcedRfqCode && (
          <p className="ds-mut m-0 text-[12.5px]" data-testid="detail-sourced-rfq">
            Sourced from your request <span className="mono font-semibold text-ink">{sourcedRfqCode}</span>
          </p>
        )}

        {variants.length > 0 && (
          <div>
            <span className="ds-label">{optionKeyName}</span>
            <div className="flex gap-2 flex-wrap" role="group" aria-label={optionKeyName}>
              {variants.map((v) => {
                const isOut = v.stock_status === 'out';
                const label = formatVariantOptionLabel(v);
                if (isOut) {
                  return (
                    <button
                      key={v.id}
                      type="button"
                      disabled
                      className="ds-chip opacity-55 cursor-not-allowed"
                    >
                      {label} (out of stock)
                    </button>
                  );
                }
                return (
                  <DsChip
                    key={v.id}
                    pressed={selectedVariant?.id === v.id}
                    onClick={() => setSelectedVariantId(v.id)}
                  >
                    {label}
                  </DsChip>
                );
              })}
            </div>
          </div>
        )}

        {tierRows.length > 0 ? (
          <div data-testid="volume-tiers-section">
            <span className="ds-label">Your product cost by quantity in one order</span>
            <div className="overflow-x-auto border border-line rounded-[10px]">
              <table className="ds-tbl">
                <thead>
                  <tr>
                    <th scope="col">Quantity per order</th>
                    <th scope="col">Product cost</th>
                  </tr>
                </thead>
                <tbody>
                  {tierRows.map((tr) => (
                    <tr key={tr.rangeLabel}>
                      <td>{tr.rangeLabel}</td>
                      <td className="mono">{usdShort(tr.unitCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="ds-mut mt-1.5 mb-0 text-[12px]">
              Most dropship orders are 1 unit, so tiers mainly help multi-unit orders.
            </p>
          </div>
        ) : (
          baseProductCents != null && (
            <div className="flex items-center justify-between py-2 border-y border-divider text-[14px]">
              <span className="ds-mut">Unit product cost</span>
              <strong className="mono text-ink">
                {usdShort(Math.max(0, baseProductCents + (selectedVariant?.price_adjust_cents ?? 0)))}
              </strong>
            </div>
          )
        )}

        {routes.length > 0 && (
          <fieldset className="border-0 p-0 m-0" data-testid="route-choice">
            <legend className="ds-label p-0">
              {routes.length > 1 ? 'Choose how it ships' : 'How it ships'}
            </legend>
            <div className="flex flex-col gap-2 mt-1">
              {routes.map((r) => {
                const checked = r.shipping_method === selectedRoute?.shipping_method;
                return (
                  <label
                    key={r.shipping_method}
                    data-testid={`route-option-${r.shipping_method}`}
                    className={`flex items-center gap-2.5 border rounded-[10px] px-3 py-2.5 cursor-pointer text-[14px] ${
                      checked ? 'border-coral-text bg-tint-2' : 'border-line'
                    }`}
                  >
                    <input
                      type="radio"
                      name="route-choice"
                      className="shrink-0"
                      value={r.shipping_method}
                      checked={checked}
                      onChange={() => setSelectedMethod(r.shipping_method)}
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-ink">
                        {SHIP_LABEL_CLIENT[r.shipping_method] ?? r.shipping_method}
                      </span>
                      <span className="ds-mut block text-[12px]">{daysLabel(r)}</span>
                    </span>
                    <span className="text-right shrink-0">
                      <span className="mono block text-ink">{usdShort(r.landed_price_cents)}</span>
                      <span className="ds-mut block text-[12px]">landed, one unit</span>
                    </span>
                    <DsBadge tone={r.incoterm === 'DAP' ? 'info' : 'ok'}>
                      {r.incoterm === 'DAP' ? 'Duty by buyer' : 'Duty included'}
                    </DsBadge>
                  </label>
                );
              })}
            </div>
            {routes.length === 1 && (
              <p className="ds-mut mt-1.5 mb-0 text-[12px]" data-testid="route-only-one">
                This is the only route Octopus ships on to {country} today.
              </p>
            )}
            {routeSuggestedCents != null && (
              <p className="ds-mut mt-1.5 mb-0 text-[12px]" data-testid="route-suggested-price">
                Suggested retail price on this route: <strong className="text-ink">{usdShort(routeSuggestedCents)}</strong>
              </p>
            )}
          </fieldset>
        )}

        <div className="flex gap-2.5 flex-wrap items-center pt-1">
          {showImport && (
            <form action={added ? removeAction : addAction} className="inline-flex">
              <input type="hidden" name="product_id" value={productId} />
              {selectedVariant && <input type="hidden" name="variant_id" value={selectedVariant.id} />}
              {routeService && <input type="hidden" name="service" value={routeService} />}
              {routeSuggestedCents != null && (
                <input type="hidden" name="price_cents" value={routeSuggestedCents} />
              )}
              <DsImportSubmitButton added={added} />
            </form>
          )}

          {showSample && (
            <Link
              href={sampleHref}
              data-testid="order-sample-link"
              className="ds-btn ds-btn-secondary no-underline"
            >
              <DsIcon name="package" size={16} />
              <span>Order a sample</span>
            </Link>
          )}

          <span data-testid="make-it-your-brand" className="inline-flex">
            <Link
              href={brandHref}
              className="ds-btn ds-btn-secondary no-underline"
            >
              <DsIcon name="sparkle" size={16} />
              <span>Make it your brand</span>
            </Link>
          </span>
        </div>

        <p className="ds-mut m-0 text-[12px]">
          Make it your brand: your logo on the product and packaging, made by Octopus.
        </p>
      </div>
    </div>
  );
}

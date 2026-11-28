import { Card } from '@octopus/ui/components/card';
import { buttonClass } from '@octopus/ui/styles';
import { getStoreContent } from '@/components/store/currency';
import { getActiveAds } from '@/components/store/data';
import { parts } from '@/components/store/seo';
import Link from 'next/link';

export type AdPlacement = 'home_banner' | 'category_banner' | 'product_side' | 'search_top';

/**
 * Sponsored slot inside ODS surfaces. Keeps the exact same data read (public_ads) and
 * /api/ads/click server-side tracking link (plain <a> with rel="sponsored nofollow", never prefetched).
 */
export async function OdsAdSlot({
  placement,
  layout = 'banner',
  houseFallback = true,
}: {
  placement: AdPlacement;
  layout?: 'banner' | 'card';
  houseFallback?: boolean;
}) {
  const [{ settings, blocks }, ads] = await Promise.all([getStoreContent(), getActiveAds(placement)]);
  const enabled = settings.ads_enabled !== false;
  const ad = enabled ? ads[0] : undefined;
  if (!ad && !houseFallback) return null;

  const [hHead, hBody, hLink, hCta] = parts(
    blocks,
    'ads.house',
    "Can't find what you need?|Send one RFQ and get quotes from several verified suppliers.|/request/sourcing|Start an RFQ",
  );
  const view = ad
    ? { headline: ad.headline, body: ad.body, href: `/api/ads/click?c=${ad.id}`, image: ad.image_url, cta: 'View', sponsored: true }
    : { headline: hHead, body: hBody, href: hLink || '/request/sourcing', image: null, cta: hCta || 'Learn more', sponsored: false };
  const why = blocks['ads.why'] ?? 'This is a sponsored listing. Advertisers bid per click on this placement.';

  const badge = (
    <span className="inline-flex shrink-0 items-center rounded-ods-pill border border-ods-line bg-ods-canvas px-2.5 py-0.5 text-ods-small font-semibold text-ods-slate">
      {view.sponsored ? 'Sponsored' : 'Octopus B2B'}
    </span>
  );
  const thumb = view.image ? (
    // eslint-disable-next-line @next/next/no-img-element -- advertiser image URL may be external
    <img src={view.image} alt="" width={56} height={56} loading="lazy" className="size-14 shrink-0 rounded-ods-control object-cover bg-ods-canvas" />
  ) : null;
  const cta = view.sponsored ? (
    <a href={view.href} className={buttonClass('secondary', 'sm')} rel="sponsored nofollow">
      {view.cta}
      <span className="sr-only">: {view.headline}</span>
    </a>
  ) : (
    <Link href={view.href} className={buttonClass('secondary', 'sm')}>
      {view.cta}
      <span className="sr-only">: {view.headline}</span>
    </Link>
  );

  return (
    <aside aria-label={view.sponsored ? 'Sponsored' : 'Promotion'} className="w-full">
      <Card>
        {layout === 'banner' ? (
          <div className="flex flex-wrap items-center gap-4">
            {badge}
            {thumb}
            <div className="min-w-[200px] flex-1">
              <p className="m-0 text-ods-body font-semibold text-ods-navy">{view.headline}</p>
              {view.body ? <p className="m-0 mt-0.5 text-ods-small text-ods-slate">{view.body}</p> : null}
            </div>
            {cta}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              {badge}
              {thumb}
            </div>
            <div>
              <p className="m-0 text-ods-body font-semibold text-ods-navy">{view.headline}</p>
              {view.body ? <p className="m-0 mt-1 text-ods-small text-ods-slate">{view.body}</p> : null}
            </div>
            <div className="pt-1">{cta}</div>
          </div>
        )}
      </Card>
      {view.sponsored ? (
        <details className="mt-1.5 text-end text-ods-small text-ods-slate">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center underline underline-offset-4 ods-tablet:min-h-0">
            Ad · Why am I seeing this?
          </summary>
          <p className="ms-auto mt-1 max-w-md rounded-ods-card border border-ods-line bg-ods-surface p-3 text-start text-ods-small text-ods-text shadow-ods-card">
            {why}
          </p>
        </details>
      ) : null}
    </aside>
  );
}

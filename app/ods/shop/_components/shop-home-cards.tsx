'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useId, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { BadgeCheck, Check, Eye, ImageIcon, LoaderCircle, Send, ShoppingCart, Users } from 'lucide-react';
import { cx } from '@octopus/ui/cx';
import { formatNumber } from '@octopus/ui/format';
import { Icon } from '@octopus/ui/icon';
import { Money } from '@octopus/ui/components/money';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { addToQuoteList } from '@/app/shop/actions';
import { ROLE_REASON } from '@/lib/shop/shared';
import type {
  CardImageModel,
  DropshipCardModel,
  PoolCardModel,
  SourcingCardModel,
  TurnkeyCardModel,
} from '../_lib/cards';

const units = (n: number, one: string, many?: string) => `${formatNumber(n)} ${n === 1 ? one : (many ?? `${one}s`)}`;

function CardMedia({
  image,
  ratio = 'square',
}: {
  image?: CardImageModel;
  ratio?: 'square' | 'video';
}) {
  const boxCls = ratio === 'video' ? 'aspect-video' : 'aspect-square';
  const [w, h] = ratio === 'video' ? [1280, 720] : [1000, 1000];
  if (!image) {
    return (
      <div
        aria-hidden="true"
        className={cx(boxCls, 'grid w-full place-items-center rounded-ods-control bg-ods-canvas text-ods-slate')}
      >
        <Icon icon={ImageIcon} size="lg" />
      </div>
    );
  }
  return (
    <Image
      src={image.src}
      alt={image.alt}
      width={w}
      height={h}
      unoptimized={image.unoptimized}
      sizes="(min-width: 1200px) 280px, (min-width: 768px) 32vw, 45vw"
      className={cx(boxCls, 'w-full rounded-ods-control bg-white object-cover')}
    />
  );
}

function SpecRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-[12px] leading-snug ods-tablet:text-ods-small">
      <dt className="shrink-0 text-ods-slate">{label}</dt>
      {' '}
      <dd className="m-0 min-w-0 text-end font-semibold text-ods-navy">{children}</dd>
    </div>
  );
}

const PRIMARY_LINK_CLS =
  'inline-flex min-h-[44px] flex-1 min-w-0 items-center justify-center gap-1.5 rounded-ods-control border border-ods-blue bg-ods-blue px-2.5 py-1.5 text-center text-[12px] leading-tight font-semibold text-white no-underline transition-colors duration-(--ods-motion-fast) ease-ods hover:border-ods-blue-hover hover:bg-ods-blue-hover ods-tablet:px-3 ods-tablet:text-ods-label ods-desktop:text-ods-table';

const SECONDARY_LINK_CLS =
  'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-ods-control border border-ods-line-strong bg-ods-surface px-3 py-1.5 text-center text-ods-label font-semibold text-ods-navy no-underline transition-colors duration-(--ods-motion-fast) ease-ods hover:border-ods-navy hover:bg-ods-canvas ods-tablet:text-ods-table';

const CARD_SHELL_CLS =
  'shop-card-hover flex h-full min-w-0 flex-col gap-2 rounded-ods-card border border-ods-line bg-ods-surface p-3 shadow-ods-card ods-tablet:p-4';

const TITLE_LINK_CLS =
  'inline-flex min-h-[24px] min-w-[24px] items-center py-[3px] text-ods-navy no-underline hover:underline';

export function ShopHomeSourcingCard({
  model: m,
  canAct = true,
  demo,
}: {
  model: SourcingCardModel;
  canAct?: boolean;
  demo?: boolean;
}) {
  const titleId = useId();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const verified = m.badges.some((b) => b.label === 'Verified supplier' || b.label === 'Octopus Verified Factory');

  const handleAdd = () => {
    if (!canAct) {
      setMsg({ ok: false, text: ROLE_REASON });
      return;
    }
    if (pending) return;
    start(async () => {
      if (demo) {
        setMsg({ ok: true, text: 'Sample: added to your cart.' });
        return;
      }
      const r = await addToQuoteList(m.productId);
      if (r.ok) {
        setMsg({ ok: true, text: `Added ${m.title} to your cart (${r.count}).` });
        router.refresh();
      } else {
        setMsg({ ok: false, text: r.error });
      }
    });
  };

  return (
    <article
      aria-labelledby={titleId}
      data-service="sourcing"
      data-testid="shop-card-sourcing"
      className={CARD_SHELL_CLS}
    >
      <CardMedia image={m.image} ratio="square" />

      <h3 id={titleId} className="m-0 text-[13.5px] leading-snug font-semibold ods-tablet:text-ods-body">
        <Link href={m.href} className={TITLE_LINK_CLS}>
          <span className="line-clamp-2">{m.title}</span>
        </Link>
      </h3>

      {verified ? (
        <p className="m-0 inline-flex items-center gap-1 self-start rounded-ods-pill bg-ods-success-tint px-2 py-0.5 text-[11px] leading-tight font-semibold text-ods-success ods-tablet:text-ods-small">
          <Icon icon={BadgeCheck} size="xs" />
          <span>Octopus Verified Factory</span>
        </p>
      ) : null}

      <dl className="m-0 flex flex-col gap-1 border-t border-ods-line pt-2">
        <SpecRow label="From">
          {m.fromPrice == null ? (
            'Price on request'
          ) : (
            <>
              <span className="sr-only">From </span>
              <Money amount={m.fromPrice} suffix={`/ ${m.unit}`} />
            </>
          )}
        </SpecRow>
        {' '}
        <SpecRow label="MOQ">{units(m.moq, m.unit, m.unitPlural)}</SpecRow>
        {' '}
        <SpecRow label="Lead time">{m.delivery}</SpecRow>
      </dl>

      <div className="mt-auto flex items-center gap-1.5 pt-1.5 ods-tablet:gap-2">
        <Link href={m.quoteHref} className={PRIMARY_LINK_CLS}>
          <Icon icon={Send} size="xs" className="hidden shrink-0 ods-tablet:inline-flex" />
          <span>
            Request quote<span className="sr-only"> for {m.title}</span>
          </span>
        </Link>

        <button
          type="button"
          onClick={handleAdd}
          aria-label={`Add ${m.title} to cart`}
          aria-disabled={!canAct || undefined}
          aria-busy={pending || undefined}
          title={canAct ? `Add ${m.title} to cart` : ROLE_REASON}
          data-testid="card-add-to-cart"
          className={cx(
            'inline-grid size-[44px] min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-ods-control border transition-colors duration-(--ods-motion-fast) ease-ods',
            !canAct
              ? 'cursor-not-allowed border-ods-line bg-ods-canvas text-ods-slate'
              : 'cursor-pointer border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy hover:bg-ods-canvas',
          )}
        >
          {pending ? (
            <Icon icon={LoaderCircle} className="animate-spin" />
          ) : msg?.ok ? (
            <Icon icon={Check} className="text-ods-success" />
          ) : (
            <Icon icon={ShoppingCart} />
          )}
        </button>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={msg ? `m-0 text-[12px] ${msg.ok ? 'text-ods-slate' : 'text-ods-danger'}` : 'sr-only'}
      >
        {msg?.text ?? ''}
      </p>
    </article>
  );
}

export function ShopHomePoolCard({ model: m }: { model: PoolCardModel }) {
  const titleId = useId();
  const pct = m.target > 0 ? Math.min(100, Math.round((m.filled / m.target) * 100)) : 0;
  const save =
    m.normalPrice != null && m.normalPrice > m.poolPrice && m.normalPrice > 0
      ? Math.round((1 - m.poolPrice / m.normalPrice) * 100)
      : 0;
  const progressText = `${formatNumber(m.filled)} of ${units(m.target, m.unit, m.unitPlural)}`;

  return (
    <article
      aria-labelledby={titleId}
      data-service="pools"
      data-testid="shop-card-pools"
      className={CARD_SHELL_CLS}
    >
      <CardMedia image={m.image} ratio="square" />

      <h3 id={titleId} className="m-0 text-ods-body leading-snug font-semibold">
        <Link href={m.href} className={TITLE_LINK_CLS}>
          <span className="line-clamp-2">{m.title}</span>
          <span className="sr-only"> (MOQ pool {m.code})</span>
        </Link>
      </h3>

      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill status={m.status} />
        {save > 0 ? (
          <span className="inline-flex items-center rounded-ods-pill bg-ods-info-tint px-2 py-0.5 text-[11px] font-semibold text-ods-info">
            Save {save}%
          </span>
        ) : null}
      </div>

      <div
        role="progressbar"
        aria-label="Pool filled"
        aria-valuemin={0}
        aria-valuemax={m.target}
        aria-valuenow={Math.min(m.filled, m.target)}
        aria-valuetext={progressText}
        className="h-2 w-full overflow-hidden rounded-full bg-ods-line"
      >
        <span className="block h-full rounded-full bg-ods-success" style={{ width: `${pct}%` }} />
      </div>

      <dl className="m-0 flex flex-col gap-1 border-t border-ods-line pt-2">
        <SpecRow label="From">
          <span className="sr-only">From </span>
          <Money amount={m.poolPrice} suffix={`/ ${m.unit}`} />
        </SpecRow>
        {' '}
        <SpecRow label="MOQ">{units(m.joinFrom, m.unit, m.unitPlural)}</SpecRow>
        {' '}
        <SpecRow label="Closes in">{m.closesIn === 'closed' ? 'Closed' : m.closesIn}</SpecRow>
      </dl>

      <div className="mt-auto pt-1.5">
        {m.joinBlockedReason ? (
          <Link href={m.href} className={SECONDARY_LINK_CLS}>
            <span>
              View pool<span className="sr-only"> for {m.title}</span>
            </span>
          </Link>
        ) : (
          <Link href={m.joinHref} className={PRIMARY_LINK_CLS + ' w-full'}>
            <Icon icon={Users} size="xs" />
            <span>
              Join pool<span className="sr-only"> for {m.title}</span>
            </span>
          </Link>
        )}
      </div>
    </article>
  );
}

export function ShopHomeDropshipCard({ model: m }: { model: DropshipCardModel }) {
  const titleId = useId();
  const actionHref = m.hasAccess && m.importHref ? m.importHref : '/shop/dropship';
  const actionLabel = m.hasAccess ? 'Add to my store' : 'View product';

  return (
    <article
      aria-labelledby={titleId}
      data-service="dropship"
      data-testid="shop-card-dropship"
      className={CARD_SHELL_CLS}
    >
      <CardMedia image={m.image} ratio="square" />

      <h3 id={titleId} className="m-0 text-ods-body leading-snug font-semibold">
        <Link href={actionHref} className={TITLE_LINK_CLS}>
          <span className="line-clamp-2">{m.title}</span>
          <span className="sr-only"> (dropshipping)</span>
        </Link>
      </h3>

      <p className="m-0 inline-flex items-center gap-1 self-start rounded-ods-pill bg-ods-success-tint px-2 py-0.5 text-[11px] leading-tight font-semibold text-ods-success ods-tablet:text-ods-small">
        <Icon icon={BadgeCheck} size="xs" />
        <span>Octopus Verified Factory</span>
      </p>

      <dl className="m-0 flex flex-col gap-1 border-t border-ods-line pt-2">
        <SpecRow label="From">
          {m.hasAccess && m.yourPrice !== undefined ? (
            <>
              <span className="sr-only">From </span>
              <Money amount={m.yourPrice} suffix="/ unit" />
            </>
          ) : (
            'Quoted by destination'
          )}
        </SpecRow>
        {' '}
        <SpecRow label="MOQ">1 unit</SpecRow>
        {' '}
        <SpecRow label={m.hasAccess && m.landedCost !== undefined ? (m.landedIn ? `Landed (${m.landedIn})` : 'Landed') : 'Dispatch'}>
          {m.hasAccess && m.landedCost !== undefined ? <Money amount={m.landedCost} /> : 'Foshan warehouse'}
        </SpecRow>
      </dl>

      <div className="mt-auto pt-1.5">
        <Link href={actionHref} className={PRIMARY_LINK_CLS + ' w-full'}>
          <span>
            {actionLabel}<span className="sr-only">: {m.title}</span>
          </span>
        </Link>
      </div>
    </article>
  );
}

export function ShopHomeTurnkeyCard({ model: m }: { model: TurnkeyCardModel }) {
  const titleId = useId();
  const timelineText = m.timeline && m.timeline !== 'In your quote' ? m.timeline : 'Agreed per project';

  return (
    <article
      aria-labelledby={titleId}
      data-service="turnkey"
      data-testid="shop-card-turnkey"
      className={CARD_SHELL_CLS}
    >
      <CardMedia image={m.image} ratio="video" />

      <h3 id={titleId} className="m-0 text-ods-body leading-snug font-semibold">
        <Link href={m.href} className={TITLE_LINK_CLS}>
          <span className="line-clamp-2">{m.title}</span>
          <span className="sr-only"> (turnkey project)</span>
        </Link>
      </h3>

      <dl className="m-0 flex flex-col gap-1 border-t border-ods-line pt-2">
        <SpecRow label="From">
          {m.fromPrice != null ? (
            <>
              <span className="sr-only">From </span>
              <Money amount={m.fromPrice} decimals={0} />
            </>
          ) : (
            'Quoted per project'
          )}
        </SpecRow>
        {' '}
        <SpecRow label="Scope">Design, sourcing &amp; QC</SpecRow>
        {' '}
        <SpecRow label="Timeline">{timelineText}</SpecRow>
      </dl>

      <div className="mt-auto pt-1.5">
        <Link href={m.viewHref} className={SECONDARY_LINK_CLS}>
          <Icon icon={Eye} size="xs" />
          <span>
            View project<span className="sr-only">: {m.title}</span>
          </span>
        </Link>
      </div>
    </article>
  );
}

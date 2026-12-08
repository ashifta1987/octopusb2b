// ODS T9 · Shared server-safe header + status/evidence helpers for Warehouse OS (Part B).
import Link from 'next/link';
import type { ReactNode } from 'react';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { buttonClass } from '@octopus/ui/styles';
import type { BreadcrumbItem } from '@octopus/ui/components/breadcrumbs';
import { setWarehouseScope } from '@/app/office/warehouse/scope-actions';
import type { WarehouseAccess } from '@/lib/warehouse';
import { fmtWh } from '@/lib/warehouse-inbound';
import { DG_LABEL, EVIDENCE_LABEL, ORDER_STATUS, type EvidenceKind } from '@/lib/warehouse-orders';
import { KeyValueList as SalesKeyValueList, SalesPageHead } from '../../_components/sales-bits';
import { whToneFromLegacy, type WhTone } from '../_lib/wh-core';

export { SalesPageHead, InlineNotice } from '../../_components/sales-bits';

export function KeyValueList({ rows, testId, columns = 2 }: {
  rows: { label: string; value: ReactNode }[]; testId?: string; columns?: 1 | 2;
}) {
  return <SalesKeyValueList rows={rows.map((r) => [r.label, r.value])} testId={testId} columns={columns} />;
}

export function WhStatusPill({ tone, children, testId }: { tone: WhTone; children: ReactNode; testId?: string }) {
  return <StatusPill tone={tone} data-testid={testId}>{children}</StatusPill>;
}

export function OrderStatusBadge({ status, testId }: { status: string; testId?: string }) {
  const [label, tone] = ORDER_STATUS[status] ?? [status, 'neutral'];
  return <WhStatusPill tone={whToneFromLegacy(tone)} testId={testId}>{label}</WhStatusPill>;
}

export function DgBadge({ kinds }: { kinds: string[] }) {
  if (!kinds.length) return null;
  return (
    <WhStatusPill tone="warning" testId="wh-dg-badge">
      Dangerous goods: {kinds.map((k) => DG_LABEL[k] ?? k).join(', ')}
    </WhStatusPill>
  );
}

export function OrderLink({ code, href }: { code: string; href?: string }) {
  return (
    <Link href={href ?? `/office/warehouse/orders/${code}`} className="font-mono font-semibold text-ods-info underline underline-offset-2 hover:text-ods-navy max-ods-tablet:inline-flex max-ods-tablet:min-h-11 max-ods-tablet:min-w-11 max-ods-tablet:items-center">
      {code}
    </Link>
  );
}

/** Inline link — always underlined for WCAG link-in-text-block. */
export function WhInlineLink({ href, children, testId, target, rel, className = '' }: {
  href: string; children: ReactNode; testId?: string; target?: string; rel?: string; className?: string;
}) {
  const cls = `font-semibold text-ods-info underline underline-offset-2 hover:text-ods-navy max-ods-tablet:inline-flex max-ods-tablet:min-h-11 max-ods-tablet:min-w-11 max-ods-tablet:items-center ${className}`;
  if (href.startsWith('http') || target === '_blank') {
    return <a href={href} target={target} rel={rel ?? 'noopener noreferrer'} data-testid={testId} className={cls}>{children}</a>;
  }
  return <Link href={href} data-testid={testId} className={cls}>{children}</Link>;
}

/** Packing photos (signed URLs, valid for a few minutes). */
export function EvidenceGallery({ items, testId = 'wh-evidence-gallery' }: {
  items: { kind: EvidenceKind; url?: string | null; at: string; retention_until: string; by_name?: string | null }[];
  testId?: string;
}) {
  if (!items.length) {
    return <p className="m-0 text-ods-small text-ods-slate" data-testid={`${testId}-empty`}>No photos yet.</p>;
  }
  return (
    <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-3" data-testid={testId}>
      {items.map((e, i) => (
        <li key={i} className="overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface shadow-ods-card" data-testid={`wh-photo-${e.kind}`}>
          {e.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={e.url} alt={`${EVIDENCE_LABEL[e.kind]} photo`} width={320} height={180} loading="lazy" decoding="async" className="block h-[180px] w-full bg-ods-canvas object-cover" />
          ) : (
            <div className="flex h-[180px] items-center justify-center bg-ods-canvas text-ods-small text-ods-slate">Photo unavailable</div>
          )}
          <div className="p-2.5 text-ods-small">
            <div className="font-semibold text-ods-navy">{EVIDENCE_LABEL[e.kind]}</div>
            <div className="text-ods-slate">{fmtWh(e.at)}{e.by_name ? ` · ${e.by_name}` : ''}</div>
            <div className="text-ods-slate">Kept until {fmtWh(e.retention_until)}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Warehouse OS header with multi-warehouse scope switcher (server component using setWarehouseScope). */
export function WhOdsHeader({ access, title, subtitle, crumbs, actions }: {
  access: WarehouseAccess;
  title: string;
  subtitle?: string;
  crumbs?: BreadcrumbItem[];
  actions?: ReactNode;
}) {
  const defaultCrumbs: BreadcrumbItem[] = crumbs ?? (title === 'Dashboard'
    ? [{ label: 'Warehouse OS' }, { label: 'Dashboard' }]
    : [{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: title }]);

  return (
    <SalesPageHead
      crumbs={defaultCrumbs}
      title={title}
      subtitle={subtitle}
      actions={
        <div className="flex flex-wrap items-end gap-2">
          {access.warehouses.length > 1 ? (
            <form action={setWarehouseScope} className="flex items-end gap-2" data-testid="wh-switcher">
              <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
                <span>Warehouse</span>
                <select
                  name="warehouse"
                  defaultValue={access.current?.code ?? 'all'}
                  aria-label="Warehouse"
                  className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
                >
                  {access.canSeeAll ? <option value="all">All warehouses</option> : null}
                  {access.warehouses.map((w) => (
                    <option key={w.code} value={w.code}>
                      {w.name}{w.status !== 'active' ? ` (${w.status})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className={buttonClass('secondary', 'sm', false, 'secondary', 'outline')}>Switch</button>
            </form>
          ) : (
            <span className="inline-flex h-ods-control items-center rounded-ods-pill border border-ods-line bg-ods-canvas px-3 text-ods-small font-semibold text-ods-navy" data-testid="wh-single">
              {access.current?.name ?? access.warehouses[0]?.name}
            </span>
          )}
          {actions}
        </div>
      }
    />
  );
}

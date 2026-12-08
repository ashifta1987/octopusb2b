'use client';
// ODS T9 · Shared ODS UI building blocks for Dropship staff screens (Part A).
import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { InlineNotice, KeyValueList as SalesKeyValueList, SalesPageHead } from '../../_components/sales-bits';
import type { PillTone } from '../_lib/dropship-core';

export { SalesPageHead, InlineNotice } from '../../_components/sales-bits';

export type KvRow = [string, ReactNode] | { label: string; value: ReactNode };

export function KeyValueList({ rows, testId, columns = 2 }: {
  rows: KvRow[]; testId?: string; columns?: 1 | 2;
}) {
  return <SalesKeyValueList rows={rows.map((r) => (Array.isArray(r) ? r : [r.label, r.value]))} testId={testId} columns={columns} />;
}

/** Focusable horizontal scroll container (axe scrollable-region-focusable). */
export function DsScrollRegion({ label, children, testId, className = '' }: {
  label: string; children: ReactNode; testId?: string; className?: string;
}) {
  return (
    <div tabIndex={0} role="region" aria-label={label} data-testid={testId} className={`ds-scroll overflow-x-auto ${className}`}>
      {children}
    </div>
  );
}

/** Inline link — always underlined for WCAG link-in-text-block. */
export function DsInlineLink({ href, children, testId, target, rel, ariaLabel, className = '' }: {
  href: string; children: ReactNode; testId?: string; target?: string; rel?: string; ariaLabel?: string; className?: string;
}) {
  const ext = href.startsWith('http') || target === '_blank';
  const cls = `font-semibold text-ods-info underline underline-offset-2 hover:text-ods-navy max-ods-tablet:inline-flex max-ods-tablet:min-h-11 max-ods-tablet:min-w-11 max-ods-tablet:items-center ${className}`;
  if (ext) {
    return <a href={href} target={target} rel={rel ?? 'noopener noreferrer'} aria-label={ariaLabel} data-testid={testId} className={cls}>{children}</a>;
  }
  return <Link href={href} aria-label={ariaLabel} data-testid={testId} className={cls}>{children}</Link>;
}

export function DsStatus({ tone, children, testId }: { tone: PillTone; children: ReactNode; testId?: string }) {
  return <StatusPill tone={tone} data-testid={testId}>{children}</StatusPill>;
}

export function DsPanel({ title, subtitle, actions, children, noPadding, testId, id }: {
  title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; noPadding?: boolean; testId?: string; id?: string;
}) {
  return (
    <Panel
      id={id}
      title={title}
      description={subtitle}
      actions={actions}
      headingLevel={2}
      bodyClassName={noPadding ? 'p-0' : undefined}
      data-testid={testId}
    >
      {children}
    </Panel>
  );
}

export function DsFeedback({ msg, testId }: { msg: { ok: boolean; text: string } | null; testId?: string }) {
  if (!msg) return null;
  return (
    <InlineNotice tone={msg.ok ? 'success' : 'danger'} role={msg.ok ? 'status' : 'alert'} testId={testId}>
      {msg.text}
    </InlineNotice>
  );
}

export function MovedToWarehouseOds({ title, what }: { title: string; what: string }) {
  return (
    <div className="grid min-w-0 gap-3" data-testid="moved-to-warehouse-page">
      <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: title }]} title={title} subtitle="Moved to Warehouse OS." />
      <InlineNotice tone="info" role="status" testId="moved-to-warehouse-os">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong className="block text-ods-navy">This screen moved to Warehouse OS</strong>
            <p className="m-0 mt-0.5 text-ods-slate">
              {what} now happens in Warehouse OS (Orders, Packing station, Dispatch and freight). You need a warehouse role to open it: ask a warehouse admin in Warehouse OS › Users and roles.
            </p>
          </div>
          <Button variant="secondary" intent="secondary" appearance="outline" iconStart={ArrowLeft} size="sm" href="/office/dropship">Back to Dropshipping</Button>
        </div>
      </InlineNotice>
    </div>
  );
}

export const ODS_INPUT_CLS =
  'h-ods-control w-full rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text disabled:cursor-not-allowed disabled:bg-ods-canvas disabled:text-ods-slate';

export const ODS_TEXTAREA_CLS =
  'min-h-[72px] w-full rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 py-2 text-ods-body text-ods-text disabled:cursor-not-allowed disabled:bg-ods-canvas disabled:text-ods-slate';

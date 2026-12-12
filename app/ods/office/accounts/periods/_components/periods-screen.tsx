'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, LockOpen, Plus } from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Button } from '@octopus/ui/components/button';
import { DataTable, type DataTableColumn } from '@octopus/ui/components/data-table';
import { EmptyState } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { formatDate } from '@octopus/ui/format';
import { cx } from '@octopus/ui/cx';
import { NewEntryDrawer, type EntryResult, type EntryValues } from '../../_shared/new-entry-drawer';
import { openPeriodAction, closePeriodAction, reopenPeriodAction } from '../actions';
import type { EntityOption, PeriodRow, PeriodsResult } from '../_lib/data';

export const PERIODS_PATH = '/office/accounts/periods';

export type PeriodsScreenProps = {
  result: PeriodsResult | { kind: 'loading' };
  canManage?: boolean;
  /** fixtures */
  actions?: {
    open: (v: EntryValues) => Promise<EntryResult>;
    close: (id: string) => Promise<EntryResult>;
    reopen: (v: EntryValues) => Promise<EntryResult>;
  };
};

const LIVE = { open: openPeriodAction, close: closePeriodAction, reopen: reopenPeriodAction };

/**
 * ODS T9 · Accounts › Accounting periods. A closed period is what stops a figure from moving after it has been
 * reported. Closing and reopening both need Finance approve, reopening needs a reason, and both are audited —
 * reopening a closed month is the thing an auditor asks about first.
 */
export function PeriodsScreen({ result, canManage, actions = LIVE }: PeriodsScreenProps) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [reopening, setReopening] = useState<PeriodRow | null>(null);
  const [busy, startBusy] = useTransition();
  const [note, setNote] = useState<EntryResult | null>(null);

  const rows = result.kind === 'ok' ? result.rows : [];
  const entities: EntityOption[] = result.kind === 'ok' ? result.entities : [];

  const close = (row: PeriodRow) =>
    startBusy(async () => {
      const r = await actions.close(row.id);
      setNote(r);
      if (r.ok) router.refresh();
    });

  const columns: DataTableColumn<PeriodRow>[] = [
    { id: 'label', header: 'Period', primary: true, cell: (r) => <span className="font-semibold text-ods-navy">{r.label}</span> },
    { id: 'entity', header: 'Legal entity', cell: (r) => r.entityName },
    { id: 'range', header: 'Covers', cell: (r) => `${formatDate(r.startsOn, { short: true })} – ${formatDate(r.endsOn, { short: true })}` },
    { id: 'status', header: 'Status', cell: (r) => <StatusPill status={r.status === 'closed' ? 'Closed' : 'Open'} /> },
    {
      id: 'history',
      header: 'Last change',
      cell: (r) =>
        r.reopenedAt ? (
          <span className="text-ods-small text-ods-warning">Reopened {formatDate(r.reopenedAt, { short: true })}{r.reopenReason ? ` · ${r.reopenReason}` : ''}</span>
        ) : r.closedAt ? (
          <span className="text-ods-small text-ods-slate">Closed {formatDate(r.closedAt, { short: true })}</span>
        ) : (
          <span className="text-ods-slate">—</span>
        ),
    },
    {
      id: 'actions',
      header: 'Actions',
      cell: (r) =>
        !canManage ? (
          <span className="text-ods-slate">—</span>
        ) : r.status === 'open' ? (
          <Button variant="secondary" intent="secondary" appearance="outline" size="sm" iconStart={Lock} onClick={() => close(r)} loading={busy} data-testid={`close-${r.id}`}>
            Close
          </Button>
        ) : (
          <Button variant="secondary" intent="warning" appearance="outline" size="sm" iconStart={LockOpen} onClick={() => setReopening(r)} data-testid={`reopen-${r.id}`}>
            Reopen
          </Button>
        ),
    },
  ];

  const head = (
    <header className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1">
        <Breadcrumbs items={[{ label: 'Accounts', href: '/admin/finance' }, { label: 'Accounting periods' }]} />
        <h1 className="mt-1 text-ods-h1 font-bold text-ods-navy">Accounting periods</h1>
        <p className="m-0 text-ods-small text-ods-slate">Nothing can be posted into a closed period. Until a period exists for a date, posting is unrestricted.</p>
      </div>
      {canManage && result.kind === 'ok' ? (
        <Button intent="success" appearance="solid" iconStart={Plus} onClick={() => setAddOpen(true)} data-testid="new-period">
          New period
        </Button>
      ) : null}
    </header>
  );

  if (result.kind === 'not-installed') {
    return (
      <div data-testid="periods-page" className="flex flex-col gap-4">
        {head}
        <div className="rounded-ods-card border border-ods-line bg-ods-surface">
          <EmptyState
            headingLevel={2}
            title="Accounting periods are not switched on yet"
            description="Migration 398 has not been applied to this database. Until it is, the ledger behaves exactly as it does today and nothing here is available."
          />
        </div>
      </div>
    );
  }

  return (
    <div data-testid="periods-page" className="flex min-w-0 flex-col gap-4">
      {head}

      {note ? (
        <div
          role="status"
          className={cx(
            'rounded-ods-control border px-3 py-2 text-ods-small font-medium',
            note.ok ? 'border-ods-success/30 bg-ods-success-tint text-ods-success' : 'border-ods-danger/30 bg-ods-danger-tint text-ods-danger',
          )}
        >
          {note.ok ? note.message : note.error}
        </div>
      ) : null}
      {result.kind === 'error' ? <div className="rounded-ods-control border border-ods-danger/30 bg-ods-danger-tint px-3 py-2 text-ods-small font-medium text-ods-danger">{result.error}</div> : null}

      <DataTable
        caption="Accounting periods"
        captionHidden
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={result.kind === 'loading'}
        emptyTitle="No accounting periods yet"
        emptyDescription="Add one per month or quarter per legal entity. Closing a period freezes it."
      />

      {addOpen ? (
        <NewEntryDrawer
          data-testid="new-period-drawer"
          title="New accounting period"
          description="One period per month or quarter, per legal entity. Periods may not overlap."
          fields={[
            { kind: 'select', id: 'entity', label: 'Legal entity', required: true, placeholder: 'Choose an entity…', options: entities },
            { kind: 'text', id: 'label', label: 'Name', required: true, maxLength: 40, placeholder: 'e.g. Dec 2026' },
            { kind: 'text', id: 'starts_on', label: 'Starts on', required: true, mono: true, placeholder: 'YYYY-MM-DD' },
            { kind: 'text', id: 'ends_on', label: 'Ends on', required: true, mono: true, placeholder: 'YYYY-MM-DD' },
          ]}
          validate={(v) => {
            const e: Record<string, string> = {};
            const d = /^\d{4}-\d{2}-\d{2}$/;
            if (!v.entity) e.entity = 'Choose the legal entity.';
            if ((v.label ?? '').trim().length < 2) e.label = 'Name the period.';
            if (!d.test(v.starts_on ?? '')) e.starts_on = 'Use YYYY-MM-DD.';
            if (!d.test(v.ends_on ?? '')) e.ends_on = 'Use YYYY-MM-DD.';
            else if (d.test(v.starts_on ?? '') && v.ends_on < v.starts_on) e.ends_on = 'The end cannot be before the start.';
            return e;
          }}
          onSave={actions.open}
          onClose={() => setAddOpen(false)}
          onSaved={() => router.refresh()}
          saveLabel="Open period"
          savingLabel="Opening…"
          note="Opening a period does not restrict anything on its own — closing it does."
        />
      ) : null}

      {reopening ? (
        <NewEntryDrawer
          data-testid="reopen-period-drawer"
          title={`Reopen ${reopening.label}`}
          description="Reopening a closed period lets figures that have already been reported move again."
          fields={[
            { kind: 'textarea', id: 'reason', label: 'Why is this being reopened?', required: true, maxLength: 500, rows: 3, hint: 'Kept on the audit trail against your name.' },
          ]}
          initial={{ period_id: reopening.id }}
          validate={(v): Record<string, string> => ((v.reason ?? '').trim().length < 5 ? { reason: 'Give a reason of at least 5 characters.' } : {})}
          onSave={(v) => actions.reopen({ ...v, period_id: reopening.id })}
          onClose={() => setReopening(null)}
          onSaved={() => router.refresh()}
          saveLabel="Reopen period"
          savingLabel="Reopening…"
          note="This is the step an auditor asks about. The reason, your name and the time are all recorded."
        />
      ) : null}
    </div>
  );
}

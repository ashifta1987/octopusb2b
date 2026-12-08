// ODS T9 · Warehouse OS Reports summary view (server/client-safe, Part B).
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Panel } from '@octopus/ui/components/card';
import { buttonClass } from '@octopus/ui/styles';
import { EXCEPTION_KIND_LABEL, fmtHours, withinShare, type Report, type RetentionRow, type TimeStat } from '@/lib/warehouse-w6';
import { InlineNotice } from './wh-header-ods';
import { SettingsCard } from './reports-screen';

const PRESETS: [string, string][] = [
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
  ['last_30', 'Last 30 days'],
];

function QualityBar({ label, stat, target, testId }: { label: string; stat: TimeStat; target: string; testId: string }) {
  const share = withinShare(stat);
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <div className="flex justify-between gap-3 text-ods-body">
        <span className="font-semibold text-ods-navy">{label}</span>
        <span className="tabular-nums text-ods-navy">{share == null ? '—' : `${share}% within ${target}`}</span>
      </div>
      {share == null ? (
        <p className="m-0 text-ods-small text-ods-slate">
          {stat.measured === 0 && stat.n > 0
            ? 'No target set for these warehouses — set one below to see this bar.'
            : 'Nothing measured in this period.'}
        </p>
      ) : (
        <div role="img" aria-label={`${label}: ${share}% within target`} className="h-3 overflow-hidden rounded-ods-pill bg-ods-line">
          <div
            className={`h-full ${share >= 90 ? 'bg-ods-success' : share >= 70 ? 'bg-ods-warning' : 'bg-ods-danger'}`}
            style={{ width: `${share}%` }}
          />
        </div>
      )}
      <p className="m-0 text-ods-small text-ods-slate">
        {stat.n} measured · average {fmtHours(stat.avg_h)} · median {fmtHours(stat.median_h)}
      </p>
    </div>
  );
}

function targetText(r: Report, key: 'handoff_hours' | 'dock_to_shelf_hours') {
  const set = r.targets.map((t) => t[key]).filter((x): x is number => x != null);
  if (!set.length) return 'target';
  return new Set(set).size === 1 ? `${set[0]} h` : 'each warehouse’s target';
}

export function WarehouseReportsView({
  report: r,
  retention,
  badPeriod,
  from,
  to,
  org,
  basePath = '/office/warehouse/reports',
}: {
  report: Report | null;
  retention: RetentionRow[];
  badPeriod: boolean;
  from: string;
  to: string;
  org: string | null;
  basePath?: string;
}) {
  const csv = `/office/warehouse/reports/csv?from=${from}&to=${to}${org ? `&org=${org}` : ''}`;
  const kinds = r ? Object.keys(EXCEPTION_KIND_LABEL).filter((k) => r.totals.exceptions.by_kind[k]) : [];

  return (
    <div className="grid min-w-0 gap-4">
      <Panel title="Period and client" headingLevel={2}>
        <form method="get" className="flex flex-wrap items-end gap-3" data-testid="wh-rep-filter">
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy" htmlFor="wh-rep-from">
            <span>From</span>
            <input
              id="wh-rep-from"
              type="date"
              name="from"
              defaultValue={from}
              className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy" htmlFor="wh-rep-to">
            <span>To</span>
            <input
              id="wh-rep-to"
              type="date"
              name="to"
              defaultValue={to}
              className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy" htmlFor="wh-rep-client">
            <span>Client</span>
            <select
              id="wh-rep-client"
              name="org"
              defaultValue={org ?? ''}
              className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
            >
              <option value="">All clients</option>
              {(r?.clients ?? []).map((c) => (
                <option key={c.org_id} value={c.org_id}>{c.name}</option>
              ))}
            </select>
          </label>
          <button type="submit" className={buttonClass('primary', 'sm', false, 'secondary', 'outline')}>Show</button>
          <span className="flex flex-wrap gap-2">
            {PRESETS.map(([k, l]) => (
              <Link
                key={k}
                href={`${basePath}?preset=${k}${org ? `&org=${org}` : ''}`}
                className={buttonClass('secondary', 'sm')}
              >
                {l}
              </Link>
            ))}
          </span>
        </form>
        <p className="mt-2 mb-0 text-ods-small text-ods-slate">Dates are China time (the warehouse day). Up to one year.</p>
      </Panel>

      {badPeriod || !r ? (
        <InlineNotice tone="danger" role="alert" testId="wh-rep-bad-period">
          Choose a period of up to one year where “To” is not before “From”.
        </InlineNotice>
      ) : (
        <>
          <section aria-label="Totals" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Orders shipped', r.totals.orders_shipped.toLocaleString('en-US'), `${r.totals.units_shipped.toLocaleString('en-US')} units`, 'orders'],
              ['Order to handoff', fmtHours(r.totals.handoff.median_h), `median of ${r.totals.handoff.n} order${r.totals.handoff.n === 1 ? '' : 's'}`, 'handoff'],
              [
                'Dock to shelf',
                fmtHours(r.totals.dock_to_shelf.median_h),
                `median of ${r.totals.dock_to_shelf.n} notice${r.totals.dock_to_shelf.n === 1 ? '' : 's'}${
                  r.totals.dock_to_shelf.open ? ` · ${r.totals.dock_to_shelf.open} still being put away` : ''
                }`,
                'd2s',
              ],
              [
                'Exceptions',
                r.totals.exceptions.total.toLocaleString('en-US'),
                kinds.length ? kinds.map((k) => `${EXCEPTION_KIND_LABEL[k]} ${r.totals.exceptions.by_kind[k]}`).join(' · ') : 'None raised',
                'exceptions',
              ],
            ].map(([label, value, sub, id]) => (
              <div
                key={id}
                className="flex min-w-0 flex-col gap-1 rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card shadow-ods-card"
                data-testid={`wh-rep-tile-${id}`}
              >
                <div className="text-ods-label font-semibold text-ods-slate">{label}</div>
                <div className="text-ods-h1 font-bold leading-tight text-ods-navy tabular-nums">{value}</div>
                <div className="text-ods-small text-ods-slate">{sub}</div>
              </div>
            ))}
          </section>

          <Panel title="Service quality" description="Share of orders and stock notices inside the warehouse’s target." headingLevel={2} data-testid="wh-rep-quality">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <QualityBar label="Order to handoff" stat={r.totals.handoff} target={targetText(r, 'handoff_hours')} testId="wh-rep-bar-handoff" />
              <QualityBar label="Dock to shelf" stat={r.totals.dock_to_shelf} target={targetText(r, 'dock_to_shelf_hours')} testId="wh-rep-bar-d2s" />
            </div>
          </Panel>

          <Panel
            title="By client and warehouse"
            headingLevel={2}
            bodyClassName="p-0"
            data-testid="wh-rep-table"
            actions={
              <a href={csv} className={buttonClass('secondary', 'sm', false, 'utility', 'outline')} download data-testid="wh-rep-csv">
                <Download className="act-i" aria-hidden="true" />
                Download CSV
              </a>
            }
          >
            <div tabIndex={0} role="region" aria-label="Warehouse report by client and warehouse" className="ds-scroll overflow-x-auto">
              <table className="ds-tbl min-w-[900px]">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    <th scope="col">Warehouse</th>
                    <th scope="col">Orders shipped</th>
                    <th scope="col">Order to handoff (median)</th>
                    <th scope="col">Within target</th>
                    <th scope="col">Dock to shelf (median)</th>
                    <th scope="col">Within target</th>
                    <th scope="col">Exceptions</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="text-center text-ods-slate" data-testid="wh-rep-empty">
                        Nothing shipped, received or raised in this period.
                      </td>
                    </tr>
                  ) : (
                    r.rows.map((x) => {
                      const hs = withinShare(x.handoff);
                      const ds = withinShare(x.dock_to_shelf);
                      return (
                        <tr
                          key={`${x.org_id ?? 'octopus'}-${x.warehouse_code}`}
                          data-testid={`wh-rep-row-${x.org_id ?? 'octopus'}-${x.warehouse_code}`}
                        >
                          <td className="font-semibold text-ods-navy">{x.client}</td>
                          <td>{x.warehouse ?? x.warehouse_code}</td>
                          <td className="tabular-nums" data-testid="wh-rep-shipped">{x.orders_shipped}</td>
                          <td data-testid="wh-rep-handoff">
                            {fmtHours(x.handoff.median_h)}{x.handoff.n ? ` (${x.handoff.n})` : ''}
                          </td>
                          <td className="tabular-nums">{hs == null ? '—' : `${hs}%`}</td>
                          <td>
                            {fmtHours(x.dock_to_shelf.median_h)}{x.dock_to_shelf.n ? ` (${x.dock_to_shelf.n})` : ''}
                            {x.dock_to_shelf.open ? ` · ${x.dock_to_shelf.open} open` : ''}
                          </td>
                          <td className="tabular-nums">{ds == null ? '—' : `${ds}%`}</td>
                          <td>
                            {x.exceptions.total
                              ? `${x.exceptions.total} (${Object.entries(x.exceptions.by_kind)
                                  .map(([k, n]) => `${EXCEPTION_KIND_LABEL[k] ?? k} ${n}`)
                                  .join(', ')})`
                              : '0'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Panel>

          <p className="m-0 text-ods-small text-ods-slate">
            Order to handoff: from when the order reached the warehouse to its first hand-over to the carrier (or shipped time). Dock to shelf: from the delivery’s check-in at the dock to the last putaway, once every lot of the notice is released and placed. “Octopus stock” is Octopus’s own stock (Dropship).
          </p>
        </>
      )}

      <SettingsCard rows={retention} />
    </div>
  );
}

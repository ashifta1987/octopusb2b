'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, EmptyState, Notice, Stat, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { fmtDate } from '@/lib/format';
import {
  OPEX_COST_CENTRES,
  OPEX_DEPARTMENT_SCOPES,
  OPEX_PERIODS,
  REPORT_CURRENCIES,
  UNKNOWN_COST_LABEL,
  formatBreakEvenSales,
  formatContributionMargin,
  formatMinorCurrency,
  formatProfitMetric,
  formatRequiredDailyOrders,
  isUnknownCostStatus,
  profitStatusTone,
  type OperatingExpenseRow,
  type ProfitabilityReportResult,
  type QuoteLossFlagResult,
} from '@/lib/pricing/profitability';
import { PRICING_TIMEZONES, versionStatusTone } from '@/lib/pricing/versions';
import {
  activateOpexVersionAction,
  approveOpexVersionAction,
  cancelOpexVersionAction,
  checkQuoteLossFlagAction,
  copyOpexVersionAction,
  createOpexDraftAction,
  rejectOpexVersionAction,
  submitOpexVersionAction,
  updateOpexDraftAction,
  withdrawOpexVersionAction,
} from '@/app/admin/pricing/report-actions';
import type { PricingActionResult } from '@/app/admin/pricing/actions';

export interface ProfitabilityScopeFilters {
  from: string;
  to: string;
  department: string;
  costCentre: string;
  currency: string;
}

export interface ProfitabilityClientProps {
  report: ProfitabilityReportResult;
  opexRows: OperatingExpenseRow[];
  actorNames: Record<string, string>;
  filters: ProfitabilityScopeFilters;
  meId: string;
  isAdmin: boolean;
  canEditOpex: boolean;
  canApproveOpex: boolean;
}

function toLocalDateTimeValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 16);
}

export function ProfitabilityClient({
  report,
  opexRows,
  actorNames,
  filters,
  meId,
  isAdmin,
  canEditOpex,
  canApproveOpex,
}: ProfitabilityClientProps) {
  const router = useRouter();
  const [navPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PricingActionResult<unknown> | null>(null);

  const [scopeDraft, setScopeDraft] = useState<ProfitabilityScopeFilters>(filters);
  const [activeTab, setActiveTab] = useState<'contribution' | 'departments' | 'customers' | 'products' | 'lanes' | 'quotes'>('contribution');

  // OpEx create draft state (ALL value inputs empty by default)
  const [showCreateOpex, setShowCreateOpex] = useState(false);
  const [opexCreate, setOpexCreate] = useState({
    scope_key: 'default',
    category: '',
    period: 'monthly',
    period_month: '',
    amount_minor: '',
    currency: 'USD',
    department_scope: 'ALL',
    cost_centre: 'shared',
    effective_from_local: '',
    effective_to_local: '',
    effective_timezone: 'UTC',
    note: '',
  });

  // Selected OpEx row for edit / governance
  const [selectedOpexId, setSelectedOpexId] = useState<string | null>(() => opexRows[0]?.id ?? null);
  const selectedOpex = useMemo(
    () => opexRows.find((r) => r.id === selectedOpexId) ?? opexRows[0] ?? null,
    [opexRows, selectedOpexId],
  );

  const [editOpex, setEditOpex] = useState(() => ({
    id: selectedOpex?.id ?? '',
    scope_key: selectedOpex?.scope_key ?? 'default',
    category: selectedOpex?.category ?? '',
    period: String(selectedOpex?.period ?? 'monthly'),
    period_month: selectedOpex?.period_month ? String(selectedOpex.period_month).slice(0, 7) : '',
    amount_minor: selectedOpex?.amount_minor != null ? String(selectedOpex.amount_minor) : '',
    currency: selectedOpex?.currency ?? 'USD',
    department_scope: selectedOpex?.department_scope ?? 'ALL',
    cost_centre: selectedOpex?.cost_centre ?? 'shared',
    effective_from_local: toLocalDateTimeValue(selectedOpex?.effective_from),
    effective_to_local: toLocalDateTimeValue(selectedOpex?.effective_to),
    effective_timezone: selectedOpex?.effective_timezone ?? 'UTC',
    note: selectedOpex?.note ?? '',
  }));

  const selectOpexRow = (row: OperatingExpenseRow) => {
    setSelectedOpexId(row.id);
    setEditOpex({
      id: row.id,
      scope_key: row.scope_key,
      category: row.category,
      period: String(row.period ?? 'monthly'),
      period_month: row.period_month ? String(row.period_month).slice(0, 7) : '',
      amount_minor: row.amount_minor != null ? String(row.amount_minor) : '',
      currency: row.currency ?? 'USD',
      department_scope: row.department_scope ?? '',
      cost_centre: row.cost_centre ?? '',
      effective_from_local: toLocalDateTimeValue(row.effective_from),
      effective_to_local: toLocalDateTimeValue(row.effective_to),
      effective_timezone: row.effective_timezone ?? 'UTC',
      note: row.note ?? '',
    });
  };

  // OpEx governance modals/fields
  const [approveMode, setApproveMode] = useState<'activate_now' | 'approve_only' | 'schedule'>('activate_now');
  const [schedLocal, setSchedLocal] = useState('');
  const [schedTz, setSchedTz] = useState('UTC');
  const [ownerOverride, setOwnerOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');

  // Quote loss checker state
  const [quoteType, setQuoteType] = useState<'quote' | 'brand_quote' | 'tk_quote'>('quote');
  const [quoteIdInput, setQuoteIdInput] = useState('');
  const [quoteCheckResult, setQuoteCheckResult] = useState<QuoteLossFlagResult | null>(null);

  const cur = report.currency || 'USD';
  const sum = report.summary;

  const applyScopeFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const sp = new URLSearchParams();
    if (scopeDraft.from) sp.set('from', scopeDraft.from);
    if (scopeDraft.to) sp.set('to', scopeDraft.to);
    if (scopeDraft.department && scopeDraft.department !== 'ALL') sp.set('dept', scopeDraft.department);
    if (scopeDraft.costCentre && scopeDraft.costCentre !== 'all') sp.set('cc', scopeDraft.costCentre);
    if (scopeDraft.currency) sp.set('currency', scopeDraft.currency);
    const qs = sp.toString();
    startTransition(() => {
      router.push(qs ? `/admin/pricing/profitability?${qs}` : '/admin/pricing/profitability');
    });
  };

  const runAction = async (
    fn: () => Promise<PricingActionResult<unknown>>,
    onSuccess?: (res: PricingActionResult<unknown>) => void,
  ) => {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fn();
      setFeedback(res);
      if (res.ok) {
        onSuccess?.(res);
        startTransition(() => router.refresh());
      }
    } finally {
      setBusy(false);
    }
  };

  const selectedIsSelf = selectedOpex ? selectedOpex.proposed_by === meId : false;

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-profitability-page">
      {/* Fail-closed Unknown-Cost Notice */}
      {isUnknownCostStatus(report.profit_status, report.cost_source_status) || sum.opex_status === 'unknown' ? (
        <Notice tone="amber">
          <div data-testid="profitability-unknown-notice">
            <strong>{UNKNOWN_COST_LABEL}:</strong>{' '}
            Missing direct variable costs ({sum.unknown_cost_count} order(s)) or unconfigured/null active operating expenses ({sum.opex_status}) force profit, contribution, and break-even metrics to{' '}
            <strong>{UNKNOWN_COST_LABEL}</strong> — never 0 or an inferred profit figure.
          </div>
        </Notice>
      ) : (
        <Notice tone="blue">
          <strong>Cost coverage:</strong> {report.cost_source_status} · Actual vs estimated variable costs remain separated across all breakdowns.
        </Notice>
      )}

      {feedback && (
        <div data-testid="profitability-feedback">
          <Notice tone={feedback.ok ? 'green' : 'red'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{feedback.ok ? feedback.message : feedback.error}</span>
              {feedback.redirect && (
                <a href={feedback.redirect} className="btn btn-dark btn-sm">
                  Verify 2FA code →
                </a>
              )}
            </div>
          </Notice>
        </div>
      )}

      {/* Report Scope & Date Range Selector */}
      <Card title="Profitability report scope &amp; date range" className="min-w-0 overflow-hidden">
        <form
          onSubmit={applyScopeFilters}
          className="px-6 pb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end"
          data-testid="profitability-scope-form"
        >
          <div className="min-w-0">
            <label htmlFor="prof-from" className="label">From date</label>
            <input
              id="prof-from"
              type="date"
              value={scopeDraft.from}
              onChange={(e) => setScopeDraft((p) => ({ ...p, from: e.target.value }))}
              className="input w-full"
              data-testid="profitability-from"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="prof-to" className="label">To date</label>
            <input
              id="prof-to"
              type="date"
              value={scopeDraft.to}
              onChange={(e) => setScopeDraft((p) => ({ ...p, to: e.target.value }))}
              className="input w-full"
              data-testid="profitability-to"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="prof-dept" className="label">Department scope</label>
            <select
              id="prof-dept"
              value={scopeDraft.department}
              onChange={(e) => setScopeDraft((p) => ({ ...p, department: e.target.value }))}
              className="input w-full"
              data-testid="profitability-dept-scope"
            >
              <option value="ALL">All departments</option>
              {OPEX_DEPARTMENT_SCOPES.filter((d) => d !== 'ALL').map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
              <option value="PLATFORM">PLATFORM</option>
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="prof-cc" className="label">Cost centre</label>
            <select
              id="prof-cc"
              value={scopeDraft.costCentre}
              onChange={(e) => setScopeDraft((p) => ({ ...p, costCentre: e.target.value }))}
              className="input w-full"
              data-testid="profitability-cc-scope"
            >
              <option value="all">All cost centres</option>
              {OPEX_COST_CENTRES.map((cc) => (
                <option key={cc} value={cc}>{cc}</option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="prof-cur" className="label">Report currency</label>
            <select
              id="prof-cur"
              value={scopeDraft.currency}
              onChange={(e) => setScopeDraft((p) => ({ ...p, currency: e.target.value }))}
              className="input w-full"
              data-testid="profitability-currency"
            >
              {REPORT_CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={navPending}
            data-testid="profitability-apply-scope"
            className="btn btn-primary"
          >
            {navPending ? 'Loading…' : 'Update report'}
          </button>
        </form>
      </Card>

      {/* Summary KPI Grid (Fail-Closed Unknown Handling) */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="profitability-kpis">
        <div data-testid="kpi-revenue">
          <Stat
            label="Department revenue"
            value={formatMinorCurrency(sum.revenue_minor, cur)}
            hint={`${sum.order_count} order(s) in window`}
          />
        </div>
        <div data-testid="kpi-direct-variable-costs">
          <Stat
            label="Direct variable costs"
            value={formatProfitMetric(sum.direct_variable_costs_minor, cur, sum.contribution_status, report.cost_source_status)}
            hint={`Actual: ${formatMinorCurrency(sum.actual_variable_cost_minor, cur)} (${sum.actual_cost_count}) · Est: ${formatMinorCurrency(sum.estimated_variable_cost_minor, cur)} (${sum.estimated_cost_count})`}
            hintTone={sum.unknown_cost_count > 0 ? 'warn' : undefined}
          />
        </div>
        <div data-testid="kpi-gross-profit">
          <Stat
            label="Gross profit"
            value={formatProfitMetric(sum.gross_profit_minor, cur, sum.gross_profit_status, report.cost_source_status)}
            hint={`Status: ${sum.gross_profit_status}`}
            hintTone={sum.gross_profit_status === 'unknown' ? 'warn' : 'ok'}
          />
        </div>
        <div data-testid="kpi-contribution">
          <Stat
            label="Contribution &amp; margin"
            value={formatProfitMetric(sum.contribution_minor, cur, sum.contribution_status, report.cost_source_status)}
            hint={`Margin: ${formatContributionMargin(sum.contribution_margin, sum.contribution_margin_bp, sum.contribution_status, report.cost_source_status)}`}
            hintTone={sum.contribution_status === 'unknown' ? 'warn' : 'ok'}
          />
        </div>
        <div data-testid="kpi-fixed-opex">
          <Stat
            label="Fixed operating expenses"
            value={formatProfitMetric(sum.fixed_opex_minor, cur, sum.opex_status)}
            hint={`OpEx status: ${sum.opex_status}`}
            hintTone={sum.opex_status === 'unknown' ? 'warn' : 'ok'}
          />
        </div>
        <div data-testid="kpi-break-even-sales">
          <Stat
            label="Break-even sales"
            value={formatBreakEvenSales(sum.break_even_sales_minor, cur, sum.break_even_status)}
            hint={`Remaining: ${formatProfitMetric(sum.remaining_break_even_minor, cur, sum.opex_status === 'unknown' || sum.contribution_status === 'unknown' ? 'unknown' : sum.break_even_status)}`}
            hintTone={sum.break_even_status !== 'known' ? 'warn' : 'ok'}
          />
        </div>
        <div data-testid="kpi-required-daily-orders">
          <Stat
            label="Required daily order volume"
            value={formatRequiredDailyOrders(sum.required_daily_order_volume, sum.required_daily_order_volume_status, sum.remaining_days_in_month)}
            hint={`${sum.elapsed_days} elapsed / ${sum.days_in_month} days in month`}
            hintTone={sum.required_daily_order_volume_status === 'unknown' ? 'warn' : undefined}
          />
        </div>
        <div data-testid="kpi-projected-operating-profit">
          <Stat
            label="Projected month-end operating profit"
            value={formatProfitMetric(sum.projected_month_end_operating_profit_minor, cur, sum.projected_operating_profit_status, report.cost_source_status)}
            hint={`MTD contribution: ${formatProfitMetric(sum.mtd_contribution_minor, cur, sum.contribution_status, report.cost_source_status)}`}
            hintTone={sum.projected_operating_profit_status === 'unknown' ? 'warn' : 'ok'}
          />
        </div>
      </div>

      {/* Missing Cost Sources */}
      {report.missing_cost_sources.length > 0 && (
        <Card title={`Missing cost sources (${report.missing_cost_sources.length})`} className="min-w-0 overflow-hidden">
          <div className="px-6 pb-5 grid gap-2" data-testid="profitability-missing-sources">
            {report.missing_cost_sources.map((ms, idx) => (
              <div
                key={`${ms.source}-${ms.line}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-warn-line bg-warn-bg/50 px-4 py-2.5 text-xs"
              >
                <div>
                  <strong className="text-ink mono">{ms.source}</strong> · {ms.line}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-warn font-bold">{ms.status}</span>
                  <span className="mono text-muted">({ms.missing_count})</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Breakdown Tabs */}
      <Card title="Profitability breakdowns &amp; loss-making quote flags" className="min-w-0 overflow-hidden">
        <div className="px-6 pb-4 flex flex-wrap gap-2" role="tablist" aria-label="Profitability breakdown views">
          {(
            [
              ['contribution', 'Daily & Monthly Contribution'],
              ['departments', `Departments (${report.by_department.length}) & Cost Centres (${report.by_cost_centre.length})`],
              ['customers', `Customers (${report.by_customer.length})`],
              ['products', `Products (${report.by_product.length})`],
              ['lanes', `Shipping Lanes (${report.by_shipping_lane.length})`],
              ['quotes', `Loss-Making Quotes (${report.loss_making_quotes.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              onClick={() => setActiveTab(key)}
              data-testid={`prof-tab-${key}`}
              className={cn('chip', activeTab === key && 'is-on')}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Daily & Monthly Contribution */}
        {activeTab === 'contribution' && (
          <div className="px-6 pb-6 flex flex-col gap-6" data-testid="prof-panel-contribution">
            <div>
              <h3 className="text-sm font-bold text-ink mb-2">Daily contribution (actual vs estimated separated)</h3>
              <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Daily contribution">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className="th">Date</th>
                      <th scope="col" className="th">Revenue</th>
                      <th scope="col" className="th">Actual variable cost</th>
                      <th scope="col" className="th">Estimated variable cost</th>
                      <th scope="col" className="th">Direct variable costs</th>
                      <th scope="col" className="th">Contribution</th>
                      <th scope="col" className="th">Cost status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.daily_contribution.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <EmptyState
                            title="No transactions in selected date range"
                            body="Contribution remains empty until paid/held orders or ledger revenue exist in scope."
                          />
                        </td>
                      </tr>
                    ) : (
                      report.daily_contribution.map((d) => (
                        <tr key={d.date}>
                          <td className="td mono text-xs">{d.date}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(d.revenue_minor, cur)}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(d.actual_variable_cost_minor, cur)}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(d.estimated_variable_cost_minor, cur)}</td>
                          <td className="td mono text-xs">{formatProfitMetric(d.direct_variable_costs_minor, cur, d.profit_status, d.cost_source_status)}</td>
                          <td className="td mono text-xs font-bold">{formatProfitMetric(d.contribution_minor, cur, d.profit_status, d.cost_source_status)}</td>
                          <td className="td">
                            <StatusBadge status={d.profit_status} label={`${d.profit_status} (${d.cost_source_status})`} tone={profitStatusTone(d.profit_status)} />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-bold text-ink mb-2">Monthly contribution &amp; operating profit</h3>
              <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Monthly contribution">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className="th">Month</th>
                      <th scope="col" className="th">Revenue</th>
                      <th scope="col" className="th">Actual var. cost</th>
                      <th scope="col" className="th">Est. var. cost</th>
                      <th scope="col" className="th">Contribution</th>
                      <th scope="col" className="th">Fixed OpEx</th>
                      <th scope="col" className="th">Operating profit</th>
                      <th scope="col" className="th">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.monthly_contribution.length === 0 ? (
                      <tr>
                        <td colSpan={8}>
                          <EmptyState title="No monthly data in selected range" />
                        </td>
                      </tr>
                    ) : (
                      report.monthly_contribution.map((m) => (
                        <tr key={m.month}>
                          <td className="td mono text-xs">{m.month}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(m.revenue_minor, cur)}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(m.actual_variable_cost_minor, cur)}</td>
                          <td className="td mono text-xs">{formatMinorCurrency(m.estimated_variable_cost_minor, cur)}</td>
                          <td className="td mono text-xs">{formatProfitMetric(m.contribution_minor, cur, m.profit_status, m.cost_source_status)}</td>
                          <td className="td mono text-xs">{formatProfitMetric(m.fixed_opex_minor, cur, sum.opex_status)}</td>
                          <td className="td mono text-xs font-bold">{formatProfitMetric(m.operating_profit_minor, cur, m.profit_status, m.cost_source_status)}</td>
                          <td className="td">
                            <StatusBadge status={m.profit_status} label={`${m.profit_status} (${m.cost_source_status})`} tone={profitStatusTone(m.profit_status)} />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* By Department & Cost Centre */}
        {activeTab === 'departments' && (
          <div className="px-6 pb-6 flex flex-col gap-6" data-testid="prof-panel-departments">
            <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Department profitability">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th scope="col" className="th">Department</th>
                    <th scope="col" className="th">Revenue</th>
                    <th scope="col" className="th">Goods COGS</th>
                    <th scope="col" className="th">Actual var. cost</th>
                    <th scope="col" className="th">Est. var. cost</th>
                    <th scope="col" className="th">Gross profit</th>
                    <th scope="col" className="th">Contribution</th>
                    <th scope="col" className="th">Margin</th>
                    <th scope="col" className="th">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_department.length === 0 ? (
                    <tr>
                      <td colSpan={9}><EmptyState title="No department revenue/costs in scope" /></td>
                    </tr>
                  ) : (
                    report.by_department.map((d) => (
                      <tr key={d.department}>
                        <td className="td font-bold text-ink">{d.department}</td>
                        <td className="td mono text-xs">{formatMinorCurrency(d.revenue_minor, cur)}</td>
                        <td className="td mono text-xs">{formatProfitMetric(d.goods_cogs_minor, cur, d.profit_status, d.cost_source_status)}</td>
                        <td className="td mono text-xs">{formatMinorCurrency(d.actual_variable_cost_minor, cur)}</td>
                        <td className="td mono text-xs">{formatMinorCurrency(d.estimated_variable_cost_minor, cur)}</td>
                        <td className="td mono text-xs">{formatProfitMetric(d.gross_profit_minor, cur, d.profit_status, d.cost_source_status)}</td>
                        <td className="td mono text-xs font-bold">{formatProfitMetric(d.contribution_minor, cur, d.profit_status, d.cost_source_status)}</td>
                        <td className="td mono text-xs">{formatContributionMargin(d.contribution_margin, null, d.profit_status, d.cost_source_status)}</td>
                        <td className="td"><StatusBadge status={d.profit_status} label={d.cost_source_status} tone={profitStatusTone(d.profit_status)} /></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Cost centre profitability">
              <h3 className="text-sm font-bold text-ink mb-2">Cost-centre alignment</h3>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th scope="col" className="th">Cost centre</th>
                    <th scope="col" className="th">Direct variable costs</th>
                    <th scope="col" className="th">Contribution</th>
                    <th scope="col" className="th">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_cost_centre.length === 0 ? (
                    <tr><td colSpan={4}><EmptyState title="No cost-centre entries in scope" /></td></tr>
                  ) : (
                    report.by_cost_centre.map((cc) => (
                      <tr key={cc.centre}>
                        <td className="td font-bold text-ink">{cc.centre}</td>
                        <td className="td mono text-xs">{formatProfitMetric(cc.direct_variable_costs_minor, cur, cc.profit_status, cc.cost_source_status)}</td>
                        <td className="td mono text-xs font-bold">{formatProfitMetric(cc.contribution_minor, cur, cc.profit_status, cc.cost_source_status)}</td>
                        <td className="td"><StatusBadge status={cc.profit_status} label={cc.cost_source_status} tone={profitStatusTone(cc.profit_status)} /></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Customers */}
        {activeTab === 'customers' && (
          <div className="px-6 pb-6 overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Customer profitability" data-testid="prof-panel-customers">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className="th">Customer</th>
                  <th scope="col" className="th">Orders</th>
                  <th scope="col" className="th">Revenue</th>
                  <th scope="col" className="th">Actual var. cost</th>
                  <th scope="col" className="th">Est. var. cost</th>
                  <th scope="col" className="th">Contribution</th>
                  <th scope="col" className="th">Margin</th>
                  <th scope="col" className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {report.by_customer.length === 0 ? (
                  <tr><td colSpan={8}><EmptyState title="No customer profitability rows in scope" /></td></tr>
                ) : (
                  report.by_customer.map((c) => (
                    <tr key={c.org_id}>
                      <td className="td">
                        <div className="font-semibold text-ink">{c.org_name}</div>
                        {c.buyer_code && <div className="mono text-[11px] text-muted">{c.buyer_code}</div>}
                      </td>
                      <td className="td mono text-xs">{c.order_count}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(c.revenue_minor, cur)}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(c.actual_variable_cost_minor, cur)}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(c.estimated_variable_cost_minor, cur)}</td>
                      <td className="td mono text-xs font-bold">{formatProfitMetric(c.contribution_minor, cur, c.profit_status, c.cost_source_status)}</td>
                      <td className="td mono text-xs">{formatContributionMargin(c.contribution_margin, null, c.profit_status, c.cost_source_status)}</td>
                      <td className="td"><StatusBadge status={c.profit_status} label={c.cost_source_status} tone={profitStatusTone(c.profit_status)} /></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Products */}
        {activeTab === 'products' && (
          <div className="px-6 pb-6 overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Product profitability" data-testid="prof-panel-products">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className="th">Product</th>
                  <th scope="col" className="th">Kind</th>
                  <th scope="col" className="th">Units</th>
                  <th scope="col" className="th">Revenue</th>
                  <th scope="col" className="th">Goods COGS</th>
                  <th scope="col" className="th">Gross profit</th>
                  <th scope="col" className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {report.by_product.length === 0 ? (
                  <tr><td colSpan={7}><EmptyState title="No product profitability rows in scope" /></td></tr>
                ) : (
                  report.by_product.map((p) => (
                    <tr key={`${p.product_kind}-${p.product_id}`}>
                      <td className="td font-semibold text-ink">{p.product_title}</td>
                      <td className="td mono text-xs">{p.product_kind}</td>
                      <td className="td mono text-xs">{p.units_sold}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(p.revenue_minor, cur)}</td>
                      <td className="td mono text-xs">{formatProfitMetric(p.goods_cogs_minor, cur, p.profit_status, p.cost_source_status)}</td>
                      <td className="td mono text-xs font-bold">{formatProfitMetric(p.gross_profit_minor, cur, p.profit_status, p.cost_source_status)}</td>
                      <td className="td"><StatusBadge status={p.profit_status} label={p.cost_source_status} tone={profitStatusTone(p.profit_status)} /></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Shipping Lanes */}
        {activeTab === 'lanes' && (
          <div className="px-6 pb-6 overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Shipping lane profitability" data-testid="prof-panel-lanes">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className="th">Lane (Origin → Dest)</th>
                  <th scope="col" className="th">Service</th>
                  <th scope="col" className="th">Shipments</th>
                  <th scope="col" className="th">Shipping rev.</th>
                  <th scope="col" className="th">Actual carrier</th>
                  <th scope="col" className="th">Est. carrier</th>
                  <th scope="col" className="th">Total carrier cost</th>
                  <th scope="col" className="th">Lane contribution</th>
                  <th scope="col" className="th">Status</th>
                </tr>
              </thead>
              <tbody>
                {report.by_shipping_lane.length === 0 ? (
                  <tr><td colSpan={9}><EmptyState title="No shipping lanes in scope" /></td></tr>
                ) : (
                  report.by_shipping_lane.map((l, idx) => (
                    <tr key={`${l.origin}-${l.destination}-${l.service}-${idx}`}>
                      <td className="td mono text-xs font-bold">{l.origin} → {l.destination}</td>
                      <td className="td mono text-xs">{l.service}</td>
                      <td className="td mono text-xs">{l.shipment_count}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(l.shipping_revenue_minor, cur)}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(l.actual_carrier_cost_minor, cur)}</td>
                      <td className="td mono text-xs">{formatMinorCurrency(l.estimated_carrier_cost_minor, cur)}</td>
                      <td className="td mono text-xs">{formatProfitMetric(l.carrier_cost_minor, cur, l.profit_status, l.cost_source_status)}</td>
                      <td className="td mono text-xs font-bold">{formatProfitMetric(l.lane_contribution_minor, cur, l.profit_status, l.cost_source_status)}</td>
                      <td className="td"><StatusBadge status={l.profit_status} label={l.cost_source_status} tone={profitStatusTone(l.profit_status)} /></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Loss-Making Quotes */}
        {activeTab === 'quotes' && (
          <div className="px-6 pb-6 flex flex-col gap-5" data-testid="prof-panel-quotes">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData();
                fd.set('quote_type', quoteType);
                fd.set('quote_id', quoteIdInput);
                runAction(
                  () => checkQuoteLossFlagAction(fd),
                  (res) => setQuoteCheckResult((res.data as QuoteLossFlagResult) ?? null),
                );
              }}
              className="rounded-[12px] border border-line bg-pearl p-4 grid gap-3 sm:grid-cols-[180px_1fr_auto] items-end"
              data-testid="quote-loss-check-form"
            >
              <div>
                <label htmlFor="qlc-type" className="label">Quote type</label>
                <select
                  id="qlc-type"
                  value={quoteType}
                  onChange={(e) => setQuoteType(e.target.value as 'quote' | 'brand_quote' | 'tk_quote')}
                  className="input w-full"
                >
                  <option value="quote">B2B Sourcing Quote</option>
                  <option value="brand_quote">Make My Brand Quote</option>
                  <option value="tk_quote">Turnkey Client Quote</option>
                </select>
              </div>
              <div>
                <label htmlFor="qlc-id" className="label">Quote UUID</label>
                <input
                  id="qlc-id"
                  value={quoteIdInput}
                  onChange={(e) => setQuoteIdInput(e.target.value)}
                  placeholder="UUID to check via pricing_check_quote_loss_flag()"
                  className="input mono w-full"
                />
              </div>
              <button type="submit" disabled={busy || !quoteIdInput.trim()} className="btn btn-dark btn-sm">
                Evaluate margin flag
              </button>
            </form>

            {quoteCheckResult && (
              <Notice tone={quoteCheckResult.flagged ? 'amber' : 'green'}>
                <div className="text-xs">
                  <strong>{quoteCheckResult.quote_code}</strong> ({quoteCheckResult.quote_type}) · Flag:{' '}
                  <code className="mono">{quoteCheckResult.flag_kind}</code> · Margin:{' '}
                  {quoteCheckResult.margin_bp != null ? `${quoteCheckResult.margin_bp} bp` : UNKNOWN_COST_LABEL} ·
                  Approval hook: <code className="mono">{quoteCheckResult.approval_policy_hook}</code> (
                  {quoteCheckResult.existing_approval_status ?? 'none'})
                </div>
              </Notice>
            )}

            <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Loss-making quote flags">
              <table className="w-full border-collapse" data-testid="loss-making-quotes-table">
                <thead>
                  <tr>
                    <th scope="col" className="th">Quote</th>
                    <th scope="col" className="th">Flag kind</th>
                    <th scope="col" className="th">Margin</th>
                    <th scope="col" className="th">Cost status</th>
                    <th scope="col" className="th">Staff approvals hook</th>
                  </tr>
                </thead>
                <tbody>
                  {report.loss_making_quotes.length === 0 ? (
                    <tr>
                      <td colSpan={5}>
                        <EmptyState
                          title="No loss-making or missing-cost quotes flagged"
                          body="Quotes below supplier cost, below sourcing_min_margin_bp, or with unknown supplier cost appear here."
                        />
                      </td>
                    </tr>
                  ) : (
                    report.loss_making_quotes.map((q) => (
                      <tr key={`${q.quote_type}-${q.quote_id}`}>
                        <td className="td">
                          <div className="mono text-xs font-bold text-ink">{q.quote_code}</div>
                          <div className="text-[11px] text-muted">{q.quote_type} · {q.currency}</div>
                        </td>
                        <td className="td">
                          <StatusBadge status={q.flag_kind} tone={profitStatusTone(q.flag_kind)} />
                        </td>
                        <td className="td mono text-xs">
                          {q.margin_bp != null ? `${(q.margin_bp / 100).toFixed(2)}% (${q.margin_bp} bp)` : UNKNOWN_COST_LABEL}
                        </td>
                        <td className="td text-xs">{q.cost_source_status}</td>
                        <td className="td text-xs">
                          <code className="mono">{q.approval_policy_hook}</code>:{' '}
                          {q.existing_approval_status ?? (q.requires_approval_review ? 'review required' : '—')}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>

      {/* Operating Expenses (Governed Table: operating_expenses) */}
      <Card
        title={`Operating expenses (${opexRows.length}) — INTERNAL_COST`}
        action={
          canEditOpex ? (
            <button
              type="button"
              onClick={() => setShowCreateOpex((v) => !v)}
              data-testid="opex-new-draft-toggle"
              className="btn btn-primary btn-sm"
            >
              {showCreateOpex ? 'Close new OpEx draft' : '+ New operating expense draft'}
            </button>
          ) : undefined
        }
        className="min-w-0 overflow-hidden"
      >
        <p className="px-6 -mt-1 pb-4 text-xs text-muted">
          Governed by <code className="mono">guard_pricing_governed_version()</code>. Always <code className="mono">INTERNAL_COST</code>,{' '}
          <code className="mono">customer_visible = false</code>, <code className="mono">published = false</code>. Leave amount blank when unknown (never enter 0 as a placeholder).
        </p>

        {/* Create New OpEx Draft */}
        {showCreateOpex && canEditOpex && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              for (const [k, v] of Object.entries(opexCreate)) fd.set(k, v);
              runAction(
                () => createOpexDraftAction(fd),
                (res) => {
                  const id = (res.data as { id?: string } | undefined)?.id;
                  if (id) setSelectedOpexId(id);
                  setShowCreateOpex(false);
                  setOpexCreate((prev) => ({
                    ...prev,
                    category: '',
                    amount_minor: '',
                    period_month: '',
                    effective_from_local: '',
                    effective_to_local: '',
                    note: '',
                  }));
                },
              );
            }}
            className="mx-6 mb-6 rounded-[12px] border border-line bg-pearl p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            data-testid="opex-create-form"
          >
            <div>
              <label htmlFor="opex-c-scope" className="label">Scope key</label>
              <input
                id="opex-c-scope"
                value={opexCreate.scope_key}
                onChange={(e) => setOpexCreate((p) => ({ ...p, scope_key: e.target.value }))}
                required
                className="input mono w-full"
                data-testid="opex-create-scope"
              />
            </div>
            <div>
              <label htmlFor="opex-c-cat" className="label">Category</label>
              <input
                id="opex-c-cat"
                value={opexCreate.category}
                onChange={(e) => setOpexCreate((p) => ({ ...p, category: e.target.value }))}
                required
                maxLength={80}
                placeholder="e.g. warehouse_rent, payroll"
                className="input w-full"
                data-testid="opex-create-category"
              />
            </div>
            <div>
              <label htmlFor="opex-c-period" className="label">Period</label>
              <select
                id="opex-c-period"
                value={opexCreate.period}
                onChange={(e) => setOpexCreate((p) => ({ ...p, period: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-period"
              >
                {OPEX_PERIODS.map((per) => (
                  <option key={per} value={per}>{per}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opex-c-amt" className="label">Amount (minor units · blank = unknown)</label>
              <input
                id="opex-c-amt"
                value={opexCreate.amount_minor}
                onChange={(e) => setOpexCreate((p) => ({ ...p, amount_minor: e.target.value }))}
                placeholder="Empty = Unknown"
                className="input mono w-full"
                data-testid="opex-create-amount"
              />
            </div>
            <div>
              <label htmlFor="opex-c-cur" className="label">Currency (ISO-3)</label>
              <select
                id="opex-c-cur"
                value={opexCreate.currency}
                onChange={(e) => setOpexCreate((p) => ({ ...p, currency: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-currency"
              >
                {REPORT_CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opex-c-dept" className="label">Department scope</label>
              <select
                id="opex-c-dept"
                value={opexCreate.department_scope}
                onChange={(e) => setOpexCreate((p) => ({ ...p, department_scope: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-dept"
              >
                <option value="">Unspecified (all)</option>
                {OPEX_DEPARTMENT_SCOPES.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opex-c-cc" className="label">Cost centre</label>
              <select
                id="opex-c-cc"
                value={opexCreate.cost_centre}
                onChange={(e) => setOpexCreate((p) => ({ ...p, cost_centre: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-cc"
              >
                <option value="">Unspecified</option>
                {OPEX_COST_CENTRES.map((cc) => (
                  <option key={cc} value={cc}>{cc}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opex-c-month" className="label">Period month (optional)</label>
              <input
                id="opex-c-month"
                type="month"
                value={opexCreate.period_month}
                onChange={(e) => setOpexCreate((p) => ({ ...p, period_month: e.target.value }))}
                className="input w-full"
              />
            </div>
            <div>
              <label htmlFor="opex-c-eff-from" className="label">Effective from</label>
              <input
                id="opex-c-eff-from"
                type="datetime-local"
                value={opexCreate.effective_from_local}
                onChange={(e) => setOpexCreate((p) => ({ ...p, effective_from_local: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-eff-from"
              />
            </div>
            <div>
              <label htmlFor="opex-c-eff-to" className="label">Effective to</label>
              <input
                id="opex-c-eff-to"
                type="datetime-local"
                value={opexCreate.effective_to_local}
                onChange={(e) => setOpexCreate((p) => ({ ...p, effective_to_local: e.target.value }))}
                className="input w-full"
                data-testid="opex-create-eff-to"
              />
            </div>
            <div>
              <label htmlFor="opex-c-tz" className="label">Timezone</label>
              <select
                id="opex-c-tz"
                value={opexCreate.effective_timezone}
                onChange={(e) => setOpexCreate((p) => ({ ...p, effective_timezone: e.target.value }))}
                className="input w-full"
              >
                {PRICING_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="opex-c-note" className="label">Note</label>
              <input
                id="opex-c-note"
                value={opexCreate.note}
                onChange={(e) => setOpexCreate((p) => ({ ...p, note: e.target.value }))}
                placeholder="Draft rationale"
                className="input w-full"
                data-testid="opex-create-note"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap gap-2">
              <button type="submit" disabled={busy} data-testid="opex-create-submit" className="btn btn-primary btn-sm">
                {busy ? 'Creating…' : 'Create OpEx draft'}
              </button>
              <button type="button" onClick={() => setShowCreateOpex(false)} className="btn btn-ghost btn-sm">
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* OpEx Table + Detail Split */}
        <div className="px-6 pb-6 grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] items-start">
          <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Operating expenses list">
            <table className="w-full border-collapse" data-testid="opex-list-table">
              <thead>
                <tr>
                  <th scope="col" className="th">Scope / Category</th>
                  <th scope="col" className="th">Period &amp; Dept</th>
                  <th scope="col" className="th">Amount</th>
                  <th scope="col" className="th">Status</th>
                  <th scope="col" className="th">Action</th>
                </tr>
              </thead>
              <tbody>
                {opexRows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState
                        title="No operating expenses configured"
                        body="Operating expenses start empty (unknown). Create a draft above to configure fixed daily or monthly costs."
                      />
                    </td>
                  </tr>
                ) : (
                  opexRows.map((row) => {
                    const isSel = selectedOpex?.id === row.id;
                    return (
                      <tr
                        key={row.id}
                        data-testid={`opex-row-${row.scope_key}-v${row.version}`}
                        className={isSel ? 'bg-tint-2' : undefined}
                      >
                        <td className="td">
                          <div className="mono text-xs font-bold text-ink">{row.scope_key} · v{row.version}</div>
                          <div className="text-xs text-muted">{row.category}</div>
                        </td>
                        <td className="td text-xs">
                          <div>{row.period} · {row.department_scope ?? 'ALL'}</div>
                          <div className="mono text-[11px] text-muted">{row.cost_centre ?? 'shared'}</div>
                        </td>
                        <td className="td mono text-xs">
                          {row.amount_minor == null ? (
                            <span className="text-warn font-semibold">{UNKNOWN_COST_LABEL}</span>
                          ) : (
                            formatMinorCurrency(row.amount_minor, row.currency)
                          )}
                        </td>
                        <td className="td">
                          <StatusBadge status={row.status} tone={versionStatusTone(row.status)} />
                        </td>
                        <td className="td">
                          <button
                            type="button"
                            onClick={() => selectOpexRow(row)}
                            data-testid={`opex-select-${row.scope_key}-v${row.version}`}
                            className={cn('btn btn-sm', isSel ? 'btn-dark' : 'btn-ghost')}
                          >
                            {isSel ? 'Selected' : 'Manage'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* OpEx Selected Governance Panel */}
          <div className="rounded-[12px] border border-line bg-pearl p-4" data-testid="opex-detail-panel">
            {!selectedOpex ? (
              <EmptyState title="Select an operating expense row" body="Choose a row to edit, submit, approve, activate, or cancel." />
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="mono text-xs font-bold text-ink">
                      {selectedOpex.scope_key} · v{selectedOpex.version}
                    </div>
                    <div className="text-xs text-muted">
                      Proposer: {selectedOpex.proposed_by ? actorNames[selectedOpex.proposed_by] || 'Staff' : '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={selectedOpex.status} tone={versionStatusTone(selectedOpex.status)} />
                    <Link
                      href={`/admin/pricing/versions?table=operating_expenses&id=${encodeURIComponent(selectedOpex.id)}`}
                      className="text-xs font-bold text-coral-text underline"
                    >
                      Open in Versions →
                    </Link>
                  </div>
                </div>

                {/* Copy to new draft */}
                {canEditOpex && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-y border-line py-2.5 text-xs">
                    <span>Clone parameters into a new editable OpEx draft.</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('id', selectedOpex.id);
                        fd.set('note', `Copied from v${selectedOpex.version}`);
                        runAction(
                          () => copyOpexVersionAction(fd),
                          (res) => {
                            const newId = (res.data as { id?: string } | undefined)?.id;
                            if (newId) setSelectedOpexId(newId);
                          },
                        );
                      }}
                      data-testid="opex-copy-btn"
                      className="btn btn-ghost btn-sm"
                    >
                      Copy to new draft
                    </button>
                  </div>
                )}

                {/* Edit draft */}
                {selectedOpex.status === 'draft' && canEditOpex && (selectedIsSelf || isAdmin) && (
                  <form
                    key={selectedOpex.id}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData();
                      fd.set('id', selectedOpex.id);
                      fd.set('scope_key', editOpex.scope_key);
                      fd.set('category', editOpex.category);
                      fd.set('period', editOpex.period);
                      fd.set('period_month', editOpex.period_month);
                      fd.set('amount_minor', editOpex.amount_minor);
                      fd.set('currency', editOpex.currency);
                      fd.set('department_scope', editOpex.department_scope);
                      fd.set('cost_centre', editOpex.cost_centre);
                      fd.set('effective_from_local', editOpex.effective_from_local);
                      fd.set('effective_to_local', editOpex.effective_to_local);
                      fd.set('effective_timezone', editOpex.effective_timezone);
                      fd.set('note', editOpex.note);
                      runAction(() => updateOpexDraftAction(fd));
                    }}
                    className="grid gap-3 sm:grid-cols-2"
                    data-testid="opex-edit-form"
                  >
                    <div>
                      <label htmlFor="opex-e-cat" className="label">Category</label>
                      <input
                        id="opex-e-cat"
                        value={editOpex.category}
                        onChange={(e) => setEditOpex((p) => ({ ...p, category: e.target.value }))}
                        required
                        className="input w-full"
                        data-testid="opex-edit-category"
                      />
                    </div>
                    <div>
                      <label htmlFor="opex-e-period" className="label">Period</label>
                      <select
                        id="opex-e-period"
                        value={editOpex.period}
                        onChange={(e) => setEditOpex((p) => ({ ...p, period: e.target.value }))}
                        className="input w-full"
                      >
                        {OPEX_PERIODS.map((per) => (
                          <option key={per} value={per}>{per}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="opex-e-amt" className="label">Amount (minor · empty = unknown)</label>
                      <input
                        id="opex-e-amt"
                        value={editOpex.amount_minor}
                        onChange={(e) => setEditOpex((p) => ({ ...p, amount_minor: e.target.value }))}
                        placeholder="Empty = Unknown"
                        className="input mono w-full"
                        data-testid="opex-edit-amount"
                      />
                    </div>
                    <div>
                      <label htmlFor="opex-e-cur" className="label">Currency</label>
                      <select
                        id="opex-e-cur"
                        value={editOpex.currency}
                        onChange={(e) => setEditOpex((p) => ({ ...p, currency: e.target.value }))}
                        className="input w-full"
                      >
                        {REPORT_CURRENCIES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="opex-e-dept" className="label">Department scope</label>
                      <select
                        id="opex-e-dept"
                        value={editOpex.department_scope}
                        onChange={(e) => setEditOpex((p) => ({ ...p, department_scope: e.target.value }))}
                        className="input w-full"
                      >
                        <option value="">Unspecified (all)</option>
                        {OPEX_DEPARTMENT_SCOPES.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="opex-e-cc" className="label">Cost centre</label>
                      <select
                        id="opex-e-cc"
                        value={editOpex.cost_centre}
                        onChange={(e) => setEditOpex((p) => ({ ...p, cost_centre: e.target.value }))}
                        className="input w-full"
                      >
                        <option value="">Unspecified</option>
                        {OPEX_COST_CENTRES.map((cc) => (
                          <option key={cc} value={cc}>{cc}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="opex-e-from" className="label">Effective from</label>
                      <input
                        id="opex-e-from"
                        type="datetime-local"
                        value={editOpex.effective_from_local}
                        onChange={(e) => setEditOpex((p) => ({ ...p, effective_from_local: e.target.value }))}
                        className="input w-full"
                      />
                    </div>
                    <div>
                      <label htmlFor="opex-e-to" className="label">Effective to</label>
                      <input
                        id="opex-e-to"
                        type="datetime-local"
                        value={editOpex.effective_to_local}
                        onChange={(e) => setEditOpex((p) => ({ ...p, effective_to_local: e.target.value }))}
                        className="input w-full"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="opex-e-note" className="label">Note</label>
                      <input
                        id="opex-e-note"
                        value={editOpex.note}
                        onChange={(e) => setEditOpex((p) => ({ ...p, note: e.target.value }))}
                        className="input w-full"
                      />
                    </div>
                    <div className="sm:col-span-2 flex flex-wrap gap-2">
                      <button type="submit" disabled={busy} data-testid="opex-save-draft-btn" className="btn btn-dark btn-sm">
                        Save draft
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('id', selectedOpex.id);
                          fd.set('note', editOpex.note);
                          runAction(() => submitOpexVersionAction(fd));
                        }}
                        data-testid="opex-submit-btn"
                        className="btn btn-primary btn-sm"
                      >
                        Submit for approval
                      </button>
                      {selectedIsSelf && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const fd = new FormData();
                            fd.set('id', selectedOpex.id);
                            runAction(() => withdrawOpexVersionAction(fd));
                          }}
                          data-testid="opex-withdraw-btn"
                          className="btn btn-ghost btn-sm"
                        >
                          Withdraw
                        </button>
                      )}
                    </div>
                  </form>
                )}

                {/* Submitted Approval / Rejection */}
                {selectedOpex.status === 'submitted' && (
                  <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-white p-3" data-testid="opex-approval-panel">
                    {selectedIsSelf && (
                      <Notice tone="amber">
                        <div data-testid="opex-maker-checker-warn">
                          Two-person rule: you proposed this OpEx draft. Another Finance/Admin approver must approve (or Admin may use Owner Override with reason &gt;= 10 chars).
                        </div>
                      </Notice>
                    )}
                    {canApproveOpex && (
                      <>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <label htmlFor="opex-app-mode" className="label">Approval action</label>
                            <select
                              id="opex-app-mode"
                              value={approveMode}
                              onChange={(e) => setApproveMode(e.target.value as 'activate_now' | 'approve_only' | 'schedule')}
                              className="input w-full"
                              data-testid="opex-approve-mode"
                            >
                              <option value="activate_now">Approve &amp; Activate now</option>
                              <option value="approve_only">Approve only</option>
                              <option value="schedule">Approve &amp; Schedule</option>
                            </select>
                          </div>
                          {approveMode === 'schedule' && (
                            <>
                              <div>
                                <label htmlFor="opex-app-dt" className="label">Schedule datetime</label>
                                <input
                                  id="opex-app-dt"
                                  type="datetime-local"
                                  value={schedLocal}
                                  onChange={(e) => setSchedLocal(e.target.value)}
                                  className="input w-full"
                                  data-testid="opex-approve-datetime"
                                />
                              </div>
                              <div>
                                <label htmlFor="opex-app-tz" className="label">Timezone</label>
                                <select
                                  id="opex-app-tz"
                                  value={schedTz}
                                  onChange={(e) => setSchedTz(e.target.value)}
                                  className="input w-full"
                                  data-testid="opex-approve-timezone"
                                >
                                  {PRICING_TIMEZONES.map((tz) => (
                                    <option key={tz} value={tz}>{tz}</option>
                                  ))}
                                </select>
                              </div>
                            </>
                          )}
                        </div>
                        {isAdmin && selectedIsSelf && (
                          <div className="flex flex-col gap-2 rounded border border-line bg-pearl p-2.5">
                            <label className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
                              <input
                                type="checkbox"
                                checked={ownerOverride}
                                onChange={(e) => setOwnerOverride(e.target.checked)}
                                data-testid="opex-owner-override-check"
                              />
                              Admin Owner Override
                            </label>
                            {ownerOverride && (
                              <input
                                value={overrideReason}
                                onChange={(e) => setOverrideReason(e.target.value)}
                                minLength={10}
                                placeholder="Override reason (min 10 chars)"
                                className="input w-full"
                                data-testid="opex-owner-override-reason"
                              />
                            )}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy || (selectedIsSelf && (!isAdmin || !ownerOverride || overrideReason.trim().length < 10))}
                            onClick={() => {
                              const fd = new FormData();
                              fd.set('id', selectedOpex.id);
                              fd.set('approval_mode', approveMode);
                              fd.set('effective_local', schedLocal);
                              fd.set('effective_timezone', schedTz);
                              fd.set('owner_override', ownerOverride ? 'true' : 'false');
                              fd.set('override_reason', overrideReason);
                              runAction(() => approveOpexVersionAction(fd));
                            }}
                            data-testid="opex-approve-btn"
                            className="btn btn-primary btn-sm"
                          >
                            Approve OpEx
                          </button>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Reject reason (>= 3 chars)"
                              className="input"
                              data-testid="opex-reject-reason"
                            />
                            <button
                              type="button"
                              disabled={busy || rejectReason.trim().length < 3}
                              onClick={() => {
                                const fd = new FormData();
                                fd.set('id', selectedOpex.id);
                                fd.set('reason', rejectReason);
                                runAction(() => rejectOpexVersionAction(fd), () => setRejectReason(''));
                              }}
                              data-testid="opex-reject-btn"
                              className="btn btn-ghost btn-sm"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                    {selectedIsSelf && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('id', selectedOpex.id);
                          runAction(() => withdrawOpexVersionAction(fd));
                        }}
                        className="btn btn-ghost btn-sm self-start"
                      >
                        Withdraw submission
                      </button>
                    )}
                  </div>
                )}

                {/* Approved / Scheduled Cancel or Activate */}
                {(selectedOpex.status === 'approved' || selectedOpex.status === 'scheduled') && canApproveOpex && (
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedOpex.status === 'approved' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('id', selectedOpex.id);
                          runAction(() => activateOpexVersionAction(fd));
                        }}
                        data-testid="opex-activate-btn"
                        className="btn btn-primary btn-sm"
                      >
                        Activate now
                      </button>
                    )}
                    <input
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Cancel reason (>= 3 chars)"
                      className="input"
                      data-testid="opex-cancel-reason"
                    />
                    <button
                      type="button"
                      disabled={busy || cancelReason.trim().length < 3}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('id', selectedOpex.id);
                        fd.set('reason', cancelReason);
                        runAction(() => cancelOpexVersionAction(fd), () => setCancelReason(''));
                      }}
                      data-testid="opex-cancel-btn"
                      className="btn btn-ghost btn-sm"
                    >
                      Cancel version
                    </button>
                  </div>
                )}

                {selectedOpex.effective_from && (
                  <div className="text-xs text-muted">
                    Effective: {fmtDate(selectedOpex.effective_from, true)} ({selectedOpex.effective_timezone})
                    {selectedOpex.effective_to ? ` → ${fmtDate(selectedOpex.effective_to, true)}` : ''}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

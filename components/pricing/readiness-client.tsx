'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import {
  DEPARTMENT_META,
  LIVE_STATE_META,
  READINESS_COUNT_CARDS,
  filterAndPaginateReadiness,
  getRegistryEditLink,
  type ReadinessCountMeta,
} from '@/lib/pricing/metadata';
import { PRICING_DEPARTMENTS, type PricingDepartment, type PricingReadinessCounts, type PricingReadinessFilter, type PricingRegistryRow } from '@/lib/pricing/types';

export interface ReadinessClientProps {
  overall: PricingReadinessCounts;
  byDepartment: Record<string, PricingReadinessCounts>;
  rows: PricingRegistryRow[];
  initialDept: PricingDepartment | 'ALL';
  initialFilter: PricingReadinessFilter;
  initialQuery: string;
  initialPage: number;
}

const MATRIX_COLS: { key: Exclude<keyof PricingReadinessCounts, 'department' | 'total_items'>; filter: PricingReadinessFilter; label: string }[] = [
  { key: 'configured', filter: 'configured', label: 'Configured' },
  { key: 'unconfigured', filter: 'unconfigured', label: 'UNSET' },
  { key: 'explicitly_free', filter: 'explicitly_free', label: 'FREE (0)' },
  { key: 'quote_required', filter: 'quote_required', label: 'Quote req.' },
  { key: 'disabled', filter: 'disabled', label: 'Disabled' },
  { key: 'pending_approval', filter: 'pending_approval', label: 'Pending' },
  { key: 'active_versions', filter: 'active_versions', label: 'Active vers.' },
  { key: 'missing_db_fields', filter: 'missing_db_fields', label: 'Missing DB' },
  { key: 'commercial_launch_blockers', filter: 'commercial_launch_blockers', label: 'Blockers' },
];

function toneCardBorder(card: ReadinessCountMeta, selected: boolean) {
  if (selected) return 'border-coral ring-2 ring-coral/25 bg-tint-2';
  if (card.highlightBlocker) return 'kpi-warn border-bad/40';
  return 'border-line';
}

export function ReadinessClient({
  overall,
  byDepartment,
  rows,
  initialDept,
  initialFilter,
  initialQuery,
  initialPage,
}: ReadinessClientProps) {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState(initialQuery);
  const [page, setPage] = useState(initialPage);

  const activeCounts = initialDept === 'ALL' ? overall : (byDepartment[initialDept] ?? overall);

  const buildUrl = (next: { dept?: PricingDepartment | 'ALL'; filter?: PricingReadinessFilter; q?: string; page?: number }) => {
    const params = new URLSearchParams();
    const d = next.dept ?? initialDept;
    const f = next.filter ?? initialFilter;
    const q = next.q !== undefined ? next.q : searchInput;
    const p = next.page ?? 1;
    if (d !== 'ALL') params.set('dept', d);
    if (f !== 'all') params.set('filter', f);
    if (q.trim()) params.set('q', q.trim());
    if (p > 1) params.set('page', String(p));
    const qs = params.toString();
    return qs ? `/admin/pricing/readiness?${qs}` : '/admin/pricing/readiness';
  };

  const navigateFilter = (dept: PricingDepartment | 'ALL', filter: PricingReadinessFilter) => {
    setPage(1);
    router.push(buildUrl({ dept, filter, page: 1 }));
  };

  const paginated = filterAndPaginateReadiness(rows, {
    q: searchInput,
    page,
    pageSize: 25,
  });

  const activeFilterMeta = READINESS_COUNT_CARDS.find((c) => c.filter === initialFilter);

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-readiness-page">
      <Notice tone="blue">
        <strong>Metadata only — zero commercial rate values shown.</strong>{' '}
        Counts are computed live from registry sources and version tables.{' '}
        <span className="font-semibold">UNSET (NULL)</span> always routes to{' '}
        <span className="font-semibold">QUOTE_REQUIRED</span> and never coerces to 0;{' '}
        <span className="font-semibold">FREE (0)</span> is an explicit stored 0;{' '}
        <span className="font-semibold">DISABLED</span> blocks checkout.
      </Notice>

      {/* Status distinction legend */}
      <Card title="Rate status model" className="p-0">
        <div data-testid="readiness-status-legend" className="px-6 pb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {(['unconfigured', 'explicitly_free', 'quote_required', 'disabled', 'configured'] as const).map((st) => {
            const info = LIVE_STATE_META[st];
            return (
              <div key={st} className="rounded-[12px] border border-line bg-pearl p-3.5">
                <StatusBadge status={st} label={info.badge} tone={info.tone} />
                <p className="mt-2 text-xs text-muted leading-relaxed">{info.detail}</p>
              </div>
            );
          })}
        </div>
      </Card>

      {/* 14 clickable counts + Total items */}
      <section aria-labelledby="readiness-counts-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div>
            <h2 id="readiness-counts-heading" className="text-xl font-bold text-ink">
              Live readiness counts — {initialDept === 'ALL' ? 'All departments' : `${DEPARTMENT_META[initialDept].name} (${initialDept})`}
            </h2>
            <p className="text-sm text-muted">Click any count to drill down into the matching registry items below.</p>
          </div>
          <Link
            href={buildUrl({ dept: initialDept, filter: 'all', page: 1 })}
            data-testid="readiness-count-all"
            onClick={(e) => {
              e.preventDefault();
              navigateFilter(initialDept, 'all');
            }}
            className={cn('chip', initialFilter === 'all' && 'is-on')}
          >
            All items ({activeCounts.total_items})
          </Link>
        </div>

        <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7" data-testid="readiness-counts-grid">
          {READINESS_COUNT_CARDS.map((card) => {
            const value = activeCounts[card.key];
            const isSelected = initialFilter === card.filter;
            const href = buildUrl({ dept: initialDept, filter: card.filter, page: 1 });
            return (
              <Link
                key={card.key}
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  navigateFilter(initialDept, card.filter);
                }}
                data-testid={`readiness-count-${card.key}`}
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'kpi card-lift flex flex-col justify-between p-4 no-underline transition-colors',
                  toneCardBorder(card, isSelected),
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="kpi-label text-xs leading-snug">{card.label}</span>
                  {card.highlightBlocker && (
                    <span className="inline-block rounded bg-bad-bg px-1.5 py-0.5 text-[10px] font-bold uppercase text-bad">
                      Blocker
                    </span>
                  )}
                </div>
                <div className="mt-2 text-2xl font-extrabold tabular-nums text-ink">{value}</div>
                <div className="mt-1.5 text-[11px] font-semibold text-coral-text">
                  {isSelected ? 'Showing list ↓' : 'Filter list →'}
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Per-department breakdown matrix */}
      <Card
        title="Department matrix"
        action={
          initialDept !== 'ALL' ? (
            <button
              type="button"
              onClick={() => navigateFilter('ALL', initialFilter)}
              className="btn btn-ghost btn-sm"
            >
              Show all departments
            </button>
          ) : null
        }
      >
        <p className="px-6 -mt-1 pb-3 text-sm text-muted">
          Click a department or any count cell to filter the registry drill-down.
        </p>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Readiness counts by department">
          <table className="w-full border-collapse" data-testid="readiness-dept-matrix">
            <thead>
              <tr>
                <th scope="col" className="th">Department</th>
                <th scope="col" className="th">Total</th>
                {MATRIX_COLS.map((c) => (
                  <th key={c.key} scope="col" className="th">{c.label}</th>
                ))}
                <th scope="col" className="th">Launch</th>
              </tr>
            </thead>
            <tbody>
              {PRICING_DEPARTMENTS.map((dept) => {
                const counts = byDepartment[dept];
                if (!counts) return null;
                const meta = DEPARTMENT_META[dept];
                const isDeptActive = initialDept === dept;
                return (
                  <tr key={dept} className={isDeptActive ? 'bg-tint-2' : undefined}>
                    <td className="td">
                      <Link
                        href={buildUrl({ dept, filter: 'all', page: 1 })}
                        onClick={(e) => {
                          e.preventDefault();
                          navigateFilter(dept, 'all');
                        }}
                        className="inline-flex min-h-8 items-center font-semibold text-ink hover:text-coral-text no-underline"
                      >
                        <span className="mono text-xs mr-1.5 rounded bg-fill px-1.5 py-0.5">{dept}</span>
                        {meta.name}
                      </Link>
                    </td>
                    <td className="td mono font-semibold tabular-nums">
                      <Link
                        href={buildUrl({ dept, filter: 'all', page: 1 })}
                        onClick={(e) => {
                          e.preventDefault();
                          navigateFilter(dept, 'all');
                        }}
                        className="inline-flex min-h-8 min-w-8 items-center justify-center rounded px-1.5 text-coral-text underline"
                      >
                        {counts.total_items}
                      </Link>
                    </td>
                    {MATRIX_COLS.map((c) => {
                      const val = counts[c.key];
                      const isBlocker = c.key === 'commercial_launch_blockers' && val > 0;
                      return (
                        <td key={c.key} className="td mono tabular-nums">
                          <Link
                            href={buildUrl({ dept, filter: c.filter, page: 1 })}
                            onClick={(e) => {
                              e.preventDefault();
                              navigateFilter(dept, c.filter);
                            }}
                            data-testid={`matrix-${dept}-${c.key}`}
                            className={cn(
                              'inline-flex min-h-8 min-w-8 items-center justify-center rounded px-1.5 font-semibold no-underline hover:underline',
                              isBlocker ? 'bg-bad-bg text-bad' : 'text-coral-text',
                            )}
                          >
                            {val}
                          </Link>
                        </td>
                      );
                    })}
                    <td className="td">
                      <Link
                        href={`/admin/pricing/launch?dept=${dept}`}
                        className="inline-flex min-h-8 items-center px-1 text-xs font-semibold text-coral-text underline whitespace-nowrap"
                      >
                        Wizard →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Filtered drill-down list */}
      <Card
        title={
          <span>
            Registry items{' '}
            <span className="text-base font-normal text-muted">
              ({paginated.total} matching
              {initialDept !== 'ALL' ? ` · ${initialDept}` : ''}
              {activeFilterMeta ? ` · ${activeFilterMeta.shortLabel}` : ''})
            </span>
          </span>
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {(initialDept !== 'ALL' || initialFilter !== 'all' || searchInput) && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setPage(1);
                  router.push('/admin/pricing/readiness');
                }}
                className="btn btn-ghost btn-sm"
              >
                Reset filters
              </button>
            )}
          </div>
        }
      >
        <div className="px-6 pb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[200px_240px_1fr]">
          <div>
            <label htmlFor="readiness-dept-select" className="label">Department</label>
            <select
              id="readiness-dept-select"
              value={initialDept}
              onChange={(e) => navigateFilter(e.target.value as PricingDepartment | 'ALL', initialFilter)}
              className="input"
              data-testid="readiness-dept-filter"
            >
              <option value="ALL">All departments</option>
              {PRICING_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {d} — {DEPARTMENT_META[d].name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="readiness-filter-select" className="label">Metric / Gap filter</label>
            <select
              id="readiness-filter-select"
              value={initialFilter}
              onChange={(e) => navigateFilter(initialDept, e.target.value as PricingReadinessFilter)}
              className="input"
              data-testid="readiness-metric-filter"
            >
              <option value="all">All items</option>
              {READINESS_COUNT_CARDS.map((c) => (
                <option key={c.filter} value={c.filter}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="readiness-search-input" className="label">Search items</label>
            <input
              id="readiness-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search by sub-ID, table, calc code, or required fix"
              className="input"
              data-testid="readiness-search"
            />
          </div>
        </div>

        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Filtered readiness registry list">
          <table className="w-full border-collapse" data-testid="readiness-list-table">
            <thead>
              <tr>
                <th scope="col" className="th">Item</th>
                <th scope="col" className="th">Dept</th>
                <th scope="col" className="th">Live state</th>
                <th scope="col" className="th">Gaps &amp; blockers</th>
                <th scope="col" className="th">Sources &amp; calc</th>
                <th scope="col" className="th">Required fix</th>
                <th scope="col" className="th">Edit screen</th>
              </tr>
            </thead>
            <tbody>
              {paginated.items.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      title="No readiness items match this filter"
                      body="Try clearing the search query or switching department/metric filters."
                    />
                  </td>
                </tr>
              ) : (
                paginated.items.map((r) => {
                  const st = LIVE_STATE_META[r.live_state] ?? LIVE_STATE_META.unconfigured;
                  const edit = getRegistryEditLink(r);
                  const gapTags: string[] = [];
                  if (r.missing_db_field) gapTags.push('Missing DB');
                  if (r.missing_calculator) gapTags.push('Missing calc');
                  if (r.missing_billing_integration) gapTags.push('Missing billing');
                  if (r.missing_wallet_integration) gapTags.push('Missing wallet');
                  if (r.hardcoded_pricing) gapTags.push('Hardcoded');
                  if (r.ignored_setting) gapTags.push('Ignored setting');

                  return (
                    <tr
                      key={r.registry_id}
                      data-testid={`readiness-row-${r.sub_id}`}
                      className={r.launch_blocker ? 'bg-warn-bg/30' : undefined}
                    >
                      <td className="td">
                        <div className="font-semibold text-ink">{r.sub_id}</div>
                        <div className="mono text-xs text-muted">
                          #{r.coverage_id} · {r.source_sheet} · baseline: {r.current_status}
                        </div>
                      </td>
                      <td className="td">
                        <span className="mono text-xs font-semibold rounded bg-fill px-2 py-0.5 text-ink">
                          {r.department}
                        </span>
                      </td>
                      <td className="td">
                        <StatusBadge status={r.live_state} label={st.badge} tone={st.tone} />
                        {r.has_pending_approval && (
                          <div className="mt-1 text-[11px] font-semibold text-coral-text">Pending approval</div>
                        )}
                      </td>
                      <td className="td">
                        <div className="flex flex-wrap gap-1">
                          {r.launch_blocker && (
                            <span className="inline-flex items-center rounded-full bg-bad-bg px-2 py-0.5 text-[11px] font-bold text-bad">
                              Launch blocker
                            </span>
                          )}
                          {gapTags.map((g) => (
                            <span key={g} className="inline-flex items-center rounded bg-pearl border border-line px-1.5 py-0.5 text-[11px] text-ink">
                              {g}
                            </span>
                          ))}
                          {!r.launch_blocker && gapTags.length === 0 && (
                            <span className="text-xs text-muted">No gaps</span>
                          )}
                        </div>
                      </td>
                      <td className="td text-xs">
                        {r.calc_code && <div className="mono font-semibold text-ink">Calc {r.calc_code}</div>}
                        <div className="text-muted">
                          {r.source_tables?.length ? r.source_tables.join(', ') : 'No mapped table'}
                        </div>
                      </td>
                      <td className="td text-xs text-black max-w-[340px]">
                        {r.required_fix ?? '—'}
                      </td>
                      <td className="td">
                        {edit ? (
                          <Link
                            href={edit.href}
                            className="inline-flex min-h-8 items-center px-1 text-xs font-semibold text-coral-text underline whitespace-nowrap"
                          >
                            {edit.label} →
                          </Link>
                        ) : (
                          <span className="text-xs text-muted">No edit screen yet</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3 border-t border-line" data-testid="readiness-pagination">
          <div className="text-sm text-muted">
            Page {paginated.page} of {paginated.totalPages} ({paginated.total} items)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={paginated.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn btn-ghost btn-sm"
              data-testid="readiness-prev-page"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={paginated.page >= paginated.totalPages}
              onClick={() => setPage((p) => Math.min(paginated.totalPages, p + 1))}
              className="btn btn-ghost btn-sm"
              data-testid="readiness-next-page"
            >
              Next
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}

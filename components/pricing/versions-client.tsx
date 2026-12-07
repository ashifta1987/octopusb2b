'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { PRICING_RATE_STATUSES, PRICING_VERSION_STATUSES } from '@/lib/pricing/types';
import {
  COMMERCIAL_RULE_FIELDS,
  analyzeVersionMissingRates,
  filterVersionRows,
  versionStatusTone,
  type GovernedTableMeta,
} from '@/lib/pricing/versions';
import { createPricingDraftAction, type PricingActionResult } from '@/app/admin/pricing/actions';
import { VersionDetailPanel, type VersionRowWithTable } from './version-detail-panel';

export type { VersionRowWithTable };

export interface VersionsClientProps {
  governedTables: GovernedTableMeta[];
  versions: VersionRowWithTable[];
  actorNames: Record<string, string>;
  initialTable: string;
  initialVersionId: string | null;
  meId: string;
  isAdmin: boolean;
  canPropose: boolean;
  canApprove: boolean;
  canPublish: boolean;
  canExport: boolean;
}

export function VersionsClient({
  governedTables,
  versions,
  actorNames,
  initialTable,
  initialVersionId,
  meId,
  isAdmin,
  canPropose,
  canApprove,
  canPublish,
  canExport,
}: VersionsClientProps) {
  const router = useRouter();
  const [tableFilter, setTableFilter] = useState<string>(initialTable || 'all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [missingOnly, setMissingOnly] = useState<boolean>(false);

  const [showCreate, setShowCreate] = useState<boolean>(false);
  const defaultCreateTable =
    initialTable && initialTable !== 'all'
      ? initialTable
      : (governedTables.find((t) => t.table_name === 'commercial_rule_versions')?.table_name ??
        governedTables[0]?.table_name ??
        'commercial_rule_versions');
  const [createTable, setCreateTable] = useState<string>(defaultCreateTable);
  const [createScope, setCreateScope] = useState<string>('default');
  const [createNote, setCreateNote] = useState<string>('');
  const [createPublished, setCreatePublished] = useState<boolean>(false);
  const [createExtraJson, setCreateExtraJson] = useState<string>('');
  const [createFields, setCreateFields] = useState<Record<string, string>>({ rate_status: 'UNSET', currency: 'USD' });

  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (initialVersionId) {
      const hit = versions.find((v) => v.id === initialVersionId);
      if (hit) return `${hit.table_name}:${hit.id}`;
    }
    return versions[0] ? `${versions[0].table_name}:${versions[0].id}` : null;
  });

  const [feedback, setFeedback] = useState<PricingActionResult<unknown> | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [, startRefresh] = useTransition();

  const scopes = useMemo(() => {
    const s = new Set<string>();
    for (const v of versions) s.add(String(v.scope_key ?? 'default'));
    return [...s].sort();
  }, [versions]);

  const filteredVersions = useMemo(
    () =>
      filterVersionRows(versions, {
        table: tableFilter,
        status: statusFilter,
        scope: scopeFilter,
        q: searchQuery,
        missingOnly,
      }),
    [versions, tableFilter, statusFilter, scopeFilter, searchQuery, missingOnly],
  );

  const selectedVersion = useMemo(() => {
    if (!selectedKey) return filteredVersions[0] ?? null;
    return versions.find((v) => `${v.table_name}:${v.id}` === selectedKey) ?? filteredVersions[0] ?? null;
  }, [selectedKey, versions, filteredVersions]);

  const sameTableVersions = useMemo(() => {
    if (!selectedVersion) return [];
    return versions.filter((v) => v.table_name === selectedVersion.table_name);
  }, [versions, selectedVersion]);

  const runAction = async (
    fn: () => Promise<PricingActionResult<unknown>>,
    onSuccess?: (res: PricingActionResult<unknown>) => void,
  ) => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const res = await fn();
      setFeedback(res);
      if (res.ok) {
        onSuccess?.(res);
        startRefresh(() => router.refresh());
      }
    } finally {
      setActionBusy(false);
    }
  };

  const exportTable = tableFilter === 'all' ? (selectedVersion?.table_name ?? governedTables[0]?.table_name ?? 'commercial_rule_versions') : tableFilter;
  const exportHref = `/admin/pricing/versions/export?table=${encodeURIComponent(exportTable)}${scopeFilter !== 'all' ? `&scope=${encodeURIComponent(scopeFilter)}` : ''}`;

  const detailKey = selectedVersion
    ? `${selectedVersion.table_name}:${selectedVersion.id}`
    : 'none';

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-versions-page">
      <Notice tone="blue">
        <strong>Immutable version governance:</strong> Submitted, approved, scheduled, active, and superseded versions are locked by database triggers.
        Rollback always creates a new superseding version without editing history or repricing frozen accepted quotes.
      </Notice>

      {feedback && (
        <div data-testid="versions-feedback">
          <Notice tone={feedback.ok ? 'green' : 'red'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{feedback.ok ? feedback.message : feedback.error}</span>
              {feedback.redirect && (
                <a href={feedback.redirect} className="btn btn-dark btn-sm">
                  Verify 2FA code to continue →
                </a>
              )}
            </div>
          </Notice>
        </div>
      )}

      {/* Governed tables summary + Toolbar */}
      <Card title="Governed pricing tables" className="min-w-0 overflow-hidden">
        <div className="px-6 pb-4 flex flex-wrap items-center gap-2">
          {canExport && (
            <a
              href={exportHref}
              download
              data-testid="versions-export-csv"
              className="btn btn-ghost btn-sm max-w-full"
            >
              <span className="truncate">Export CSV ({exportTable})</span>
            </a>
          )}
          {canPropose && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              data-testid="versions-new-draft-toggle"
              className="btn btn-primary btn-sm"
            >
              {showCreate ? 'Close new draft' : '+ New draft version'}
            </button>
          )}
        </div>

        <div className="px-6 pb-4 flex flex-wrap gap-2">
          {governedTables.map((gt) => (
            <button
              key={gt.table_name}
              type="button"
              onClick={() => setTableFilter(gt.table_name)}
              className={cn('chip max-w-full overflow-hidden', tableFilter === gt.table_name && 'is-on')}
            >
              <span className="mono truncate">{gt.table_name}</span>
              <span className="text-xs opacity-80 shrink-0">({gt.impact_domain})</span>
            </button>
          ))}
        </div>

        <div className="px-6 pb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end border-t border-line pt-4">
          <div className="min-w-0">
            <label htmlFor="ver-table-filter" className="label">Table</label>
            <select
              id="ver-table-filter"
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
              className="input w-full"
              data-testid="versions-table-filter"
            >
              <option value="all">All governed tables ({governedTables.length})</option>
              {governedTables.map((t) => (
                <option key={t.table_name} value={t.table_name}>
                  {t.table_name}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="ver-status-filter" className="label">Status</label>
            <select
              id="ver-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="input w-full"
              data-testid="versions-status-filter"
            >
              <option value="all">All statuses</option>
              {PRICING_VERSION_STATUSES.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="ver-scope-filter" className="label">Scope key</label>
            <select
              id="ver-scope-filter"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
              className="input w-full"
              data-testid="versions-scope-filter"
            >
              <option value="all">All scopes</option>
              {scopes.map((sc) => (
                <option key={sc} value={sc}>{sc}</option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="ver-search-input" className="label">Search</label>
            <input
              id="ver-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Scope, note, status, ID"
              className="input w-full"
              data-testid="versions-search"
            />
          </div>
          <label className="inline-flex items-center gap-2 min-h-11 text-sm font-semibold text-ink">
            <input
              type="checkbox"
              checked={missingOnly}
              onChange={(e) => setMissingOnly(e.target.checked)}
              data-testid="versions-missing-only"
            />
            Missing-rate warnings only
          </label>
        </div>
      </Card>

      {/* Create Draft Panel */}
      {showCreate && canPropose && (
        <Card title="Create draft version">
          <form
            data-testid="versions-create-panel"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              fd.set('table', createTable);
              fd.set('scope_key', createScope);
              fd.set('note', createNote);
              fd.set('published', createPublished ? 'true' : 'false');
              fd.set('extra_json', createExtraJson);
              for (const [k, v] of Object.entries(createFields)) {
                fd.set(`field__${k}`, v);
              }
              runAction(
                () => createPricingDraftAction(fd),
                (res) => {
                  const created = (res.data as { id?: string } | undefined)?.id;
                  if (created) setSelectedKey(`${createTable}:${created}`);
                  setShowCreate(false);
                  setCreateNote('');
                  setCreateExtraJson('');
                },
              );
            }}
            className="px-6 pb-6 flex flex-col gap-4"
          >
            <Notice tone="amber">
              All commercial parameter inputs start <strong>empty (UNSET / NULL)</strong>. Enter <code className="mono">0</code> explicitly for FREE,
              or leave blank for UNSET (routes to Quote required).
            </Notice>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="create-ver-table" className="label">Governed table</label>
                <select
                  id="create-ver-table"
                  value={createTable}
                  onChange={(e) => setCreateTable(e.target.value)}
                  className="input"
                  data-testid="create-draft-table"
                >
                  {governedTables.map((t) => (
                    <option key={t.table_name} value={t.table_name}>{t.table_name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="create-ver-scope" className="label">Scope key</label>
                <input
                  id="create-ver-scope"
                  value={createScope}
                  onChange={(e) => setCreateScope(e.target.value)}
                  required
                  className="input mono"
                  data-testid="create-draft-scope"
                />
              </div>
              <div>
                <label htmlFor="create-ver-note" className="label">Draft note</label>
                <input
                  id="create-ver-note"
                  value={createNote}
                  onChange={(e) => setCreateNote(e.target.value)}
                  placeholder="Purpose of draft"
                  className="input"
                  data-testid="create-draft-note"
                />
              </div>
            </div>

            {createTable === 'commercial_rule_versions' ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {COMMERCIAL_RULE_FIELDS.map((f) => {
                  const id = `create-f-${f.key}`;
                  const val = createFields[f.key] ?? '';
                  if (f.kind === 'rate_status' || f.kind === 'enum') {
                    return (
                      <div key={f.key}>
                        <label htmlFor={id} className="label">{f.label}</label>
                        <select
                          id={id}
                          value={val}
                          onChange={(e) => setCreateFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                          className="input"
                          data-testid={`create-field-${f.key}`}
                        >
                          {(f.options ?? []).map((opt) => (
                            <option key={opt || '_empty'} value={opt}>{opt || 'UNSET (null)'}</option>
                          ))}
                        </select>
                      </div>
                    );
                  }
                  if (f.kind === 'bool') {
                    return (
                      <label key={f.key} className="inline-flex items-center gap-2 min-h-11 pt-6 text-sm font-semibold text-ink">
                        <input
                          type="checkbox"
                          checked={val === 'true'}
                          onChange={(e) => setCreateFields((prev) => ({ ...prev, [f.key]: e.target.checked ? 'true' : 'false' }))}
                        />
                        {f.label}
                      </label>
                    );
                  }
                  return (
                    <div key={f.key}>
                      <label htmlFor={id} className="label">{f.label}</label>
                      <input
                        id={id}
                        value={val}
                        onChange={(e) => setCreateFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={f.kind === 'currency' ? 'USD' : f.kind === 'text' ? 'Optional note' : 'Empty = UNSET, 0 = FREE'}
                        className="input mono"
                        data-testid={`create-field-${f.key}`}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="create-gen-status" className="label">Rate status</label>
                  <select
                    id="create-gen-status"
                    value={createFields.rate_status ?? 'UNSET'}
                    onChange={(e) => setCreateFields((prev) => ({ ...prev, rate_status: e.target.value }))}
                    className="input"
                  >
                    {PRICING_RATE_STATUSES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="create-gen-cur" className="label">Currency (ISO-3)</label>
                  <input
                    id="create-gen-cur"
                    value={createFields.currency ?? 'USD'}
                    onChange={(e) => setCreateFields((prev) => ({ ...prev, currency: e.target.value }))}
                    className="input mono"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="create-extra-json" className="label">Additional table columns (optional JSON object)</label>
              <textarea
                id="create-extra-json"
                value={createExtraJson}
                onChange={(e) => setCreateExtraJson(e.target.value)}
                rows={2}
                placeholder='{"field_name": null}'
                className="input font-mono text-xs"
              />
            </div>

            {canPublish && (
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={createPublished}
                  onChange={(e) => setCreatePublished(e.target.checked)}
                />
                Mark published flag (disabled automatically for INTERNAL_COST)
              </label>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={actionBusy} data-testid="create-draft-submit" className="btn btn-primary">
                {actionBusy ? 'Creating…' : 'Create draft'}
              </button>
              <button type="button" onClick={() => setShowCreate(false)} className="btn btn-ghost">
                Cancel
              </button>
            </div>
          </form>
        </Card>
      )}

      {/* Versions List + Detail Split */}
      <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] items-start">
        <Card title={`Versions (${filteredVersions.length})`} className="min-w-0 overflow-hidden">
          <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Governed pricing versions list">
            <table className="w-full border-collapse" data-testid="versions-list-table">
              <thead>
                <tr>
                  <th scope="col" className="th">Table / Scope</th>
                  <th scope="col" className="th">Ver</th>
                  <th scope="col" className="th">Status</th>
                  <th scope="col" className="th">Rate state / Warnings</th>
                  <th scope="col" className="th">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredVersions.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState
                        title="No versions match these filters"
                        body="Create a draft version or adjust table, status, scope, or search filters."
                      />
                    </td>
                  </tr>
                ) : (
                  filteredVersions.map((v) => {
                    const key = `${v.table_name}:${v.id}`;
                    const isSel = selectedVersion && selectedVersion.table_name === v.table_name && selectedVersion.id === v.id;
                    const analysis = analyzeVersionMissingRates(v);
                    return (
                      <tr
                        key={key}
                        data-testid={`version-row-${v.scope_key ?? 'default'}-v${v.version}`}
                        className={isSel ? 'bg-tint-2' : undefined}
                      >
                        <td className="td">
                          <div className="mono text-xs font-bold text-ink">{v.table_name}</div>
                          <div className="text-xs text-muted">
                            scope: <span className="mono">{v.scope_key ?? 'default'}</span>
                            {v.published ? ' · Published' : ' · Unpublished'}
                          </div>
                          {v.note && <div className="text-xs text-black truncate max-w-[220px]">{v.note}</div>}
                        </td>
                        <td className="td mono font-bold">v{v.version}</td>
                        <td className="td">
                          <StatusBadge status={String(v.status)} tone={versionStatusTone(String(v.status))} />
                        </td>
                        <td className="td">
                          <div className="flex flex-wrap gap-1">
                            <span className="mono text-xs font-semibold rounded bg-fill px-1.5 py-0.5 text-ink">
                              {String(v.rate_status ?? 'UNSET')}
                            </span>
                            {analysis.hasMissingRate && (
                              <span
                                data-testid={`missing-rate-badge-${v.id}`}
                                className="inline-flex items-center rounded-full bg-warn-bg px-2 py-0.5 text-[11px] font-bold text-warn"
                              >
                                Missing rate
                              </span>
                            )}
                            {analysis.freeFields.length > 0 && (
                              <span className="inline-flex items-center rounded-full bg-ok-bg px-2 py-0.5 text-[11px] font-bold text-ok">
                                {analysis.freeFields.length} FREE (0)
                              </span>
                            )}
                            {analysis.isInternalCost && (
                              <span className="inline-flex items-center rounded-full bg-fill px-2 py-0.5 text-[11px] font-bold text-ink">
                                Internal only
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="td">
                          <button
                            type="button"
                            onClick={() => setSelectedKey(key)}
                            data-testid={`select-version-${v.scope_key ?? 'default'}-v${v.version}`}
                            className={cn('btn btn-sm', isSel ? 'btn-dark' : 'btn-ghost')}
                          >
                            {isSel ? 'Selected' : 'Inspect'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <VersionDetailPanel
          key={detailKey}
          selectedVersion={selectedVersion}
          sameTableVersions={sameTableVersions}
          actorNames={actorNames}
          meId={meId}
          isAdmin={isAdmin}
          canPropose={canPropose}
          canApprove={canApprove}
          canPublish={canPublish}
          pending={actionBusy}
          onRunAction={runAction}
          onSelectKey={setSelectedKey}
        />
      </div>
    </div>
  );
}

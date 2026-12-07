'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { PRICING_TIMEZONES, versionStatusTone, type VersionRecord } from '@/lib/pricing/versions';
import {
  ALL_STATUS_CHIPS_LEGEND,
  RATE_DEPARTMENT_CODES,
  RATE_DEPARTMENT_INFO,
  UNIT_LABELS,
  analyzeRateVersionMissingRates,
  buildEmptyCsvTemplate,
  deriveRateStatusChips,
  describeVersionUnits,
  parseRateFormPayload,
  storageUnitLabel,
  validatePurchasingCommissionTiers,
  validateServiceRateTiers,
  type BulkDraftImportResult,
  type GovernedRateTableSchema,
  type PurchasingCommissionTierInput,
  type RateDepartmentCode,
  type RateFieldSchema,
  type ServiceRateTierInput,
} from '@/lib/pricing/rate-forms';
import {
  bulkCreateRateDraftsAction,
  copyTypedRateVersionAction,
  createTypedRateDraftAction,
  saveRateTiersAction,
  submitTypedRateVersionAction,
  updateTypedRateDraftAction,
} from '@/app/admin/pricing/rate-actions';
import type { PricingActionResult } from '@/app/admin/pricing/actions';

export interface ServiceRateTierRow {
  id: string;
  rate_version_id: string;
  tier_order: number;
  min_qty: number;
  max_qty: number | null;
  amount_minor: number | null;
  rate_bp: number | null;
  currency: string;
}

export interface PurchasingCommissionTierRow {
  id: string;
  rate_version_id: string;
  tier_order: number;
  min_order_value_minor: number;
  max_order_value_minor: number | null;
  amount_minor: number | null;
  rate_bp: number | null;
  floor_amount_minor: number | null;
  currency: string;
}

export interface DepartmentRatesClientProps {
  department: RateDepartmentCode;
  schemas: GovernedRateTableSchema[];
  versionsByTable: Record<string, VersionRecord[]>;
  serviceTiersByVersion: Record<string, ServiceRateTierRow[]>;
  commissionTiersByVersion: Record<string, PurchasingCommissionTierRow[]>;
  actorNames: Record<string, string>;
  initialTable: string;
  initialVersionId: string | null;
  meId: string;
  isAdmin: boolean;
  canPropose: boolean;
}

function buildEmptyCreateValues(schema: GovernedRateTableSchema): Record<string, string> {
  const out: Record<string, string> = {};
  for (const fld of schema.fields) {
    if (fld.readOnly && fld.key === 'storage_unit_label') continue;
    if (fld.group === 'governance' || fld.key === 'rate_application_mode' || fld.key === 'storage_class' || fld.key === 'insurance_scope' || fld.key === 'fee_direction' || fld.key === 'target_scope' || fld.key === 'base_currency' || fld.key === 'quote_currency' || fld.key === 'precedence_priority') {
      out[fld.key] = fld.defaultValue ?? '';
    } else if (fld.kind === 'bool') {
      out[fld.key] = fld.defaultValue ?? '';
    } else {
      // Commercial value fields always start empty (UNSET / NULL)
      out[fld.key] = '';
    }
  }
  return out;
}

function buildEditValuesFromRow(row: VersionRecord | null, schema: GovernedRateTableSchema): Record<string, string> {
  if (!row) return {};
  const out: Record<string, string> = {};
  for (const fld of schema.fields) {
    if (fld.readOnly && fld.key === 'storage_unit_label') continue;
    const val = row[fld.key];
    if (fld.kind === 'bool') {
      if (val === null || val === undefined) out[fld.key] = '';
      else out[fld.key] = val ? 'true' : 'false';
    } else if (fld.kind === 'text_array') {
      out[fld.key] = Array.isArray(val) ? val.join(', ') : '';
    } else if (fld.kind === 'timestamptz' && typeof val === 'string' && val) {
      out[fld.key] = val;
    } else if (val === null || val === undefined) {
      out[fld.key] = '';
    } else {
      out[fld.key] = String(val);
    }
  }
  return out;
}

function TypedFieldInput({
  fld,
  value,
  onChange,
  disabled,
  idPrefix,
  testIdPrefix,
  extraReadOnly,
}: {
  fld: RateFieldSchema;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  idPrefix: string;
  testIdPrefix: string;
  extraReadOnly?: boolean;
}) {
  const id = `${idPrefix}-${fld.key}`;
  const ro = Boolean(disabled || fld.readOnly || extraReadOnly);

  if (fld.kind === 'storage_unit_label') {
    return null;
  }

  if (fld.kind === 'bool') {
      if (fld.nullable) {
      return (
        <div className="min-w-0">
          <label htmlFor={id} className="label">
            {fld.label}
            <span className="ml-1.5 mono text-[10px] font-normal text-muted">({fld.key})</span>
          </label>
          <select
            id={id}
            value={value}
            disabled={ro}
            onChange={(e) => onChange(e.target.value)}
            className="input w-full max-w-full"
            data-testid={`${testIdPrefix}-${fld.key}`}
          >
            <option value="">UNSET (null)</option>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        </div>
      );
    }
    return (
      <label className="inline-flex items-center gap-2 min-h-11 pt-5 text-xs font-semibold text-ink">
        <input
          id={id}
          type="checkbox"
          checked={value === 'true'}
          disabled={ro}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
          data-testid={`${testIdPrefix}-${fld.key}`}
        />
        <span>
          {fld.label}
          <span className="ml-1 mono text-[10px] text-muted">({fld.key})</span>
        </span>
      </label>
    );
  }

  if (
    fld.kind === 'rate_status' ||
    fld.kind === 'unit' ||
    fld.kind === 'storage_unit' ||
    fld.kind === 'rounding_code' ||
    fld.kind === 'timezone' ||
    (fld.kind === 'enum' && fld.options)
  ) {
    const opts =
      fld.kind === 'timezone'
        ? PRICING_TIMEZONES
        : (fld.options ?? []);
    return (
      <div className="min-w-0">
        <label htmlFor={id} className="label">
          {fld.label}
          {fld.unitHint && (
            <span className="ml-1.5 rounded bg-fill px-1.5 py-0.5 mono text-[10px] font-bold text-ink">
              {fld.unitHint}
            </span>
          )}
        </label>
        <select
          id={id}
          value={value}
          disabled={ro}
          onChange={(e) => onChange(e.target.value)}
          className="input w-full max-w-full"
          data-testid={`${testIdPrefix}-${fld.key}`}
        >
          {opts.map((opt) => (
            <option key={opt || '_empty'} value={opt}>
              {opt === ''
                ? 'UNSET (null)'
                : fld.kind === 'unit'
                  ? `${opt} — ${UNIT_LABELS[opt] ?? opt}`
                  : fld.kind === 'storage_unit'
                    ? `${opt} — ${storageUnitLabel(opt) ?? opt}`
                    : opt}
            </option>
          ))}
        </select>
        {fld.hint && <div className="text-[11px] text-muted mt-0.5">{fld.hint}</div>}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="label">
        {fld.label}
        {fld.unitHint && (
          <span className="ml-1.5 rounded bg-fill px-1.5 py-0.5 mono text-[10px] font-bold text-ink">
            {fld.unitHint}
          </span>
        )}
      </label>
      <input
        id={id}
        value={value}
        disabled={ro}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          fld.kind === 'currency'
            ? 'USD'
            : fld.kind === 'country'
              ? 'ISO-2 (e.g. AE, US)'
              : fld.kind === 'uuid'
                ? 'UUID (optional)'
                : fld.kind === 'timestamptz'
                  ? 'YYYY-MM-DDTHH:mm or ISO-8601'
                  : fld.group === 'rate'
                    ? 'Empty = UNSET (null), 0 = FREE'
                    : 'Optional'
        }
        className={cn('input w-full max-w-full', (fld.kind === 'minor' || fld.kind === 'bp' || fld.kind === 'int' || fld.kind === 'decimal' || fld.kind === 'currency' || fld.kind === 'country' || fld.kind === 'uuid') && 'mono')}
        data-testid={`${testIdPrefix}-${fld.key}`}
      />
      <div className="text-[11px] text-muted mt-0.5">
        <span className="mono">{fld.key}</span>
        {fld.hint ? ` · ${fld.hint}` : ''}
      </div>
    </div>
  );
}

export function DepartmentRatesClient({
  department,
  schemas,
  versionsByTable,
  serviceTiersByVersion,
  commissionTiersByVersion,
  actorNames,
  initialTable,
  initialVersionId,
  meId,
  isAdmin,
  canPropose,
}: DepartmentRatesClientProps) {
  const router = useRouter();
  const [navPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PricingActionResult<unknown> | null>(null);

  const selectedSchema = useMemo(
    () => schemas.find((s) => s.tableName === initialTable) ?? schemas[0]!,
    [schemas, initialTable],
  );

  const tableRows = useMemo(
    () => versionsByTable[selectedSchema.tableName] ?? [],
    [versionsByTable, selectedSchema.tableName],
  );

  const [statusFilter, setStatusFilter] = useState('all');
  const [scopeFilter, setScopeFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);

  const scopes = useMemo(() => {
    const s = new Set<string>();
    for (const r of tableRows) s.add(String(r.scope_key ?? 'default'));
    return [...s].sort();
  }, [tableRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tableRows.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (scopeFilter !== 'all' && (r.scope_key ?? 'default') !== scopeFilter) return false;
      if (missingOnly && !analyzeRateVersionMissingRates(r, selectedSchema).hasMissingRate) return false;
      if (q) {
        const hay = [r.scope_key ?? '', `v${r.version}`, r.status, r.rate_status ?? '', r.note ?? '', r.id]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tableRows, statusFilter, scopeFilter, missingOnly, searchQuery, selectedSchema]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (initialVersionId && tableRows.some((r) => r.id === initialVersionId)) return initialVersionId;
    return tableRows[0]?.id ?? null;
  });

  const selectedVersion = useMemo(() => {
    if (selectedId) {
      const hit = tableRows.find((r) => r.id === selectedId);
      if (hit) return hit;
    }
    return filteredRows[0] ?? tableRows[0] ?? null;
  }, [tableRows, filteredRows, selectedId]);

  // Create draft panel state (ALL rate inputs start empty!)
  const [showCreate, setShowCreate] = useState(false);
  const [createScope, setCreateScope] = useState('default');
  const [createNote, setCreateNote] = useState('');
  const [createVals, setCreateVals] = useState<Record<string, string>>(() => buildEmptyCreateValues(selectedSchema));

  // Edit draft state synced when selecting version
  const [editNote, setEditNote] = useState<string>(() => String(selectedVersion?.note ?? ''));
  const [editVals, setEditVals] = useState<Record<string, string>>(() =>
    buildEditValuesFromRow(selectedVersion, selectedSchema),
  );

  // Bulk draft import state
  const [showBulk, setShowBulk] = useState(false);
  const [bulkFormat, setBulkFormat] = useState<'csv' | 'paste' | 'json'>('csv');
  const [bulkInput, setBulkInput] = useState('');
  const [bulkNote, setBulkNote] = useState('');
  const [bulkContiguous, setBulkContiguous] = useState(false);
  const [bulkReport, setBulkReport] = useState<BulkDraftImportResult | null>(null);

  // Tier editor state
  const [serviceTierDrafts, setServiceTierDrafts] = useState<ServiceRateTierInput[]>(() => {
    const existing = selectedVersion ? serviceTiersByVersion[selectedVersion.id] ?? [] : [];
    return existing.map((t) => ({
      min_qty: String(t.min_qty),
      max_qty: t.max_qty == null ? '' : String(t.max_qty),
      amount_minor: t.amount_minor == null ? '' : String(t.amount_minor),
      rate_bp: t.rate_bp == null ? '' : String(t.rate_bp),
      currency: t.currency || 'USD',
    }));
  });
  const [commissionTierDrafts, setCommissionTierDrafts] = useState<PurchasingCommissionTierInput[]>(() => {
    const existing = selectedVersion ? commissionTiersByVersion[selectedVersion.id] ?? [] : [];
    return existing.map((t) => ({
      min_order_value_minor: String(t.min_order_value_minor),
      max_order_value_minor: t.max_order_value_minor == null ? '' : String(t.max_order_value_minor),
      amount_minor: t.amount_minor == null ? '' : String(t.amount_minor),
      rate_bp: t.rate_bp == null ? '' : String(t.rate_bp),
      floor_amount_minor: t.floor_amount_minor == null ? '' : String(t.floor_amount_minor),
      currency: t.currency || 'USD',
    }));
  });

  const selectVersion = (row: VersionRecord) => {
    setSelectedId(row.id);
    setEditNote(String(row.note ?? ''));
    setEditVals(buildEditValuesFromRow(row, selectedSchema));
    if (selectedSchema.tierTable === 'service_rate_tiers') {
      const existing = serviceTiersByVersion[row.id] ?? [];
      setServiceTierDrafts(
        existing.map((t) => ({
          min_qty: String(t.min_qty),
          max_qty: t.max_qty == null ? '' : String(t.max_qty),
          amount_minor: t.amount_minor == null ? '' : String(t.amount_minor),
          rate_bp: t.rate_bp == null ? '' : String(t.rate_bp),
          currency: t.currency || 'USD',
        })),
      );
    } else if (selectedSchema.tierTable === 'purchasing_commission_tiers') {
      const existing = commissionTiersByVersion[row.id] ?? [];
      setCommissionTierDrafts(
        existing.map((t) => ({
          min_order_value_minor: String(t.min_order_value_minor),
          max_order_value_minor: t.max_order_value_minor == null ? '' : String(t.max_order_value_minor),
          amount_minor: t.amount_minor == null ? '' : String(t.amount_minor),
          rate_bp: t.rate_bp == null ? '' : String(t.rate_bp),
          floor_amount_minor: t.floor_amount_minor == null ? '' : String(t.floor_amount_minor),
          currency: t.currency || 'USD',
        })),
      );
    }
  };

  const switchTable = (tableName: string) => {
    startTransition(() => {
      router.push(`/admin/pricing/rates/${encodeURIComponent(department)}?table=${encodeURIComponent(tableName)}`);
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

  const deptInfo = RATE_DEPARTMENT_INFO[department];
  const selectedIsSelf = selectedVersion ? selectedVersion.proposed_by === meId : false;
  const selectedAnalysis = selectedVersion ? analyzeRateVersionMissingRates(selectedVersion, selectedSchema) : null;
  const selectedChips = selectedVersion ? deriveRateStatusChips(selectedVersion, selectedSchema) : [];

  const renderFieldGroups = (
    values: Record<string, string>,
    setValues: React.Dispatch<React.SetStateAction<Record<string, string>>>,
    idPrefix: string,
    testIdPrefix: string,
    disabled = false,
  ) => {
    const govFields = selectedSchema.fields.filter((fld) => fld.group === 'governance');
    const scopeFields = selectedSchema.fields.filter((fld) => fld.group === 'scope');
    const rateFields = selectedSchema.fields.filter((fld) => fld.group === 'rate');
    const windowFields = selectedSchema.fields.filter((fld) => fld.group === 'window');
    const isInternalStatus = values.rate_status === 'INTERNAL_COST' || Boolean(selectedSchema.internalCostOnly);
    const liveStorageLabel = values.storage_unit ? storageUnitLabel(values.storage_unit) : null;

    return (
      <div className="flex flex-col gap-5">
        {liveStorageLabel && (
          <Notice tone="blue">
            <strong>Active storage unit:</strong> <code className="mono">{values.storage_unit}</code> → {liveStorageLabel}
          </Notice>
        )}

        <div>
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-ink mb-2">
            Status, Currency &amp; Units
          </h4>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {govFields.map((fld) => (
              <TypedFieldInput
                key={fld.key}
                fld={fld}
                value={values[fld.key] ?? ''}
                disabled={disabled}
                extraReadOnly={fld.key === 'customer_visible' && isInternalStatus}
                idPrefix={idPrefix}
                testIdPrefix={testIdPrefix}
                onChange={(next) =>
                  setValues((prev) => ({
                    ...prev,
                    [fld.key]: next,
                    ...(fld.key === 'rate_status' && next === 'INTERNAL_COST' ? { customer_visible: 'false' } : {}),
                  }))
                }
              />
            ))}
          </div>
        </div>

        {scopeFields.length > 0 && (
          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-ink mb-2">
              Scope &amp; Applicability
            </h4>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {scopeFields.map((fld) => (
                <TypedFieldInput
                  key={fld.key}
                  fld={fld}
                  value={values[fld.key] ?? ''}
                  disabled={disabled}
                  idPrefix={idPrefix}
                  testIdPrefix={testIdPrefix}
                  onChange={(next) => setValues((prev) => ({ ...prev, [fld.key]: next }))}
                />
              ))}
            </div>
          </div>
        )}

        <div>
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-ink mb-2">
            Typed Rate Parameters &amp; Bounds (Empty = UNSET · 0 = FREE)
          </h4>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {rateFields.map((fld) => (
              <TypedFieldInput
                key={fld.key}
                fld={fld}
                value={values[fld.key] ?? ''}
                disabled={disabled}
                idPrefix={idPrefix}
                testIdPrefix={testIdPrefix}
                onChange={(next) => setValues((prev) => ({ ...prev, [fld.key]: next }))}
              />
            ))}
          </div>
        </div>

        {windowFields.length > 0 && (
          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-ink mb-2">
              Effective Window
            </h4>
            <div className="grid gap-3 sm:grid-cols-3">
              {windowFields.map((fld) => (
                <TypedFieldInput
                  key={fld.key}
                  fld={fld}
                  value={values[fld.key] ?? ''}
                  disabled={disabled}
                  idPrefix={idPrefix}
                  testIdPrefix={testIdPrefix}
                  onChange={(next) => setValues((prev) => ({ ...prev, [fld.key]: next }))}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-dept-rates-page">
      {/* Department Navigation Strip */}
      <nav aria-label="Rate form departments" className="flex flex-wrap gap-2" data-testid="rates-dept-tabs">
        {RATE_DEPARTMENT_CODES.map((code) => {
          const active = code === department;
          return (
            <Link
              key={code}
              href={`/admin/pricing/rates/${code}`}
              aria-current={active ? 'page' : undefined}
              className={cn('chip', active && 'is-on')}
              data-testid={`rates-dept-tab-${code}`}
            >
              {code}
            </Link>
          );
        })}
      </nav>

      {/* Department Banner & Legacy Deep Link */}
      <Card title={`${deptInfo.code} · ${deptInfo.name}`} className="min-w-0 overflow-hidden">
        <div className="px-6 pb-5 flex flex-col gap-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-sm text-muted">{deptInfo.description}</p>
            <Link href={deptInfo.legacyHref} className="btn btn-ghost btn-sm shrink-0">
              Open {deptInfo.legacyLabel} →
            </Link>
          </div>
          {/* Status Chip Legend */}
          <div className="flex flex-wrap gap-1.5" data-testid="rates-status-chip-legend">
            {ALL_STATUS_CHIPS_LEGEND.map((ch) => (
              <StatusBadge key={ch.code} status={ch.code} label={ch.label} tone={ch.tone} />
            ))}
          </div>
        </div>
      </Card>

      {feedback && (
        <div data-testid="rates-feedback">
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

      {/* Table Selector within Department */}
      <Card
        title={`Governed rate tables in ${department} (${schemas.length})`}
        className="min-w-0 overflow-hidden"
      >
        <div className="px-6 pb-4 flex flex-wrap gap-2">
          <Link
            href={`/admin/pricing/versions?table=${encodeURIComponent(selectedSchema.tableName)}`}
            className="btn btn-ghost btn-sm max-w-full"
            data-testid="rates-open-versions-governance"
          >
            <span className="truncate">Approve / Publish / Rollback in Versions →</span>
          </Link>
          {canPropose && (
            <>
              <button
                type="button"
                onClick={() => setShowBulk((v) => !v)}
                data-testid="rates-bulk-toggle"
                className="btn btn-ghost btn-sm"
              >
                {showBulk ? 'Close bulk import' : 'Bulk draft import'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreateVals(buildEmptyCreateValues(selectedSchema));
                  setShowCreate((v) => !v);
                }}
                data-testid="rates-new-draft-toggle"
                className="btn btn-primary btn-sm max-w-full"
              >
                <span className="truncate">{showCreate ? 'Close new draft' : `+ New draft (${selectedSchema.tableName})`}</span>
              </button>
            </>
          )}
        </div>
        <div className="px-6 pb-4 flex flex-wrap gap-2" data-testid="rates-table-tabs">
          {schemas.map((sc) => {
            const active = sc.tableName === selectedSchema.tableName;
            const cnt = (versionsByTable[sc.tableName] ?? []).length;
            return (
              <button
                key={sc.tableName}
                type="button"
                disabled={navPending}
                onClick={() => switchTable(sc.tableName)}
                data-testid={`rates-table-tab-${sc.tableName}`}
                className={cn('chip max-w-full overflow-hidden', active && 'is-on')}
              >
                <span className="mono truncate">{sc.tableName}</span>
                <span className="text-xs opacity-80 shrink-0">({cnt})</span>
              </button>
            );
          })}
        </div>

        <div className="px-6 pb-5 flex flex-col gap-3 border-t border-line pt-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-ink m-0">{selectedSchema.title}</h3>
              <p className="text-xs text-muted m-0 mt-0.5">{selectedSchema.description}</p>
            </div>
            <div className="flex flex-wrap gap-1.5 max-w-full" data-testid="rates-prominent-units">
              <span className="rounded-full border border-line bg-pearl px-3 py-1 text-xs font-bold text-ink max-w-full break-words">
                Default unit: <span className="mono">{selectedSchema.defaultUnit}</span> ({UNIT_LABELS[selectedSchema.defaultUnit] ?? selectedSchema.defaultUnit})
              </span>
              <span className="rounded-full border border-line bg-pearl px-3 py-1 text-xs font-bold text-ink max-w-full">
                Rounding: <span className="mono">{selectedSchema.defaultRounding}</span>
              </span>
            </div>
          </div>

          {selectedSchema.unitCallout && (
            <Notice tone={selectedSchema.internalCostOnly ? 'red' : 'blue'}>
              <div data-testid="rates-unit-callout">{selectedSchema.unitCallout}</div>
            </Notice>
          )}

          {/* Filter Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end pt-2 min-w-0">
            <div className="min-w-0">
              <label htmlFor="rf-status" className="label">Lifecycle status</label>
              <select
                id="rf-status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="input w-full max-w-full"
              >
                <option value="all">All statuses</option>
                <option value="draft">draft</option>
                <option value="submitted">submitted</option>
                <option value="approved">approved</option>
                <option value="scheduled">scheduled</option>
                <option value="active">active</option>
                <option value="superseded">superseded</option>
                <option value="rejected">rejected</option>
                <option value="withdrawn">withdrawn</option>
                <option value="cancelled">cancelled</option>
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="rf-scope" className="label">Scope key</label>
              <select
                id="rf-scope"
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value)}
                className="input w-full max-w-full"
              >
                <option value="all">All scopes</option>
                {scopes.map((sc) => (
                  <option key={sc} value={sc}>{sc}</option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="rf-search" className="label">Search</label>
              <input
                id="rf-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Scope, note, version"
                className="input w-full max-w-full"
              />
            </div>
            <label className="inline-flex items-center gap-2 min-h-11 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={missingOnly}
                onChange={(e) => setMissingOnly(e.target.checked)}
              />
              Missing-rate warnings only
            </label>
          </div>
        </div>
      </Card>

      {/* Bulk Draft Import Panel */}
      {showBulk && canPropose && (
        <Card title={`Bulk draft import — ${selectedSchema.tableName} (drafts only)`} className="min-w-0 overflow-hidden">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBulkReport(null);
              setFeedback(null);
              setBusy(true);
              try {
                const fd = new FormData();
                fd.set('table', selectedSchema.tableName);
                fd.set('department', department);
                fd.set('source_format', bulkFormat);
                fd.set('raw_input', bulkInput);
                fd.set('note', bulkNote);
                fd.set('require_contiguous', bulkContiguous ? 'true' : 'false');
                const res = await bulkCreateRateDraftsAction(fd);
                setFeedback(res);
                setBulkReport(res.data ?? null);
                if (res.ok) {
                  startTransition(() => router.refresh());
                }
              } finally {
                setBusy(false);
              }
            }}
            className="px-6 pb-6 flex flex-col gap-4"
            data-testid="rates-bulk-form"
          >
            <Notice tone="blue">
              Calls <code className="mono">pricing_bulk_create_drafts()</code> all-or-nothing. Creates <strong>draft</strong> rows only (<code className="mono">published = false</code>), validates negatives, decimal precision, units, dates, and intervals, and logs zero commercial values.
            </Notice>
            <div className="grid gap-3 sm:grid-cols-3 items-end">
              <div>
                <label htmlFor="bulk-fmt" className="label">Input format</label>
                <select
                  id="bulk-fmt"
                  value={bulkFormat}
                  onChange={(e) => setBulkFormat(e.target.value as 'csv' | 'paste' | 'json')}
                  className="input w-full"
                  data-testid="rates-bulk-format"
                >
                  <option value="csv">CSV (comma-separated)</option>
                  <option value="paste">Paste (TSV / CSV)</option>
                  <option value="json">JSON array</option>
                </select>
              </div>
              <div>
                <label htmlFor="bulk-note" className="label">Batch note</label>
                <input
                  id="bulk-note"
                  value={bulkNote}
                  onChange={(e) => setBulkNote(e.target.value)}
                  placeholder="Optional import note"
                  className="input w-full"
                />
              </div>
              <label className="inline-flex items-center gap-2 min-h-11 text-xs font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={bulkContiguous}
                  onChange={(e) => setBulkContiguous(e.target.checked)}
                />
                Require contiguous date windows
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setBulkFormat('csv');
                  setBulkInput(buildEmptyCsvTemplate(selectedSchema));
                }}
                data-testid="rates-bulk-template-btn"
                className="btn btn-ghost btn-sm"
              >
                Insert empty CSV header row
              </button>
            </div>
            <div>
              <label htmlFor="bulk-raw" className="label">Paste CSV / TSV / JSON rows</label>
              <textarea
                id="bulk-raw"
                rows={5}
                value={bulkInput}
                onChange={(e) => setBulkInput(e.target.value)}
                placeholder="scope_key,rate_status,currency,unit,..."
                className="input font-mono text-xs w-full"
                data-testid="rates-bulk-input"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy} data-testid="rates-bulk-submit" className="btn btn-primary btn-sm">
                {busy ? 'Validating & importing…' : 'Validate & create drafts'}
              </button>
              <button type="button" onClick={() => setShowBulk(false)} className="btn btn-ghost btn-sm">
                Close
              </button>
            </div>

            {bulkReport && (
              <div data-testid="rates-bulk-report" className="flex flex-col gap-2">
                {bulkReport.ok ? (
                  <Notice tone="green">
                    Created <strong>{bulkReport.created_count}</strong> draft(s) (batch <code className="mono">{bulkReport.batch_id}</code>). Draft IDs:{' '}
                    <span className="mono">{bulkReport.draft_ids.join(', ')}</span>
                  </Notice>
                ) : (
                  <div className="rounded-[10px] border border-bad/40 bg-bad-bg/40 p-3">
                    <div className="text-xs font-bold text-bad mb-2">
                      Row-numbered validation report ({bulkReport.error_count} error(s) — 0 drafts created):
                    </div>
                    <table className="w-full border-collapse text-xs" data-testid="rates-bulk-errors-table">
                      <thead>
                        <tr>
                          <th scope="col" className="th">Row #</th>
                          <th scope="col" className="th">Field</th>
                          <th scope="col" className="th">Code</th>
                          <th scope="col" className="th">Message</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkReport.errors.map((err, idx) => (
                          <tr key={idx}>
                            <td className="td mono font-bold">{err.row_number}</td>
                            <td className="td mono">{err.field}</td>
                            <td className="td mono">{err.code}</td>
                            <td className="td">{err.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </form>
        </Card>
      )}

      {/* Create New Draft Panel */}
      {showCreate && canPropose && (
        <Card title={`Create draft — ${selectedSchema.tableName}`}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const check = parseRateFormPayload(createVals, selectedSchema);
              if (!check.ok) {
                setFeedback({ ok: false, error: check.error });
                return;
              }
              const fd = new FormData();
              fd.set('table', selectedSchema.tableName);
              fd.set('department', department);
              fd.set('scope_key', createScope);
              fd.set('note', createNote);
              for (const [k, v] of Object.entries(createVals)) {
                fd.set(`field__${k}`, v);
              }
              runAction(
                () => createTypedRateDraftAction(fd),
                (res) => {
                  const id = (res.data as { id?: string } | undefined)?.id;
                  if (id) setSelectedId(id);
                  setShowCreate(false);
                  setCreateNote('');
                  setCreateVals(buildEmptyCreateValues(selectedSchema));
                },
              );
            }}
            className="px-6 pb-6 flex flex-col gap-4"
            data-testid="rates-create-form"
          >
            <Notice tone="amber">
              All rate fields start <strong>empty (UNSET / NULL)</strong>. Enter <code className="mono">0</code> explicitly for FREE under FIXED/USAGE, or leave blank for UNSET.
            </Notice>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="rc-scope" className="label">Scope key</label>
                <input
                  id="rc-scope"
                  value={createScope}
                  onChange={(e) => setCreateScope(e.target.value)}
                  required
                  className="input mono w-full"
                  data-testid="rates-create-scope"
                />
              </div>
              <div>
                <label htmlFor="rc-note" className="label">Draft note</label>
                <input
                  id="rc-note"
                  value={createNote}
                  onChange={(e) => setCreateNote(e.target.value)}
                  placeholder="Purpose of draft"
                  className="input w-full"
                  data-testid="rates-create-note"
                />
              </div>
            </div>

            {renderFieldGroups(createVals, setCreateVals, 'rc', 'rates-create-field')}

            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy} data-testid="rates-create-submit" className="btn btn-primary">
                {busy ? 'Creating…' : 'Create draft'}
              </button>
              <button type="button" onClick={() => setShowCreate(false)} className="btn btn-ghost">
                Cancel
              </button>
            </div>
          </form>
        </Card>
      )}

      {/* Versions List + Typed Editor / Tier Editor Split */}
      <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] items-start">
        <Card title={`Versions in ${selectedSchema.tableName} (${filteredRows.length})`} className="min-w-0 overflow-hidden">
          <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Department rate versions">
            <table className="w-full border-collapse" data-testid="rates-versions-table">
              <thead>
                <tr>
                  <th scope="col" className="th">Scope &amp; Units</th>
                  <th scope="col" className="th">Ver</th>
                  <th scope="col" className="th">Lifecycle</th>
                  <th scope="col" className="th">Status chips &amp; Warnings</th>
                  <th scope="col" className="th">Select</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState
                        title="No rate versions yet"
                        body="Table is empty. Create a draft or use Bulk draft import to propose rates."
                      />
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const isSel = selectedVersion?.id === row.id;
                    const chips = deriveRateStatusChips(row, selectedSchema);
                    const analysis = analyzeRateVersionMissingRates(row, selectedSchema);
                    const unitBadges = describeVersionUnits(row, selectedSchema);
                    return (
                      <tr
                        key={row.id}
                        data-testid={`rates-row-${row.scope_key ?? 'default'}-v${row.version}`}
                        className={isSel ? 'bg-tint-2' : undefined}
                      >
                        <td className="td">
                          <div className="mono text-xs font-bold text-ink">{row.scope_key ?? 'default'}</div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {unitBadges.map((ub, i) => (
                              <span key={i} className="rounded bg-pearl border border-line px-1.5 py-0.5 text-[10px] font-semibold text-ink">
                                {ub}
                              </span>
                            ))}
                          </div>
                          {row.note && <div className="text-[11px] text-muted mt-0.5 truncate max-w-[200px]">{row.note}</div>}
                        </td>
                        <td className="td mono text-xs font-bold">v{row.version}</td>
                        <td className="td">
                          <StatusBadge status={String(row.status)} tone={versionStatusTone(String(row.status))} />
                          <div className="text-[10px] text-muted mt-0.5">{row.published ? 'Published' : 'Unpublished'}</div>
                        </td>
                        <td className="td">
                          <div className="flex flex-wrap gap-1">
                            {chips.map((c) => (
                              <StatusBadge key={c.code} status={c.code} label={c.label} tone={c.tone} />
                            ))}
                            {analysis.hasMissingRate && (
                              <StatusBadge status="missing" label="Missing rate" tone="amber" />
                            )}
                          </div>
                        </td>
                        <td className="td">
                          <button
                            type="button"
                            onClick={() => selectVersion(row)}
                            data-testid={`rates-select-${row.scope_key ?? 'default'}-v${row.version}`}
                            className={cn('btn btn-sm', isSel ? 'btn-dark' : 'btn-ghost')}
                          >
                            {isSel ? 'Selected' : 'Open'}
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

        {/* Selected Version Typed Editor + Tier Editor */}
        <Card
          title={
            selectedVersion ? (
              <span className="break-all">
                {selectedSchema.tableName} · {selectedVersion.scope_key ?? 'default'} · v{selectedVersion.version}
              </span>
            ) : (
              'Rate form detail'
            )
          }
          className="min-w-0 overflow-hidden"
        >
          <div className="px-6 pb-6 min-w-0" data-testid="rates-detail-panel">
            {selectedVersion && (
              <div className="mb-4 flex flex-wrap gap-2">
                <Link
                  href={`/admin/pricing/versions?table=${encodeURIComponent(selectedSchema.tableName)}&id=${encodeURIComponent(selectedVersion.id)}`}
                  className="btn btn-ghost btn-sm max-w-full"
                  data-testid="rates-detail-governance-link"
                >
                  <span className="truncate">Approve / Schedule / Publish / Rollback →</span>
                </Link>
              </div>
            )}
            {!selectedVersion ? (
              <EmptyState
                title="No version selected"
                body="Create a draft or choose a version row to edit typed fields, manage tiers, copy, or submit."
              />
            ) : (
              <div className="flex flex-col gap-5">
                {/* Status Chips & Prominent Units */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-line bg-pearl p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusBadge status={String(selectedVersion.status)} tone={versionStatusTone(String(selectedVersion.status))} />
                    {selectedChips.map((c) => (
                      <StatusBadge key={c.code} status={c.code} label={c.label} tone={c.tone} />
                    ))}
                  </div>
                  <div className="text-xs text-muted">
                    Proposer: {selectedVersion.proposed_by ? actorNames[selectedVersion.proposed_by] || 'Staff' : '—'}
                  </div>
                </div>

                {selectedAnalysis?.hasMissingRate && (
                  <Notice tone="amber">
                    <div data-testid="rates-missing-warning">
                      <strong>Missing-rate warning:</strong> {selectedAnalysis.reasons.join(' ')}
                    </div>
                  </Notice>
                )}

                {canPropose && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line px-4 py-2.5 text-xs">
                    <span className="text-muted">Copy this version into a new editable draft.</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedSchema.tableName);
                        fd.set('department', department);
                        fd.set('id', selectedVersion.id);
                        fd.set('note', `Copied from v${selectedVersion.version}`);
                        runAction(
                          () => copyTypedRateVersionAction(fd),
                          (res) => {
                            const newId = (res.data as { id?: string } | undefined)?.id;
                            if (newId) setSelectedId(newId);
                          },
                        );
                      }}
                      data-testid="rates-copy-btn"
                      className="btn btn-ghost btn-sm"
                    >
                      Copy version
                    </button>
                  </div>
                )}

                {/* Draft Editor or Read-Only Typed View */}
                {selectedVersion.status === 'draft' && canPropose && (selectedIsSelf || isAdmin) ? (
                  <form
                    key={selectedVersion.id}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const check = parseRateFormPayload(editVals, selectedSchema);
                      if (!check.ok) {
                        setFeedback({ ok: false, error: check.error });
                        return;
                      }
                      const fd = new FormData();
                      fd.set('table', selectedSchema.tableName);
                      fd.set('department', department);
                      fd.set('id', selectedVersion.id);
                      fd.set('note', editNote);
                      for (const [k, v] of Object.entries(editVals)) {
                        fd.set(`field__${k}`, v);
                      }
                      runAction(() => updateTypedRateDraftAction(fd));
                    }}
                    className="flex flex-col gap-4 rounded-[12px] border border-line p-4"
                    data-testid="rates-edit-form"
                  >
                    <div>
                      <label htmlFor="re-note" className="label">Draft note</label>
                      <input
                        id="re-note"
                        value={editNote}
                        onChange={(e) => setEditNote(e.target.value)}
                        className="input w-full"
                        data-testid="rates-edit-note"
                      />
                    </div>
                    {renderFieldGroups(editVals, setEditVals, 're', 'rates-edit-field')}
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
                      <button type="submit" disabled={busy} data-testid="rates-save-draft-btn" className="btn btn-dark btn-sm">
                        Save draft
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('table', selectedSchema.tableName);
                          fd.set('department', department);
                          fd.set('id', selectedVersion.id);
                          fd.set('note', editNote);
                          runAction(() => submitTypedRateVersionAction(fd));
                        }}
                        data-testid="rates-submit-btn"
                        className="btn btn-primary btn-sm"
                      >
                        Submit for approval
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="rounded-[12px] border border-line p-4" data-testid="rates-readonly-fields">
                    <div className="text-xs text-muted mb-3">
                      Version is <code className="mono">{String(selectedVersion.status)}</code> (locked). Copy to a new draft to modify parameters, or open in Versions to approve, schedule, publish, or roll back.
                    </div>
                    <dl className="grid sm:grid-cols-2 gap-x-4 gap-y-2 text-xs m-0">
                      {selectedSchema.fields.map((fld) => {
                        const rawVal = selectedVersion[fld.key];
                        const display =
                          rawVal === null || rawVal === undefined || rawVal === ''
                            ? 'UNSET (null)'
                            : typeof rawVal === 'number' && rawVal === 0
                              ? '0 (FREE)'
                              : Array.isArray(rawVal)
                                ? rawVal.join(', ') || '—'
                                : String(rawVal);
                        return (
                          <div key={fld.key} className="border-b border-line/60 pb-1">
                            <dt className="text-muted">
                              {fld.label} {fld.unitHint ? <span className="mono">({fld.unitHint})</span> : null}
                            </dt>
                            <dd className="m-0 mono font-semibold text-ink">{display}</dd>
                          </div>
                        );
                      })}
                    </dl>
                  </div>
                )}

                {/* Tiers Editor for service_rate_versions & purchasing_commission_versions */}
                {selectedSchema.tierTable === 'service_rate_tiers' && (
                  <section className="rounded-[12px] border border-line p-4 flex flex-col gap-3" data-testid="rates-tiers-editor">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-ink m-0">Service Rate Tiers (service_rate_tiers)</h4>
                        <p className="text-xs text-muted m-0">
                          Disjoint quantity/line brackets via <code className="mono">pricing_set_rate_tiers</code> (editable while parent version is draft).
                        </p>
                      </div>
                      {selectedVersion.status === 'draft' && canPropose && (
                        <button
                          type="button"
                          onClick={() =>
                            setServiceTierDrafts((prev) => [
                              ...prev,
                              { min_qty: '', max_qty: '', amount_minor: '', rate_bp: '', currency: String(selectedVersion.currency ?? 'USD') },
                            ])
                          }
                          data-testid="rates-tier-add-btn"
                          className="btn btn-ghost btn-sm"
                        >
                          + Add tier row
                        </button>
                      )}
                    </div>

                    {serviceTierDrafts.length === 0 ? (
                      <p className="text-xs text-muted m-0">No tiers configured for this version.</p>
                    ) : (
                      <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Service rate tiers">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr>
                              <th scope="col" className="th">Min qty</th>
                              <th scope="col" className="th">Max qty</th>
                              <th scope="col" className="th">Amount (minor)</th>
                              <th scope="col" className="th">Rate (bp)</th>
                              <th scope="col" className="th">Currency</th>
                              {selectedVersion.status === 'draft' && canPropose && <th scope="col" className="th">Remove</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {serviceTierDrafts.map((t, idx) => (
                              <tr key={idx}>
                                <td className="td">
                                  <input
                                    aria-label={`Tier ${idx + 1} min_qty`}
                                    value={t.min_qty}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setServiceTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, min_qty: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-24"
                                    data-testid={`tier-min-${idx}`}
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Tier ${idx + 1} max_qty`}
                                    value={t.max_qty}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setServiceTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, max_qty: e.target.value } : row)),
                                      )
                                    }
                                    placeholder="Open"
                                    className="input mono w-24"
                                    data-testid={`tier-max-${idx}`}
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Tier ${idx + 1} amount_minor`}
                                    value={t.amount_minor}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setServiceTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, amount_minor: e.target.value } : row)),
                                      )
                                    }
                                    placeholder="0 = FREE"
                                    className="input mono w-28"
                                    data-testid={`tier-amount-${idx}`}
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Tier ${idx + 1} rate_bp`}
                                    value={t.rate_bp}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setServiceTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, rate_bp: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-24"
                                    data-testid={`tier-bp-${idx}`}
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Tier ${idx + 1} currency`}
                                    value={t.currency}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setServiceTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, currency: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-20"
                                  />
                                </td>
                                {selectedVersion.status === 'draft' && canPropose && (
                                  <td className="td">
                                    <button
                                      type="button"
                                      onClick={() => setServiceTierDrafts((prev) => prev.filter((_, i) => i !== idx))}
                                      className="btn btn-ghost btn-sm"
                                    >
                                      Remove
                                    </button>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {selectedVersion.status === 'draft' && canPropose && serviceTierDrafts.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const v = validateServiceRateTiers(serviceTierDrafts);
                          if (!v.ok) {
                            setFeedback({ ok: false, error: v.error });
                            return;
                          }
                          const fd = new FormData();
                          fd.set('tier_table', 'service_rate_tiers');
                          fd.set('version_id', selectedVersion.id);
                          fd.set('department', department);
                          fd.set('tiers_json', JSON.stringify(serviceTierDrafts));
                          runAction(() => saveRateTiersAction(fd));
                        }}
                        data-testid="rates-tier-save-btn"
                        className="btn btn-dark btn-sm self-start"
                      >
                        Save rate tiers
                      </button>
                    )}
                  </section>
                )}

                {selectedSchema.tierTable === 'purchasing_commission_tiers' && (
                  <section className="rounded-[12px] border border-line p-4 flex flex-col gap-3" data-testid="rates-tiers-editor">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-ink m-0">Purchasing Commission Tiers (purchasing_commission_tiers)</h4>
                        <p className="text-xs text-muted m-0">
                          Order-value brackets with optional floor amount via <code className="mono">pricing_set_rate_tiers</code>.
                        </p>
                      </div>
                      {selectedVersion.status === 'draft' && canPropose && (
                        <button
                          type="button"
                          onClick={() =>
                            setCommissionTierDrafts((prev) => [
                              ...prev,
                              {
                                min_order_value_minor: '',
                                max_order_value_minor: '',
                                amount_minor: '',
                                rate_bp: '',
                                floor_amount_minor: '',
                                currency: String(selectedVersion.currency ?? 'USD'),
                              },
                            ])
                          }
                          data-testid="rates-tier-add-btn"
                          className="btn btn-ghost btn-sm"
                        >
                          + Add tier row
                        </button>
                      )}
                    </div>

                    {commissionTierDrafts.length === 0 ? (
                      <p className="text-xs text-muted m-0">No commission tiers configured for this version.</p>
                    ) : (
                      <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Purchasing commission tiers">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr>
                              <th scope="col" className="th">Min order (minor)</th>
                              <th scope="col" className="th">Max order (minor)</th>
                              <th scope="col" className="th">Amount (minor)</th>
                              <th scope="col" className="th">Rate (bp)</th>
                              <th scope="col" className="th">Floor (minor)</th>
                              <th scope="col" className="th">Currency</th>
                              {selectedVersion.status === 'draft' && canPropose && <th scope="col" className="th">Remove</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {commissionTierDrafts.map((t, idx) => (
                              <tr key={idx}>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} min_order_value_minor`}
                                    value={t.min_order_value_minor}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, min_order_value_minor: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-28"
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} max_order_value_minor`}
                                    value={t.max_order_value_minor}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, max_order_value_minor: e.target.value } : row)),
                                      )
                                    }
                                    placeholder="Open"
                                    className="input mono w-28"
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} amount_minor`}
                                    value={t.amount_minor}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, amount_minor: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-24"
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} rate_bp`}
                                    value={t.rate_bp}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, rate_bp: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-24"
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} floor_amount_minor`}
                                    value={t.floor_amount_minor}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, floor_amount_minor: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-24"
                                  />
                                </td>
                                <td className="td">
                                  <input
                                    aria-label={`Commission tier ${idx + 1} currency`}
                                    value={t.currency}
                                    disabled={selectedVersion.status !== 'draft' || !canPropose}
                                    onChange={(e) =>
                                      setCommissionTierDrafts((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, currency: e.target.value } : row)),
                                      )
                                    }
                                    className="input mono w-20"
                                  />
                                </td>
                                {selectedVersion.status === 'draft' && canPropose && (
                                  <td className="td">
                                    <button
                                      type="button"
                                      onClick={() => setCommissionTierDrafts((prev) => prev.filter((_, i) => i !== idx))}
                                      className="btn btn-ghost btn-sm"
                                    >
                                      Remove
                                    </button>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {selectedVersion.status === 'draft' && canPropose && commissionTierDrafts.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const v = validatePurchasingCommissionTiers(commissionTierDrafts);
                          if (!v.ok) {
                            setFeedback({ ok: false, error: v.error });
                            return;
                          }
                          const fd = new FormData();
                          fd.set('tier_table', 'purchasing_commission_tiers');
                          fd.set('version_id', selectedVersion.id);
                          fd.set('department', department);
                          fd.set('tiers_json', JSON.stringify(commissionTierDrafts));
                          runAction(() => saveRateTiersAction(fd));
                        }}
                        data-testid="rates-tier-save-btn"
                        className="btn btn-dark btn-sm self-start"
                      >
                        Save commission tiers
                      </button>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

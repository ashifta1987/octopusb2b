import { PRICING_RATE_STATUSES, type PricingRateStatus, type PricingVersionStatus } from './types';

/** Pure helpers for generic Pricing v2 version governance (ZERO commercial values). */

export interface GovernedTableMeta {
  table_name: string;
  scope_column: string;
  status_column: string;
  version_column: string;
  published_column: string;
  impact_domain: string;
  created_at?: string;
}

export interface VersionRecord {
  id: string;
  scope_key?: string;
  version: number;
  status: PricingVersionStatus | string;
  rate_status?: PricingRateStatus | string;
  currency?: string;
  published?: boolean;
  effective_from?: string | null;
  effective_timezone?: string | null;
  superseded_at?: string | null;
  supersedes_version_id?: string | null;
  rollback_of_version_id?: string | null;
  note?: string | null;
  reject_reason?: string | null;
  proposed_by?: string | null;
  submitted_by?: string | null;
  submitted_at?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  approval_kind?: string | null;
  override_reason?: string | null;
  published_by?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  [key: string]: unknown;
}

export interface VersionEventRow {
  id: string;
  target_table: string;
  version_id: string;
  scope_key: string;
  version_number: number | null;
  event_type: string;
  from_status: string | null;
  to_status: string;
  actor_id: string | null;
  actor_name?: string | null;
  approval_kind: string | null;
  reason: string | null;
  effective_from: string | null;
  effective_timezone: string | null;
  created_at: string;
}

export interface VersionDiffResult {
  table: string;
  from_id: string;
  from_version: number;
  to_id: string;
  to_version: number;
  change_count: number;
  changes: { field: string; from: unknown; to: unknown }[];
}

export const GOVERNANCE_COLUMNS = new Set([
  'id',
  'scope_key',
  'version',
  'status',
  'published',
  'effective_from',
  'effective_timezone',
  'superseded_at',
  'supersedes_version_id',
  'rollback_of_version_id',
  'note',
  'reject_reason',
  'proposed_by',
  'submitted_by',
  'submitted_at',
  'approved_by',
  'approved_at',
  'approval_kind',
  'override_reason',
  'published_by',
  'published_at',
  'created_at',
  'updated_at',
]);

export const PRICING_TIMEZONES = [
  'UTC',
  'Asia/Dubai',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
] as const;

export type CommercialFieldKind = 'rate_status' | 'currency' | 'bp' | 'minor' | 'int' | 'decimal' | 'bool' | 'enum' | 'text';

export interface CommercialFieldDef {
  key: string;
  label: string;
  kind: CommercialFieldKind;
  options?: readonly string[];
  hint?: string;
}

/** Typed column descriptors for commercial_rule_versions (ZERO default commercial values). */
export const COMMERCIAL_RULE_FIELDS: readonly CommercialFieldDef[] = [
  { key: 'rate_status', label: 'Rate status', kind: 'rate_status', options: PRICING_RATE_STATUSES, hint: 'UNSET routes to Quote required; INTERNAL_COST cannot be published.' },
  { key: 'currency', label: 'Currency (ISO-3)', kind: 'currency', hint: '3-letter ISO currency code, e.g. USD, CNY, AED.' },
  { key: 'sourcing_commission_mode', label: 'Sourcing commission mode', kind: 'enum', options: ['', 'bp', 'flat', 'max_of', 'sum'] },
  { key: 'sourcing_commission_bp', label: 'Sourcing commission (bp)', kind: 'bp', hint: 'Leave blank for UNSET (null); 0 = FREE.' },
  { key: 'sourcing_commission_flat_minor', label: 'Sourcing commission flat (minor)', kind: 'minor' },
  { key: 'default_catalog_markup_bp', label: 'Default catalog markup (bp)', kind: 'bp' },
  { key: 'pool_markup_bp', label: 'Pool markup (bp)', kind: 'bp' },
  { key: 'pool_min_margin_bp', label: 'Pool min margin (bp)', kind: 'bp' },
  { key: 'pool_deposit_bp', label: 'Pool deposit (bp, <= 10000)', kind: 'bp' },
  { key: 'pool_pledge_expiry_minutes', label: 'Pool pledge expiry (minutes)', kind: 'int' },
  { key: 'pool_default_free_storage_days', label: 'Pool default free storage (days)', kind: 'int' },
  { key: 'tk_am_waiver_threshold_minor', label: 'Turnkey AM waiver threshold (minor)', kind: 'minor' },
  { key: 'tk_deposit_bp', label: 'Turnkey deposit (bp, <= 10000)', kind: 'bp' },
  { key: 'tk_approval_multiplier', label: 'Turnkey approval multiplier', kind: 'decimal' },
  { key: 'tk_interest_threshold_minor', label: 'Turnkey interest threshold (minor)', kind: 'minor' },
  { key: 'shipping_b2b_markup_bp', label: 'Shipping B2B markup (bp)', kind: 'bp' },
  { key: 'shipping_tk_markup_bp', label: 'Shipping Turnkey markup (bp)', kind: 'bp' },
  { key: 'shipping_3pl_markup_bp', label: 'Shipping 3PL markup (bp)', kind: 'bp' },
  { key: 'ds_shipping_markup_bp', label: 'Dropship shipping markup (bp)', kind: 'bp' },
  { key: 'ds_markup_bp', label: 'Dropship markup (bp)', kind: 'bp' },
  { key: 'ds_min_margin_bp', label: 'Dropship min margin (bp)', kind: 'bp' },
  { key: 'ds_handling_days', label: 'Dropship handling (days)', kind: 'int' },
  { key: 'fx_spread_bp', label: 'FX spread (bp)', kind: 'bp' },
  { key: 'wallet_min_topup_minor', label: 'Wallet min top-up (minor)', kind: 'minor' },
  { key: 'wallet_max_topup_minor', label: 'Wallet max top-up (minor)', kind: 'minor' },
  { key: 'wallet_auto_release_days', label: 'Wallet auto-release (days)', kind: 'int' },
  { key: 'escrow_auto_release_days', label: 'Escrow auto-release (days)', kind: 'int' },
  { key: 'late_fee_enabled', label: 'Late fee enabled', kind: 'bool' },
  { key: 'late_fee_bp', label: 'Late fee (bp)', kind: 'bp' },
  { key: 'late_fee_grace_days', label: 'Late fee grace (days)', kind: 'int' },
  { key: 'pay_later_grace_days', label: 'Pay-later grace (days)', kind: 'int' },
  { key: 'approval_threshold_minor', label: 'Approval threshold (minor)', kind: 'minor' },
  { key: 'approval_threshold_currency', label: 'Approval threshold currency (ISO-3)', kind: 'currency' },
  { key: 'internal_cost_only_note', label: 'Internal cost note (staff only)', kind: 'text' },
];

const NON_VALUE_META_KEYS = new Set(['rate_status', 'currency', 'approval_threshold_currency', 'sourcing_commission_mode', 'late_fee_enabled', 'internal_cost_only_note']);

export interface MissingRateAnalysis {
  hasMissingRate: boolean;
  isInternalCost: boolean;
  reasons: string[];
  unsetFields: string[];
  freeFields: string[];
  configuredFields: string[];
}

/**
 * Inspects a version row for missing/UNSET rate parameters without assuming any default values.
 * Distinguishes NULL (UNSET -> Quote required) from 0 (FREE) and >0 (Configured).
 */
export function analyzeVersionMissingRates(row: VersionRecord): MissingRateAnalysis {
  const unsetFields: string[] = [];
  const freeFields: string[] = [];
  const configuredFields: string[] = [];

  for (const [key, val] of Object.entries(row)) {
    if (GOVERNANCE_COLUMNS.has(key) || NON_VALUE_META_KEYS.has(key)) continue;
    if (key.endsWith('_status') || key.endsWith('_currency') || key.endsWith('_note') || typeof val === 'boolean') continue;
    if (val === null || val === undefined || val === '') {
      unsetFields.push(key);
    } else if (typeof val === 'number') {
      if (val === 0) freeFields.push(key);
      else configuredFields.push(key);
    } else if (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val.trim())) {
      const n = Number(val);
      if (n === 0) freeFields.push(key);
      else configuredFields.push(key);
    } else {
      configuredFields.push(key);
    }
  }

  const rateStatus = String(row.rate_status ?? '').toUpperCase();
  const isInternalCost = rateStatus === 'INTERNAL_COST';
  const reasons: string[] = [];

  if (rateStatus === 'UNSET') {
    reasons.push('rate_status is UNSET (routes to QUOTE_REQUIRED; never treated as 0/Free).');
  } else if (rateStatus === 'QUOTE_REQUIRED') {
    reasons.push('rate_status is QUOTE_REQUIRED (manual quote required; instant checkout blocked).');
  }
  if (unsetFields.length > 0 && configuredFields.length === 0 && freeFields.length === 0) {
    reasons.push(`All ${unsetFields.length} rate parameter(s) are NULL (missing rate).`);
  } else if (unsetFields.length > 0 && ['FIXED', 'USAGE', 'PERCENTAGE', 'TIERED'].includes(rateStatus)) {
    reasons.push(`${unsetFields.length} parameter(s) remain NULL (UNSET).`);
  }

  return {
    hasMissingRate: reasons.length > 0,
    isInternalCost,
    reasons,
    unsetFields,
    freeFields,
    configuredFields,
  };
}

/** Extracts commercial payload keys from an arbitrary governed table row. */
export function extractCommercialKeys(row: VersionRecord | null | undefined, tableName: string): string[] {
  if (tableName === 'commercial_rule_versions' && !row) {
    return COMMERCIAL_RULE_FIELDS.map((f) => f.key);
  }
  if (!row) return ['rate_status', 'currency'];
  const keys = Object.keys(row).filter((k) => !GOVERNANCE_COLUMNS.has(k));
  if (tableName === 'commercial_rule_versions') {
    const known = COMMERCIAL_RULE_FIELDS.map((f) => f.key);
    const extras = keys.filter((k) => !known.includes(k));
    return [...known, ...extras];
  }
  return keys;
}

export function formatFieldValueLabel(val: unknown): string {
  if (val === null || val === undefined || val === '') return 'UNSET (null)';
  if (typeof val === 'number') return val === 0 ? '0 (FREE)' : String(val);
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (Array.isArray(val)) return val.length ? val.join(', ') : '—';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

/**
 * Converts a local wall-clock datetime string ("YYYY-MM-DDTHH:mm") in an IANA timeZone
 * to a UTC ISO-8601 string, handling zone offsets without external dependencies.
 */
export function zonedDateTimeToUtcIso(localDateTime: string, timeZone: string): string | null {
  const m = localDateTime.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] ?? '0');

  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    return new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
  }

  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const partsOf = (utcMs: number) => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const map: Record<string, number> = {};
    for (const p of fmt.formatToParts(new Date(utcMs))) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const h = map.hour === 24 ? 0 : map.hour;
    return Date.UTC(map.year, map.month - 1, map.day, h, map.minute, map.second);
  };

  try {
    const firstZoneMs = partsOf(guessUtcMs);
    const offset1 = firstZoneMs - guessUtcMs;
    const candidate = guessUtcMs - offset1;
    const secondZoneMs = partsOf(candidate);
    const offset2 = secondZoneMs - candidate;
    return new Date(guessUtcMs - offset2).toISOString();
  } catch {
    return null;
  }
}

export function formatInTimeZones(iso: string | null | undefined, primaryTz?: string | null): { utc: string; dubai: string; shanghai: string; primary?: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = (tz: string) => {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(d);
    } catch {
      return d.toISOString();
    }
  };
  const out: { utc: string; dubai: string; shanghai: string; primary?: string } = {
    utc: `${fmt('UTC')} UTC`,
    dubai: `${fmt('Asia/Dubai')} Dubai`,
    shanghai: `${fmt('Asia/Shanghai')} Shanghai`,
  };
  if (primaryTz && !['UTC', 'Asia/Dubai', 'Asia/Shanghai'].includes(primaryTz)) {
    out.primary = `${fmt(primaryTz)} (${primaryTz})`;
  }
  return out;
}

/** Client/unit-safe CSV cell formula sanitiser mirroring Postgres pricing_sanitise_csv_cell(). */
export function sanitiseCsvCell(val: unknown): string {
  let s = String(val ?? '').replace(/[\t\r\n]/g, ' ').trim();
  while (s.length > 0 && /^[=+\-@]/.test(s)) {
    s = s.slice(1).trimStart();
  }
  return `"${s.replace(/"/g, '""')}"`;
}

export function filterVersionRows(
  rows: (VersionRecord & { table_name: string })[],
  opts: { table?: string; status?: string; scope?: string; q?: string; missingOnly?: boolean },
): (VersionRecord & { table_name: string })[] {
  const q = (opts.q ?? '').trim().toLowerCase();
  return rows.filter((r) => {
    if (opts.table && opts.table !== 'all' && r.table_name !== opts.table) return false;
    if (opts.status && opts.status !== 'all' && r.status !== opts.status) return false;
    if (opts.scope && opts.scope !== 'all' && (r.scope_key ?? 'default') !== opts.scope) return false;
    if (opts.missingOnly && !analyzeVersionMissingRates(r).hasMissingRate) return false;
    if (q) {
      const hay = [
        r.table_name,
        r.scope_key ?? '',
        `v${r.version}`,
        r.status,
        r.rate_status ?? '',
        r.note ?? '',
        r.id,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function versionStatusTone(status: string): 'green' | 'amber' | 'red' | 'blue' | 'gray' {
  switch (status) {
    case 'active':
    case 'approved':
      return 'green';
    case 'submitted':
    case 'scheduled':
      return 'blue';
    case 'draft':
      return 'amber';
    case 'rejected':
    case 'cancelled':
      return 'red';
    default:
      return 'gray';
  }
}

export function isValidTableIdentifier(table: string | null | undefined): table is string {
  return typeof table === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(table.trim());
}

/**
 * Parses a version draft form submission into a typed JSONB payload.
 * Empty numeric inputs map to null (UNSET), while explicit "0" stays 0 (FREE).
 * Negative numeric values are rejected before hitting the database.
 */
export function parseVersionPayloadFromEntries(
  entries: Record<string, string | null | undefined>,
  tableName: string,
  extraJsonRaw?: string | null,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const payload: Record<string, unknown> = {};

  if (tableName === 'commercial_rule_versions') {
    for (const field of COMMERCIAL_RULE_FIELDS) {
      if (!(field.key in entries) && field.kind !== 'bool') continue;
      const raw = (entries[field.key] ?? '').trim();

      if (field.kind === 'bool') {
        if (field.key in entries) {
          payload[field.key] = raw === 'true' || raw === 'on' || raw === '1';
        }
        continue;
      }

      if (raw === '') {
        if (field.key === 'rate_status') payload[field.key] = 'UNSET';
        else if (field.key === 'currency') payload[field.key] = 'USD';
        else payload[field.key] = null;
        continue;
      }

      if (field.kind === 'rate_status') {
        if (!(PRICING_RATE_STATUSES as readonly string[]).includes(raw)) {
          return { ok: false, error: `Invalid rate_status: ${raw}` };
        }
        payload[field.key] = raw;
      } else if (field.kind === 'currency') {
        const cur = raw.toUpperCase();
        if (!/^[A-Z]{3}$/.test(cur)) {
          return { ok: false, error: `${field.label} must be a 3-letter ISO currency code.` };
        }
        payload[field.key] = cur;
      } else if (field.kind === 'bp' || field.kind === 'minor' || field.kind === 'int') {
        if (!/^\d+$/.test(raw)) {
          return { ok: false, error: `${field.label} must be a non-negative whole number (0 = FREE, blank = UNSET).` };
        }
        const num = Number(raw);
        if (!Number.isSafeInteger(num) || num < 0) {
          return { ok: false, error: `${field.label} is out of valid range.` };
        }
        if ((field.key === 'pool_deposit_bp' || field.key === 'tk_deposit_bp') && num > 10000) {
          return { ok: false, error: `${field.label} cannot exceed 10000 bp (100%).` };
        }
        payload[field.key] = num;
      } else if (field.kind === 'decimal') {
        if (!/^\d+(\.\d{1,4})?$/.test(raw)) {
          return { ok: false, error: `${field.label} must be a non-negative decimal (up to 4 decimals).` };
        }
        payload[field.key] = Number(raw);
      } else {
        payload[field.key] = raw;
      }
    }
  } else {
    for (const [key, rawVal] of Object.entries(entries)) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || GOVERNANCE_COLUMNS.has(key)) continue;
      const raw = (rawVal ?? '').trim();
      if (raw === '') {
        payload[key] = null;
      } else if (key === 'rate_status') {
        if (!(PRICING_RATE_STATUSES as readonly string[]).includes(raw)) {
          return { ok: false, error: `Invalid rate_status: ${raw}` };
        }
        payload[key] = raw;
      } else if (key === 'currency' || key.endsWith('_currency')) {
        const cur = raw.toUpperCase();
        if (!/^[A-Z]{3}$/.test(cur)) {
          return { ok: false, error: `${key} must be a 3-letter ISO currency code.` };
        }
        payload[key] = cur;
      } else if (raw === 'true' || raw === 'false') {
        payload[key] = raw === 'true';
      } else if (/^-?\d+(\.\d+)?$/.test(raw)) {
        const num = Number(raw);
        if (num < 0) {
          return { ok: false, error: `${key} cannot be negative.` };
        }
        payload[key] = num;
      } else {
        payload[key] = raw;
      }
    }
  }

  const extra = (extraJsonRaw ?? '').trim();
  if (extra) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(extra);
    } catch {
      return { ok: false, error: 'Additional fields JSON must be valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Additional fields JSON must be a JSON object.' };
    }
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (GOVERNANCE_COLUMNS.has(k)) {
        return { ok: false, error: `Governance field "${k}" cannot be set in payload.` };
      }
      if (typeof v === 'number' && v < 0) {
        return { ok: false, error: `Field "${k}" cannot be negative.` };
      }
      payload[k] = v;
    }
  }

  return { ok: true, payload };
}

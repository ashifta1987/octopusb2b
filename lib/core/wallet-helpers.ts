/**
 * Pure wallet & ledger statement helpers (no server-only / DB dependency, unit tested).
 */

export type LedgerKind = 'receivable' | 'wallet' | 'hold' | 'other';

/** Classify a chart-of-accounts code into its customer-facing ledger group. */
export function kindOf(code: string): LedgerKind {
  if (code.startsWith('wallet:')) return 'wallet';
  if (code.startsWith('ar:')) return 'receivable';
  if (code.startsWith('hold:') || code.startsWith('hold_prot:')) return 'hold';
  return 'other';
}

/** Neutralise spreadsheet formula injection (=, +, -, @, tab, CR) and RFC-4180 quote a CSV cell. */
export function sanitizeCsvCell(v: string | number | null | undefined): string {
  if (v == null) return '""';
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export type WalletBalanceBreakdown = {
  availableMinor: number;
  walletHoldsMinor: number;
  escrowHoldsMinor: number;
  reservedMinor: number;
  totalMinor: number;
};

/** Compute customer-facing available / reserved / total breakdown for a single currency. */
export function computeWalletBalanceBreakdown(input: {
  availableMinor: number;
  walletHoldsMinor: number;
  escrowHoldsMinor: number;
}): WalletBalanceBreakdown {
  const availableMinor = Math.max(0, Math.trunc(input.availableMinor));
  const walletHoldsMinor = Math.max(0, Math.trunc(input.walletHoldsMinor));
  const escrowHoldsMinor = Math.max(0, Math.trunc(input.escrowHoldsMinor));
  const reservedMinor = walletHoldsMinor + escrowHoldsMinor;
  const totalMinor = availableMinor + reservedMinor;
  return { availableMinor, walletHoldsMinor, escrowHoldsMinor, reservedMinor, totalMinor };
}

/** Verify the wallet statement invariant: opening - debits + credits === closing. */
export function verifyStatementIntegrity(input: {
  openingMinor: number;
  debitsMinor: number;
  creditsMinor: number;
  closingMinor: number;
}): boolean {
  return input.openingMinor - input.debitsMinor + input.creditsMinor === input.closingMinor;
}

/** Check whether a mandate has expired at `nowMs`. */
export function isMandateExpired(expiresAtIso: string | null | undefined, nowMs = Date.now()): boolean {
  if (!expiresAtIso) return false;
  const ts = Date.parse(expiresAtIso);
  if (!Number.isFinite(ts)) return true;
  return ts <= nowMs;
}

/** Check whether an autopay charge fits within optional per-transaction and period limits (NULL = no limit). */
export function isWithinMandateLimits(input: {
  amountMinor: number;
  perTransactionLimitMinor: number | null;
  periodLimitMinor: number | null;
  periodSpentMinor: number;
}): boolean {
  if (!Number.isFinite(input.amountMinor) || input.amountMinor <= 0) return false;
  if (input.perTransactionLimitMinor != null && input.amountMinor > input.perTransactionLimitMinor) {
    return false;
  }
  if (input.periodLimitMinor != null && input.periodSpentMinor + input.amountMinor > input.periodLimitMinor) {
    return false;
  }
  return true;
}

/** Payment recovery options payload validator (must never advertise overdraft or silent fallback). */
export type RecoveryPaymentOption = {
  method: string;
  label: string;
  url?: string;
  provider?: string;
  currency: string;
  enabled: boolean;
};

export function hasManualOrTopupRecovery(options: RecoveryPaymentOption[]): boolean {
  return options.some((o) => o.enabled && (o.method === 'wallet_topup' || o.method === 'bank_transfer'));
}

/** Fix for retired credit-limit bug: available funds never add credit_limit_minor to balance_minor. */
export function mapWalletFundsResult(
  row: { balance_minor?: number | null; credit_limit_minor?: number | null; available_minor?: number | null } | null | undefined,
): { balance: number; credit: number; available: number } {
  const balance = Number(row?.balance_minor ?? 0);
  const available = row?.available_minor != null ? Math.max(0, Number(row.available_minor)) : Math.max(0, balance);
  return { balance, credit: 0, available };
}

/** Parse an optional major-currency input (empty = null = no limit; 2 decimal places max, >= 0). */
export function parseOptionalLimitMinor(
  raw: string | null | undefined,
): { ok: true; minor: number | null } | { ok: false; error: string } {
  const cleaned = String(raw ?? '').replace(/[,\s]/g, '').trim();
  if (!cleaned) return { ok: true, minor: null };
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, error: 'Enter a non-negative amount with up to 2 decimal places, or leave blank for no limit.' };
  }
  const minor = Math.round(Number(cleaned) * 100);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return { ok: false, error: 'Invalid limit amount.' };
  }
  return { ok: true, minor };
}

/** Parse a strictly positive major-currency input (> 0 minor units). */
export function parsePositiveAmountMinor(
  raw: string | null | undefined,
): { ok: true; minor: number } | { ok: false; error: string } {
  const res = parseOptionalLimitMinor(raw);
  if (!res.ok) return res;
  if (res.minor == null || res.minor <= 0) {
    return { ok: false, error: 'Enter an amount greater than 0.' };
  }
  return { ok: true, minor: res.minor };
}

export const STATEMENT_ENTRY_TYPES = [
  'all',
  'topup',
  'charge',
  'hold',
  'release',
  'refund',
  'adjustment',
  'withdrawal',
  'fx',
] as const;

export type StatementEntryType = (typeof STATEMENT_ENTRY_TYPES)[number];

export const STATEMENT_ENTRY_LABELS: Record<StatementEntryType, string> = {
  all: 'All types',
  topup: 'Top-up',
  charge: 'Charge',
  hold: 'Hold',
  release: 'Release',
  refund: 'Refund',
  adjustment: 'Adjustment',
  withdrawal: 'Withdrawal',
  fx: 'FX conversion',
};

export type WalletStatementRow = {
  entry_id: number;
  journal_id: string;
  journal_number: string;
  occurred_at: string;
  currency: string;
  entry_type: string;
  debit_minor: number;
  credit_minor: number;
  running_balance_minor: number;
  linked_document_number: string | null;
  linked_document_type: string | null;
  reference: string | null;
  status: string;
  reason: string | null;
};

export type WalletStatementSummaryRow = {
  currency: string;
  opening_balance_minor: number;
  debits_minor: number;
  credits_minor: number;
  closing_balance_minor: number;
  entry_count: number;
};

export type AutoDebitServiceDescriptor = {
  code: string;
  label: string;
  description: string;
  enabledKey: 'dropship' | 'saas' | 'ads' | 'rfq' | 'sample' | 'qc' | 'factory_audit' | 'certification' | '3pl' | 'dropship_request';
};

/** Services available for customer opt-in auto-debit mandates (zero prices stored or shown here). */
export const AUTO_DEBIT_SERVICES: readonly AutoDebitServiceDescriptor[] = [
  { code: 'dropship', label: 'Dropshipping orders & packing', description: 'Applies only when you explicitly approve auto-pay for store orders.', enabledKey: 'dropship' },
  { code: 'saas', label: 'Platform subscription plan', description: 'Recurring plan billing only when subscription billing is launched.', enabledKey: 'saas' },
  { code: 'ads', label: 'Advertising CPC', description: 'Per-click campaign charges within your campaign and mandate caps.', enabledKey: 'ads' },
  { code: 'rfq', label: 'RFQ / sourcing requests', description: 'Request submission fees when wallet auto-debit is used.', enabledKey: 'rfq' },
  { code: 'sample', label: 'Sample handling', description: 'Sample request fees within your approved mandate limits.', enabledKey: 'sample' },
  { code: 'qc', label: 'QC inspection', description: 'Quality check request fees within your approved mandate limits.', enabledKey: 'qc' },
  { code: 'factory_audit', label: 'Factory audit', description: 'Factory audit request fees within your approved mandate limits.', enabledKey: 'factory_audit' },
  { code: 'certification', label: 'Certification check', description: 'Certification check fees within your approved mandate limits.', enabledKey: 'certification' },
  { code: '3pl', label: 'Warehouse (3PL)', description: 'Warehouse service charges within your approved mandate limits.', enabledKey: '3pl' },
  { code: 'dropship_request', label: 'Dropship product request', description: 'Dropship product sourcing requests within your mandate limits.', enabledKey: 'dropship_request' },
];

/** Auto-debit mandate creation is enabled only when BOTH the wallet feature and the target service are enabled. */
export function isServiceAutoDebitAvailable(input: { walletEnabled: boolean; serviceEnabled: boolean }): boolean {
  return Boolean(input.walletEnabled && input.serviceEnabled);
}

/**
 * Legacy Dropship auto_pay flag cannot bypass explicit mandate consent; returns true only when
 * an org previously opted into Dropship order auto_pay and lacks a valid active Dropship mandate.
 */
export function needsLegacyDropshipMandateConversion(input: {
  legacyAutoPay: boolean;
  hasActiveDropshipMandate: boolean;
}): boolean {
  return Boolean(input.legacyAutoPay && !input.hasActiveDropshipMandate);
}

/** Check whether new debits are permitted under both emergency stop and wallet_enabled switches. */
export function walletDebitAllowedByControls(controls: { newDebitsEnabled: boolean; walletEnabled: boolean }): boolean {
  return Boolean(controls.newDebitsEnabled && controls.walletEnabled);
}

/** Maker != checker validation for manual wallet adjustments. */
export function canDecideWalletAdjustment(
  adj: { status: string; requested_by: string },
  currentUserId: string,
  canApprove: boolean,
): { allowed: boolean; reason: string | null } {
  if (adj.status !== 'requested') {
    return { allowed: false, reason: `Adjustment is already ${adj.status}.` };
  }
  if (!canApprove) {
    return { allowed: false, reason: 'Finance approve or Admin permission is required.' };
  }
  if (adj.requested_by === currentUserId) {
    return { allowed: false, reason: 'Maker cannot approve their own adjustment (two-person rule).' };
  }
  return { allowed: true, reason: null };
}

export function buildStatementFilterQuery(filters: {
  currency?: string | null;
  from?: string | null;
  to?: string | null;
  type?: string | null;
}): string {
  const qs = new URLSearchParams();
  if (filters.currency && filters.currency !== 'all') qs.set('currency', filters.currency);
  if (filters.from) qs.set('from', filters.from);
  if (filters.to) qs.set('to', filters.to);
  if (filters.type && filters.type !== 'all') qs.set('type', filters.type);
  return qs.toString();
}

const minorToDecimal = (minor: number) => (Number(minor) / 100).toFixed(2);

/** Build a customer-safe CSV statement from my_wallet_statement + summary (no internal IDs, notes, or margins). */
export function formatWalletCsv(input: {
  orgName: string;
  currency: string | null;
  from: string | null;
  to: string | null;
  entryType: string | null;
  summaryRows: WalletStatementSummaryRow[];
  rows: WalletStatementRow[];
}): string {
  const lines: string[] = [];
  const pushRow = (cells: (string | number | null | undefined)[]) => lines.push(cells.map(sanitizeCsvCell).join(','));

  pushRow([
    'Wallet Statement',
    input.orgName,
    input.currency && input.currency !== 'all' ? input.currency : 'All currencies',
    input.from ? `From ${input.from}` : 'From start',
    input.to ? `To ${input.to}` : 'To today',
    input.entryType && input.entryType !== 'all' ? `Type ${input.entryType}` : 'All types',
  ]);
  pushRow([
    'Occurred at',
    'Currency',
    'Type',
    'Journal',
    'Linked document type',
    'Linked document number',
    'Reference',
    'Status',
    'Reason',
    'Debit',
    'Credit',
    'Running balance',
  ]);

  for (const s of input.summaryRows) {
    pushRow(['', s.currency, 'summary', '', '', '', 'Opening balance', '', '', '', '', minorToDecimal(s.opening_balance_minor)]);
  }

  for (const r of input.rows) {
    pushRow([
      r.occurred_at.slice(0, 19).replace('T', ' '),
      r.currency,
      STATEMENT_ENTRY_LABELS[(r.entry_type as StatementEntryType) ?? 'charge'] ?? r.entry_type,
      r.journal_number,
      r.linked_document_type ?? '',
      r.linked_document_number ?? '',
      r.reference ?? '',
      r.status,
      r.reason ?? '',
      r.debit_minor > 0 ? minorToDecimal(r.debit_minor) : '',
      r.credit_minor > 0 ? minorToDecimal(r.credit_minor) : '',
      minorToDecimal(r.running_balance_minor),
    ]);
  }

  for (const s of input.summaryRows) {
    pushRow([
      '',
      s.currency,
      'summary',
      '',
      '',
      '',
      'Closing balance',
      '',
      '',
      minorToDecimal(s.debits_minor),
      minorToDecimal(s.credits_minor),
      minorToDecimal(s.closing_balance_minor),
    ]);
  }

  if (!input.rows.length && !input.summaryRows.length) {
    pushRow(['', '', '', '', '', '', '', '', 'No wallet entries for the selected filters', '', '', '']);
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export const FAILED_CHARGE_REASON_LABELS: Record<string, string> = {
  DEBITS_PAUSED: 'New debits paused (emergency stop active)',
  WALLET_DISABLED: 'Wallet feature disabled',
  WALLET_INSUFFICIENT: 'Insufficient available balance',
  AUTOPAY_MANDATE_REQUIRED: 'No active auto-debit mandate within limits',
  PRICE_VERSION_CONSENT_REQUIRED: 'Price or terms changed — renewed consent required',
  RATE_UNSET: 'Service rate not set — quote required',
};

export const RECON_CHECK_LABELS: Record<string, string> = {
  ledger_unbalanced: 'Unbalanced journal',
  negative_wallet: 'Negative wallet balance',
  hold_subledger_mismatch: 'Wallet hold subledger mismatch',
  escrow_subledger_mismatch: 'Protection hold subledger mismatch',
  billable_event_journal_mismatch: 'Billable event vs journal mismatch',
  settlement_missing_in_ledger: 'Settlement missing in ledger',
  settlement_amount_mismatch: 'Settlement amount mismatch',
  settlement_currency_mismatch: 'Settlement currency mismatch',
  duplicate_business_event: 'Duplicate business event',
  duplicate_refund: 'Over-refund / duplicate refund',
};

export const DUPLICATE_KIND_LABELS: Record<string, string> = {
  duplicate_business_event: 'Duplicate business event',
  duplicate_event_key_conflict: 'Event key conflict',
  duplicate_refund_attempt: 'Duplicate refund attempt',
  over_refund_detected: 'Over-refund detected',
  duplicate_charge_same_ref: 'Duplicate charge on same reference',
};

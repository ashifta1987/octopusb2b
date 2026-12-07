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

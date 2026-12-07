import { describe, expect, it } from 'vitest';
import {
  computeWalletBalanceBreakdown,
  hasManualOrTopupRecovery,
  isMandateExpired,
  isWithinMandateLimits,
  kindOf,
  sanitizeCsvCell,
  verifyStatementIntegrity,
} from '@/lib/core/wallet-helpers';
import { mapDbError } from '@/lib/format';

describe('PV2-B wallet management TS helpers', () => {
  it('classifies both hold: and hold_prot: ledger accounts under hold (never other)', () => {
    expect(kindOf('wallet:org-1:USD')).toBe('wallet');
    expect(kindOf('ar:org-1:USD')).toBe('receivable');
    expect(kindOf('hold:org-1:USD')).toBe('hold');
    expect(kindOf('hold_prot:org-1:USD')).toBe('hold');
    expect(kindOf('rev:dropship:USD')).toBe('other');
  });

  it('computes available, separate wallet/escrow reserved, and total balances', () => {
    const b = computeWalletBalanceBreakdown({
      availableMinor: 700,
      walletHoldsMinor: 200,
      escrowHoldsMinor: 150,
    });
    expect(b).toEqual({
      availableMinor: 700,
      walletHoldsMinor: 200,
      escrowHoldsMinor: 150,
      reservedMinor: 350,
      totalMinor: 1050,
    });
    expect(
      computeWalletBalanceBreakdown({ availableMinor: -50, walletHoldsMinor: 100, escrowHoldsMinor: 0 })
        .availableMinor,
    ).toBe(0);
  });

  it('validates statement equation: opening - debits + credits === closing', () => {
    expect(
      verifyStatementIntegrity({
        openingMinor: 1000,
        debitsMinor: 350,
        creditsMinor: 500,
        closingMinor: 1150,
      }),
    ).toBe(true);
    expect(
      verifyStatementIntegrity({
        openingMinor: 1000,
        debitsMinor: 350,
        creditsMinor: 500,
        closingMinor: 1149,
      }),
    ).toBe(false);
  });

  it('checks mandate expiry and optional spend limits (NULL = unlimited)', () => {
    const now = Date.parse('2026-12-07T00:00:00Z');
    expect(isMandateExpired(null, now)).toBe(false);
    expect(isMandateExpired('2026-12-08T00:00:00Z', now)).toBe(false);
    expect(isMandateExpired('2026-12-07T00:00:00Z', now)).toBe(true);
    expect(isMandateExpired('2026-12-06T00:00:00Z', now)).toBe(true);

    // NULL limits allow positive amounts; explicit limits enforce <= boundaries
    expect(
      isWithinMandateLimits({
        amountMinor: 500,
        perTransactionLimitMinor: null,
        periodLimitMinor: null,
        periodSpentMinor: 999999,
      }),
    ).toBe(true);
    expect(
      isWithinMandateLimits({
        amountMinor: 500,
        perTransactionLimitMinor: 500,
        periodLimitMinor: 1000,
        periodSpentMinor: 500,
      }),
    ).toBe(true);
    expect(
      isWithinMandateLimits({
        amountMinor: 501,
        perTransactionLimitMinor: 500,
        periodLimitMinor: 1000,
        periodSpentMinor: 0,
      }),
    ).toBe(false);
    expect(
      isWithinMandateLimits({
        amountMinor: 200,
        perTransactionLimitMinor: 500,
        periodLimitMinor: 1000,
        periodSpentMinor: 850,
      }),
    ).toBe(false);
  });

  it('neutralizes CSV formula injection in statement exports', () => {
    expect(sanitizeCsvCell('=CMD("calc")')).toBe(`"'=CMD(""calc"")"`);
    expect(sanitizeCsvCell('+SUM(A1)')).toBe(`"'+SUM(A1)"`);
    expect(sanitizeCsvCell('-100')).toBe(`"'-100"`);
    expect(sanitizeCsvCell('@evil')).toBe(`"'@evil"`);
    expect(sanitizeCsvCell(1234)).toBe('"1234"');
    expect(sanitizeCsvCell(null)).toBe('""');
  });

  it('verifies recovery options always include manual/topup choices without fallback', () => {
    expect(
      hasManualOrTopupRecovery([
        { method: 'wallet_topup', label: 'Top up', currency: 'USD', enabled: true },
        { method: 'bank_transfer', label: 'Bank', currency: 'USD', enabled: true },
      ]),
    ).toBe(true);
    expect(
      hasManualOrTopupRecovery([{ method: 'wallet_topup', label: 'Top up', currency: 'USD', enabled: false }]),
    ).toBe(false);
  });

  it('maps PV2 wallet error codes cleanly', () => {
    expect(mapDbError({ message: 'DEBITS_PAUSED: paused' })).toMatch(/temporarily paused/i);
    expect(mapDbError({ message: 'AUTOPAY_MANDATE_REQUIRED: none' })).toMatch(/auto-debit mandate/i);
    expect(mapDbError({ message: 'PRICE_VERSION_CONSENT_REQUIRED: changed' })).toMatch(/Renew your auto-debit consent/i);
    expect(mapDbError({ message: 'HOLD_EXPIRED: expired' })).toMatch(/expired/i);
    expect(mapDbError({ message: 'DUPLICATE_BUSINESS_EVENT: dup' })).toMatch(/already recorded/i);
  });
});

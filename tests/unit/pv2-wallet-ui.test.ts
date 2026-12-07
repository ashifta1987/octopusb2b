import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUTO_DEBIT_SERVICES,
  buildStatementFilterQuery,
  canDecideWalletAdjustment,
  formatWalletCsv,
  isServiceAutoDebitAvailable,
  mapWalletFundsResult,
  needsLegacyDropshipMandateConversion,
  parseOptionalLimitMinor,
  parsePositiveAmountMinor,
  walletDebitAllowedByControls,
} from '@/lib/core/wallet-helpers';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('PV2-UI2 wallet UI helpers & bug fixes', () => {
  it('getWalletFunds mapper never adds retired credit limits and clamps negative balances to 0 available', () => {
    expect(mapWalletFundsResult({ balance_minor: -500, credit_limit_minor: 0, available_minor: 0 })).toEqual({
      balance: -500,
      credit: 0,
      available: 0,
    });
    expect(mapWalletFundsResult({ balance_minor: 2500, credit_limit_minor: 99900, available_minor: 2500 })).toEqual({
      balance: 2500,
      credit: 0,
      available: 2500,
    });
    expect(mapWalletFundsResult({ balance_minor: -100 })).toEqual({
      balance: -100,
      credit: 0,
      available: 0,
    });
    expect(mapWalletFundsResult(null)).toEqual({
      balance: 0,
      credit: 0,
      available: 0,
    });
  });

  it('parses optional limits (empty = null = no limit) and positive amounts safely', () => {
    expect(parseOptionalLimitMinor('')).toEqual({ ok: true, minor: null });
    expect(parseOptionalLimitMinor('   ')).toEqual({ ok: true, minor: null });
    expect(parseOptionalLimitMinor('0')).toEqual({ ok: true, minor: 0 });
    expect(parseOptionalLimitMinor('1,250.50')).toEqual({ ok: true, minor: 125050 });
    expect(parseOptionalLimitMinor('-10').ok).toBe(false);
    expect(parseOptionalLimitMinor('12.345').ok).toBe(false);
    expect(parseOptionalLimitMinor('abc').ok).toBe(false);

    expect(parsePositiveAmountMinor('0').ok).toBe(false);
    expect(parsePositiveAmountMinor('').ok).toBe(false);
    expect(parsePositiveAmountMinor('42.75')).toEqual({ ok: true, minor: 4275 });
  });

  it('builds customer-safe sanitized CSV statements without internal fields', () => {
    const csv = formatWalletCsv({
      orgName: '=TestOrg',
      currency: 'CNY',
      from: '2026-11-01',
      to: '2026-12-07',
      entryType: 'all',
      summaryRows: [
        {
          currency: 'CNY',
          opening_balance_minor: 10000,
          debits_minor: 2500,
          credits_minor: 5000,
          closing_balance_minor: 12500,
          entry_count: 2,
        },
      ],
      rows: [
        {
          entry_id: 1,
          journal_id: 'j1',
          journal_number: 'JR-2026-0001',
          occurred_at: '2026-12-01T10:00:00Z',
          currency: 'CNY',
          entry_type: 'topup',
          debit_minor: 0,
          credit_minor: 5000,
          running_balance_minor: 15000,
          linked_document_number: 'RCT-W-2026-00001',
          linked_document_type: 'receipt',
          reference: 'W-REF-1',
          status: 'credited',
          reason: '+Topup note',
        },
      ],
    });
    expect(csv).toContain(`"'=TestOrg"`);
    expect(csv).toContain(`"'+Topup note"`);
    expect(csv).toContain('"CNY"');
    expect(csv).toContain('"RCT-W-2026-00001"');
    expect(csv).not.toMatch(/internal_cost|margin_bp|staff_note|supplier_id/i);
  });

  it('gates auto-debit services on both wallet_enabled and service enablement with zero prices', () => {
    expect(isServiceAutoDebitAvailable({ walletEnabled: false, serviceEnabled: true })).toBe(false);
    expect(isServiceAutoDebitAvailable({ walletEnabled: true, serviceEnabled: false })).toBe(false);
    expect(isServiceAutoDebitAvailable({ walletEnabled: true, serviceEnabled: true })).toBe(true);
    expect(AUTO_DEBIT_SERVICES.length).toBeGreaterThan(0);
    for (const s of AUTO_DEBIT_SERVICES) {
      expect(Object.keys(s)).not.toContain('price');
      expect(Object.keys(s)).not.toContain('amount_minor');
    }
  });

  it('enforces billing controls & maker-checker adjustment decision rules', () => {
    expect(walletDebitAllowedByControls({ newDebitsEnabled: false, walletEnabled: true })).toBe(false);
    expect(walletDebitAllowedByControls({ newDebitsEnabled: true, walletEnabled: false })).toBe(false);
    expect(walletDebitAllowedByControls({ newDebitsEnabled: true, walletEnabled: true })).toBe(true);

    expect(canDecideWalletAdjustment({ status: 'requested', requested_by: 'u1' }, 'u1', true)).toEqual({
      allowed: false,
      reason: 'Maker cannot approve their own adjustment (two-person rule).',
    });
    expect(canDecideWalletAdjustment({ status: 'requested', requested_by: 'u1' }, 'u2', true)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canDecideWalletAdjustment({ status: 'requested', requested_by: 'u1' }, 'u2', false).allowed).toBe(false);
    expect(canDecideWalletAdjustment({ status: 'executed', requested_by: 'u1' }, 'u2', true).allowed).toBe(false);
  });

  it('builds statement filter query parameters cleanly', () => {
    expect(buildStatementFilterQuery({ currency: 'CNY', from: '2026-11-01', to: '2026-12-01', type: 'refund' })).toBe(
      'currency=CNY&from=2026-11-01&to=2026-12-01&type=refund',
    );
    expect(buildStatementFilterQuery({ currency: 'all', type: 'all' })).toBe('');
  });

  it('verifies UI bug fixes and ODS T6/T9 safety contracts in source', () => {
    const orderPage = read('app/account/orders/[id]/page.tsx');
    expect(orderPage).toContain('onPayNowWalletAction={payFromWallet.bind(null, id)}');
    expect(orderPage).toContain('funds.available');

    const classicWallet = read('components/account/wallet-view.tsx');
    expect(classicWallet).toContain('loadCustomerWalletData');
    expect(classicWallet).not.toContain('my_wallet_summary');

    const odsLoader = read('app/ods/account/wallet/_lib/loaders.ts');
    expect(odsLoader).toContain('loadCustomerWalletData');
    expect(odsLoader).not.toContain('my_wallet_summary');

    const odsWalletView = read('app/ods/account/wallet/_components/wallet-view.tsx');
    const odsWalletControls = read('app/ods/account/wallet/_components/wallet-controls-ods.tsx');
    expect(odsWalletView).not.toMatch(/pay later/i);
    expect(odsWalletControls).not.toMatch(/pay later/i);

    const classicAdminWallet = read('app/admin/wallet/page.tsx');
    expect(classicAdminWallet).toContain('retired-credit-facility');
    expect(classicAdminWallet).toContain('StaffWalletPv2Client');

    // Legacy dropship auto_pay never bypasses wallet_mandates; 1-click UI conversion exists in Classic & ODS
    expect(needsLegacyDropshipMandateConversion({ legacyAutoPay: false, hasActiveDropshipMandate: false })).toBe(false);
    expect(needsLegacyDropshipMandateConversion({ legacyAutoPay: true, hasActiveDropshipMandate: true })).toBe(false);
    expect(needsLegacyDropshipMandateConversion({ legacyAutoPay: true, hasActiveDropshipMandate: false })).toBe(true);

    const walletLoader = read('lib/core/wallet-customer.ts');
    expect(walletLoader).toContain('dropship_order_settings');
    expect(walletLoader).toContain('legacyDropshipAutoPay');

    const classicWalletControls = read('components/account/wallet-controls-client.tsx');
    expect(classicWalletControls).toContain('convert-legacy-dropship-mandate-btn');
    expect(odsWalletControls).toContain('convert-legacy-dropship-mandate-btn');

    const dsProblemsActions = read('app/office/dropship/problems/actions.ts');
    expect(dsProblemsActions).toContain('payload.ok === false');
  });
});

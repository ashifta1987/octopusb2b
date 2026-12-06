import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), createAdminClient: vi.fn() }));

import {
  UAE_ENTITY,
  LEGACY_SZ_ENTITY_ID,
  computeUaeVat,
  formatCompanyEmailFooter,
  formatLegalCopyright,
  isUaeVatEntity,
} from '@/lib/company-entity';
import { accountFor, bankLines, type BankAccount } from '@/lib/bank-accounts';
import { documentTitleFor, renderDocumentHtml, type DocBundle } from '@/components/account/doc-html';
import { replaceEntityCopy, rewriteAboutBody } from '@/scripts/switch-to-uae-entity.mjs';

const SZ_ENTITY = {
  id: LEGACY_SZ_ENTITY_ID,
  code: 'SZ-OCTOPUS',
  legal_name: 'Shenzhen Octopus Trading Co., Ltd.',
  legal_name_cn: '深圳八爪鱼贸易有限公司',
  registration_no: null,
  tax_id: null,
  address: 'Shenzhen, Guangdong, China',
  registered_in: 'Shenzhen, Guangdong, China',
};

const UAE_ENT = {
  id: UAE_ENTITY.id,
  code: UAE_ENTITY.code,
  legal_name: UAE_ENTITY.legal_name,
  legal_name_ar: UAE_ENTITY.legal_name_ar,
  registration_no: UAE_ENTITY.licence,
  tax_id: UAE_ENTITY.trn,
  address: UAE_ENTITY.address,
  registered_in: UAE_ENTITY.registered_in,
  phone: UAE_ENTITY.phone,
  brand: UAE_ENTITY.trading_as,
  charges_vat: false,
};

const UAE_VAT_ENT = {
  ...UAE_ENT,
  charges_vat: true,
};

describe('UAE legal entity & VAT pure helpers', () => {
  it('identifies UAE VAT entities strictly (registered in Dubai/UAE, non-empty TRN, and charges_vat = true)', () => {
    expect(isUaeVatEntity(UAE_VAT_ENT)).toBe(true);
    expect(isUaeVatEntity(UAE_ENT)).toBe(false);
    expect(isUaeVatEntity({ ...UAE_ENT, charges_vat: undefined })).toBe(false);
    expect(isUaeVatEntity(SZ_ENTITY)).toBe(false);
    expect(isUaeVatEntity({ ...SZ_ENTITY, charges_vat: true })).toBe(false);
    expect(isUaeVatEntity({ code: 'HK-OCTOPUS', registered_in: 'Hong Kong', tax_id: '123', charges_vat: true })).toBe(false);
    expect(isUaeVatEntity({ code: 'AE-DRAFT', registered_in: 'Dubai, UAE', tax_id: null, charges_vat: true })).toBe(false);
  });

  it('computes 0% / no-VAT when charges_vat is false (free-zone default), and 5% UAE VAT for AE vs Zero-rated export when charges_vat is true', () => {
    // Free-zone default (charges_vat = false): TRN kept, zero VAT and no UAE VAT / Zero-rated label even for AE buyers
    expect(computeUaeVat({ entity: UAE_ENT, buyerCountry: 'AE', subtotalCents: 10000 })).toEqual({
      applies: false,
      vatRateBp: 0,
      vatCents: 0,
      totalCents: 10000,
      vatLabel: null,
    });
    expect(computeUaeVat({ entity: UAE_ENT, buyerCountry: 'GB', subtotalCents: 10000 })).toEqual({
      applies: false,
      vatRateBp: 0,
      vatCents: 0,
      totalCents: 10000,
      vatLabel: null,
    });

    // Opted-in (charges_vat = true): 5% for AE, Zero-rated export outside AE
    expect(computeUaeVat({ entity: UAE_VAT_ENT, buyerCountry: 'AE', subtotalCents: 10000 })).toEqual({
      applies: true,
      vatRateBp: 500,
      vatCents: 500,
      totalCents: 10500,
      vatLabel: 'UAE VAT (5%)',
    });
    // Half-up cent rounding: 199 * 5% = 9.95 -> 10 cents
    expect(computeUaeVat({ entity: UAE_VAT_ENT, buyerCountry: 'ae', subtotalCents: 199 })).toEqual({
      applies: true,
      vatRateBp: 500,
      vatCents: 10,
      totalCents: 209,
      vatLabel: 'UAE VAT (5%)',
    });
    // Outside UAE -> Zero-rated export (0%)
    for (const c of ['GB', 'US', 'DE', 'SA', null, '']) {
      expect(computeUaeVat({ entity: UAE_VAT_ENT, buyerCountry: c, subtotalCents: 10000 })).toEqual({
        applies: true,
        vatRateBp: 0,
        vatCents: 0,
        totalCents: 10000,
        vatLabel: 'Zero-rated export',
      });
    }
    // Non-UAE entity (legacy SZ) -> no UAE VAT even for AE buyers
    expect(computeUaeVat({ entity: SZ_ENTITY, buyerCountry: 'AE', subtotalCents: 10000 })).toEqual({
      applies: false,
      vatRateBp: 0,
      vatCents: 0,
      totalCents: 10000,
      vatLabel: null,
    });
  });

  it('formats standard legal copyright and email footer strings cleanly', () => {
    expect(formatLegalCopyright()).toBe('© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B');
    const footer = formatCompanyEmailFooter(UAE_ENT);
    expect(footer).toContain('Sanford Middle East DWC LLC (trading as Octopus B2B)');
    expect(footer).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(footer).toContain('TRN 100074493600003');
    expect(footer).toContain('Dubai Aviation City');
    expect(footer).toContain('+971 52 195 2552');
  });

  it('uses "Tax Invoice" / "Proforma Invoice" / "Tax Credit Note" only when VAT applies or document has vat_label, otherwise non-tax titles', () => {
    expect(documentTitleFor('commercial_invoice', UAE_VAT_ENT)).toBe('Tax Invoice');
    expect(documentTitleFor('proforma_invoice', UAE_VAT_ENT)).toBe('Proforma Invoice');
    expect(documentTitleFor('credit_note', UAE_VAT_ENT)).toBe('Tax Credit Note');
    expect(documentTitleFor('commercial_invoice', UAE_ENT)).toBe('Commercial invoice');
    expect(documentTitleFor('proforma_invoice', UAE_ENT)).toBe('Proforma invoice');
    expect(documentTitleFor('credit_note', UAE_ENT)).toBe('Credit note');
    expect(documentTitleFor('commercial_invoice', UAE_ENT, true)).toBe('Tax Invoice');
    expect(documentTitleFor('commercial_invoice', SZ_ENTITY, false)).toBe('Commercial invoice');
    expect(documentTitleFor('proforma_invoice', SZ_ENTITY, false)).toBe('Proforma invoice');
    expect(documentTitleFor('credit_note', SZ_ENTITY, false)).toBe('Credit note');
  });

  it('formats ADCB IBAN cleanly in bankLines and prefers matching entity in accountFor', () => {
    const adcb: BankAccount = {
      id: 'adcb',
      currency: 'USD',
      bank_name: 'Abu Dhabi Commercial Bank',
      account_holder: 'SANFORD MIDDLE EAST DWC LLC',
      account_number: '12187623920002',
      swift: 'ADCBAEAAXXX',
      routing_code: 'IBAN AE920030012187623920002',
      bank_address: '261 Khaled Bin Waleed Street, Dubai, UAE',
      intermediary: null,
      notes: null,
      active: true,
      legal_entity_id: UAE_ENTITY.id,
    };
    const legacyUsd: BankAccount = {
      ...adcb,
      id: 'sz-usd',
      bank_name: 'Legacy Bank',
      legal_entity_id: LEGACY_SZ_ENTITY_ID,
    };
    expect(bankLines(adcb)).toEqual([
      ['Account name', 'SANFORD MIDDLE EAST DWC LLC'],
      ['Bank', 'Abu Dhabi Commercial Bank'],
      ['Account number', '12187623920002'],
      ['IBAN', 'AE920030012187623920002'],
      ['SWIFT / BIC', 'ADCBAEAAXXX'],
      ['Bank address', '261 Khaled Bin Waleed Street, Dubai, UAE'],
      ['Currency', 'USD'],
    ]);
    expect(accountFor([legacyUsd, adcb], 'USD', UAE_ENTITY.id)?.id).toBe('adcb');
    expect(accountFor([legacyUsd, adcb], 'USD', LEGACY_SZ_ENTITY_ID)?.id).toBe('sz-usd');
  });

  it('renders UAE Tax Invoice HTML with Arabic name, TRN, Licence, ADCB IBAN and VAT breakdown', () => {
    const bundle: DocBundle = {
      doc: {
        id: '00000000-0000-4000-9100-000000000009',
        doc_type: 'commercial_invoice',
        number: 'OCT-SRC-2026-000099',
        subtotal_cents: 100000,
        vat_rate_bp: 500,
        vat_cents: 5000,
        vat_label: 'UAE VAT (5%)',
        amount_cents: 105000,
        paid_cents: 105000,
        legal_entity_id: UAE_ENTITY.id,
        currency: 'USD',
        status: 'paid',
        data: { title: 'Test Valve', qty: 100, unit_price_cents: 1000, shipping_cents: 0, incoterm: 'FOB' },
        created_at: '2026-11-29T10:00:00Z',
        order_id: null,
        org_id: 'org1',
      },
      org: { name: 'Dubai Buyer LLC', country: 'AE', city: 'Dubai' },
      order: null,
      company: UAE_VAT_ENT,
      kyc: null,
      rfq: null,
      quote: null,
      supplier: null,
      hsCode: null,
      bank: {
        id: 'adcb',
        currency: 'USD',
        bank_name: 'Abu Dhabi Commercial Bank',
        account_holder: 'SANFORD MIDDLE EAST DWC LLC',
        account_number: '12187623920002',
        swift: 'ADCBAEAAXXX',
        routing_code: 'IBAN AE920030012187623920002',
        bank_address: '261 Khaled Bin Waleed Street, Dubai, UAE',
        intermediary: null,
        notes: null,
        active: true,
      },
      settings: { deposit_pct: 30, claim_visible_days: 7, claim_hidden_days: 90, quote_validity_days: 30 },
    };

    const html = renderDocumentHtml(bundle, { origin: 'https://octopusb2b.com' });
    expect(html).toContain('Tax Invoice');
    expect(html).toContain('Sanford Middle East DWC LLC');
    expect(html).toContain('سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م');
    expect(html).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(html).toContain('TRN 100074493600003');
    expect(html).toContain('Abu Dhabi Commercial Bank');
    expect(html).toContain('AE920030012187623920002');
    expect(html).toContain('UAE VAT (5%)');
    expect(html).toContain('US$ 50.00');
    expect(html).toContain('US$ 1,050.00');
  });

  it('renders free-zone AE-SANFORD commercial invoice without Tax Invoice title or VAT lines when charges_vat is false', () => {
    const bundle: DocBundle = {
      doc: {
        id: '00000000-0000-4000-9100-000000000010',
        doc_type: 'commercial_invoice',
        number: 'OCT-SRC-2026-000100',
        subtotal_cents: 100000,
        vat_rate_bp: 0,
        vat_cents: 0,
        vat_label: null,
        amount_cents: 100000,
        paid_cents: 100000,
        legal_entity_id: UAE_ENTITY.id,
        currency: 'USD',
        status: 'paid',
        data: { title: 'Test Valve', qty: 100, unit_price_cents: 1000, shipping_cents: 0, incoterm: 'FOB' },
        created_at: '2026-12-06T10:00:00Z',
        order_id: null,
        org_id: 'org1',
      },
      org: { name: 'Dubai Buyer LLC', country: 'AE', city: 'Dubai' },
      order: null,
      company: UAE_ENT,
      kyc: null,
      rfq: null,
      quote: null,
      supplier: null,
      hsCode: null,
      bank: {
        id: 'adcb',
        currency: 'USD',
        bank_name: 'Abu Dhabi Commercial Bank',
        account_holder: 'SANFORD MIDDLE EAST DWC LLC',
        account_number: '12187623920002',
        swift: 'ADCBAEAAXXX',
        routing_code: 'IBAN AE920030012187623920002',
        bank_address: '261 Khaled Bin Waleed Street, Dubai, UAE',
        intermediary: null,
        notes: null,
        active: true,
      },
      settings: { deposit_pct: 30, claim_visible_days: 7, claim_hidden_days: 90, quote_validity_days: 30 },
    };

    const html = renderDocumentHtml(bundle, { origin: 'https://octopusb2b.com' });
    expect(html).toContain('<h1>Commercial invoice');
    expect(html).not.toContain('Tax Invoice');
    expect(html).not.toContain('UAE VAT');
    expect(html).not.toContain('Zero-rated export');
    expect(html).toContain('Sanford Middle East DWC LLC');
    expect(html).toContain('Tax ID 100074493600003');
    expect(html).toContain('Abu Dhabi Commercial Bank');
    expect(html).toContain('US$ 1,000.00');
  });

  it('keeps rewriteAboutBody and replaceEntityCopy idempotent without duplicating TRN or entity name', () => {
    const legacyAbout = 'Octopus B2B is operated by Shenzhen Octopus Trading Co., Ltd. We source factory-direct.';
    const once = rewriteAboutBody(legacyAbout);
    const twice = rewriteAboutBody(once);
    expect(once).toContain('Sanford Middle East DWC LLC');
    expect(once).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(once).toContain('TRN 100074493600003');
    expect(once).not.toContain('Shenzhen Octopus');
    expect(twice).toBe(once);
    expect(replaceEntityCopy('Copyright Shenzhen Octopus Trading Co. Ltd.')).toBe('Copyright Sanford Middle East DWC LLC');
  });
});

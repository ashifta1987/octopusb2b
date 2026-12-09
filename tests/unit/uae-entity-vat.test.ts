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
  tax_id: null,
  address: UAE_ENTITY.address,
  registered_in: UAE_ENTITY.registered_in,
  phone: UAE_ENTITY.phone,
  brand: UAE_ENTITY.trading_as,
};

describe('Issuing entity helpers · no VAT is ever charged', () => {
  it('no entity is treated as VAT-registered, whatever its jurisdiction or tax number', () => {
    // Octopus charges no VAT; billing is issued by the Hong Kong entity. Mirrors SQL is_uae_vat_entity()
    // after migration 345, which returns false for every entity.
    expect(isUaeVatEntity(UAE_ENT)).toBe(false);
    expect(isUaeVatEntity(SZ_ENTITY)).toBe(false);
    expect(isUaeVatEntity({ code: 'AE-SANFORD', registered_in: 'Dubai, UAE', tax_id: '100000000000003' })).toBe(false);
    expect(isUaeVatEntity({ code: 'HK-SANFORD', registered_in: 'Hong Kong SAR', tax_id: null })).toBe(false);
    expect(isUaeVatEntity(null)).toBe(false);
    expect(isUaeVatEntity(undefined)).toBe(false);
  });

  it('the seller tax number is no longer hardcoded anywhere in the entity constants', () => {
    // It lived here in plain text in a public repository; legal_entities.tax_id is the only source now.
    expect(Object.keys(UAE_ENTITY)).not.toContain('trn');
    expect(JSON.stringify(UAE_ENTITY)).not.toMatch(/\b1000\d{11}\b/);
  });

  it('computes no VAT for any entity, buyer country or amount', () => {
    const zero = (sub: number) => ({ applies: false, vatRateBp: 0, vatCents: 0, totalCents: sub, vatLabel: null });
    for (const country of ['AE', 'ae', 'GB', 'US', 'DE', 'SA', null, undefined, '']) {
      expect(computeUaeVat({ entity: UAE_ENT, buyerCountry: country, subtotalCents: 10000 })).toEqual(zero(10000));
      expect(computeUaeVat({ entity: SZ_ENTITY, buyerCountry: country, subtotalCents: 10000 })).toEqual(zero(10000));
    }
    // the subtotal passes through untouched, so no total ever gains a tax component
    expect(computeUaeVat({ entity: UAE_ENT, buyerCountry: 'AE', subtotalCents: 199 })).toEqual(zero(199));
    expect(computeUaeVat({ entity: UAE_ENT, buyerCountry: 'AE', subtotalCents: 0 })).toEqual(zero(0));
    expect(computeUaeVat({ entity: null, buyerCountry: 'AE', subtotalCents: 5000 })).toEqual(zero(5000));
  });

  it('formats standard legal copyright and email footer strings cleanly', () => {
    expect(formatLegalCopyright()).toBe('© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B');
    const footer = formatCompanyEmailFooter(UAE_ENT);
    expect(footer).toContain('Sanford Middle East DWC LLC (trading as Octopus B2B)');
    expect(footer).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(footer).not.toMatch(/TRN/);
    expect(footer).toContain('Dubai Aviation City');
    expect(footer).toContain('+971 52 195 2552');
  });

  it('never titles a document as a tax document now that no VAT is charged', () => {
    expect(documentTitleFor('commercial_invoice', UAE_ENT)).toBe('Commercial invoice');
    expect(documentTitleFor('proforma_invoice', UAE_ENT)).toBe('Proforma invoice');
    expect(documentTitleFor('credit_note', UAE_ENT)).toBe('Credit note');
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

  it('renders an invoice with no VAT line, no tax title and no tax number, even from stale VAT data', () => {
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

    // The bundle above deliberately carries stale VAT fields (vat_cents 5000, label "UAE VAT (5%)") to prove
    // the renderer ignores them: no tax line, no tax registration number and no "Tax Invoice" title can appear.
    const html = renderDocumentHtml(bundle, { origin: 'https://octopusb2b.com' });
    expect(html).toContain('Commercial invoice');
    expect(html).not.toContain('Tax Invoice');
    expect(html).toContain('Sanford Middle East DWC LLC');
    expect(html).toContain('سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م');
    expect(html).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(html).toContain('Abu Dhabi Commercial Bank');
    expect(html).toContain('AE920030012187623920002');
    // nothing VAT-shaped survives into the document
    expect(html).not.toMatch(/VAT/i);
    expect(html).not.toMatch(/\bTRN\b/);
    expect(html).not.toMatch(/\b1000\d{11}\b/);
    expect(html).not.toContain('Zero-rated');
  });

  it('keeps rewriteAboutBody and replaceEntityCopy idempotent, and keeps the tax number out of website copy', () => {
    const legacyAbout = 'Octopus B2B is operated by Shenzhen Octopus Trading Co., Ltd. We source factory-direct.';
    const once = rewriteAboutBody(legacyAbout);
    const twice = rewriteAboutBody(once);
    expect(once).toContain('Sanford Middle East DWC LLC');
    expect(once).toContain('Licence 1156, Dubai Aviation City Corporation');
    expect(once).not.toMatch(/TRN/);
    expect(once).not.toMatch(/\b1000\d{11}\b/);
    expect(once).not.toContain('Shenzhen Octopus');
    expect(twice).toBe(once);
    expect(replaceEntityCopy('Copyright Shenzhen Octopus Trading Co. Ltd.')).toBe('Copyright Sanford Middle East DWC LLC');
  });
});

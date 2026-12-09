import type { NextRequest } from 'next/server';
import { isStaging } from '@/lib/core/account';
import { LEGACY_SZ_ENTITY_ID, UAE_ENTITY } from '@/lib/company-entity';
import { renderDocumentHtml, type DocBundle } from '@/components/account/doc-html';
import type { BankAccount } from '@/lib/bank-accounts';

const KINDS = ['proforma-ae', 'tax-invoice-ae', 'tax-invoice-export', 'sz-legacy'] as const;
type PreviewKind = (typeof KINDS)[number];

const UAE_COMPANY: Record<string, unknown> = {
  code: UAE_ENTITY.code,
  legal_entity_code: UAE_ENTITY.code,
  legal_name: UAE_ENTITY.legal_name,
  legal_name_ar: UAE_ENTITY.legal_name_ar,
  legal_name_cn: null,
  registration_no: UAE_ENTITY.licence,
  tax_id: null,
  address: UAE_ENTITY.address,
  address_cn: null,
  registered_in: UAE_ENTITY.registered_in,
  phone: UAE_ENTITY.phone,
  email: UAE_ENTITY.email,
  website: UAE_ENTITY.website,
  brand: UAE_ENTITY.trading_as,
};

const SZ_COMPANY: Record<string, unknown> = {
  code: 'SZ-OCTOPUS',
  legal_entity_code: 'SZ-OCTOPUS',
  legal_name: 'Shenzhen Octopus Trading Co., Ltd.',
  legal_name_ar: null,
  legal_name_cn: '深圳八爪鱼贸易有限公司',
  registration_no: null,
  tax_id: null,
  address: 'Room 1204, Futian Logistics Tower, Shenzhen, Guangdong, China',
  address_cn: '中国广东省深圳市福田区物流大厦1204室',
  registered_in: 'Shenzhen, Guangdong, China',
  phone: '+86 755 0000 0000',
  email: UAE_ENTITY.email,
  website: UAE_ENTITY.website,
  brand: UAE_ENTITY.trading_as,
};

const ADCB_BANK: BankAccount = {
  id: '00000000-0000-4000-9000-000000000002',
  currency: 'USD',
  bank_name: 'Abu Dhabi Commercial Bank',
  account_holder: 'SANFORD MIDDLE EAST DWC LLC',
  account_number: '12187623920002',
  swift: 'ADCBAEAAXXX',
  routing_code: 'IBAN AE920030012187623920002',
  bank_address: '261 Khaled Bin Waleed Street, Dubai, UAE',
  intermediary: null,
  notes: 'Use your document number as the transfer reference.',
  active: true,
  legal_entity_id: UAE_ENTITY.id,
};

const LEGACY_HSBC_BANK: BankAccount = {
  id: '00000000-0000-4000-9000-000000000001',
  currency: 'USD',
  bank_name: 'HSBC Hong Kong (Legacy Historical)',
  account_holder: 'Shenzhen Octopus Trading Co., Ltd.',
  account_number: '123-456789-838',
  swift: 'HSBCHKHHHKH',
  routing_code: null,
  bank_address: '1 Queen’s Road Central, Hong Kong',
  intermediary: null,
  notes: 'Historical account for pre-switch documents only.',
  active: false,
  legal_entity_id: LEGACY_SZ_ENTITY_ID,
};

function buildBundle(kind: PreviewKind): DocBundle {
  const isSz = kind === 'sz-legacy';
  const isProforma = kind === 'proforma-ae';
  const isExport = kind === 'tax-invoice-export';
  // Octopus charges no VAT (migration 345), so every preview is net of tax: no rate, no amount, no label.
  // The 'tax-invoice-*' kind names are kept so existing /dev links keep working; none renders a tax line.
  const vatRateBp = 0;
  const subtotal = 1_000_000;
  const vatCents = 0;
  const total = subtotal + vatCents;
  const vatLabel: string | null = null;
  const docType = isProforma ? 'proforma_invoice' : 'commercial_invoice';
  const number =
    kind === 'proforma-ae'
      ? 'PF-2026-099101'
      : kind === 'tax-invoice-ae'
        ? 'OCT-SRC-2026-099102'
        : kind === 'tax-invoice-export'
          ? 'OCT-SRC-2026-099103'
          : 'OCT-SRC-2026-000042';

  const buyerOrg = isExport
    ? { id: 'org-gb', name: 'London Kitchen Co Ltd', country: 'GB', city: 'London', registration_no: 'UK-0987654' }
    : { id: 'org-ae', name: 'Anna Home Trading LLC', country: 'AE', city: 'Dubai', registration_no: 'DED-1048832' };

  return {
    doc: {
      id: '00000000-0000-4000-9100-000000000001',
      doc_type: docType,
      number,
      subtotal_cents: subtotal,
      vat_rate_bp: vatRateBp,
      vat_cents: vatCents,
      vat_label: vatLabel,
      amount_cents: total,
      paid_cents: isProforma ? 0 : total,
      legal_entity_id: isSz ? LEGACY_SZ_ENTITY_ID : UAE_ENTITY.id,
      currency: 'USD',
      status: isProforma ? 'awaiting_payment' : 'paid',
      data: {
        service: 'sourcing',
        title: 'Foldable pet crate (1,000 units)',
        qty: 1000,
        unit_price_cents: 950,
        shipping_cents: 50_000,
        deposit_pct: 30,
        deposit_cents: Math.round(total * 0.3),
        incoterm: 'FOB',
        vat_label: vatLabel,
        vat_rate_bp: vatRateBp,
        vat_cents: vatCents,
        vat_trn: null,
      },
      created_at: '2026-11-29T09:00:00Z',
      order_id: '00000000-0000-4000-9200-000000000001',
      org_id: buyerOrg.id,
    },
    org: buyerOrg,
    order: {
      id: '00000000-0000-4000-9200-000000000001',
      code: 'ORD-2026-0991',
      title: 'Foldable pet crate',
      quantity: 1000,
      unit_price_cents: 950,
      shipping_cents: 50_000,
      subtotal_cents: subtotal,
      vat_rate_bp: vatRateBp,
      vat_cents: vatCents,
      vat_label: vatLabel,
      total_cents: total,
      currency: 'USD',
      deposit_pct: 30,
      deposit_cents: Math.round(total * 0.3),
      paid_cents: isProforma ? 0 : total,
      incoterm: 'FOB',
      created_at: '2026-11-29T09:00:00Z',
    },
    company: isSz ? SZ_COMPANY : UAE_COMPANY,
    kyc: {
      company_name: buyerOrg.name,
      registration_no: buyerOrg.registration_no,
      address: isExport ? '14 Bishopsgate, London, United Kingdom' : 'Warehouse 4, Al Quoz 3, Dubai, UAE',
      contact_name: 'Anna K.',
      contact_email: 'anna@example.com',
      contact_phone: isExport ? '+44 20 7946 0000' : '+971 50 000 0000',
    },
    rfq: { code: 'RFQ-1042', unit: 'pcs', destination_country: buyerOrg.country, destination_city: buyerOrg.city },
    quote: { code: 'QT-1042', valid_until: '2026-12-29T00:00:00Z', lead_time_days: 25 },
    supplier: null,
    factory: { verified: true, country: 'CN', province: 'Zhejiang' },
    hsCode: '7323.99',
    bank: isSz ? LEGACY_HSBC_BANK : ADCB_BANK,
    settings: { deposit_pct: 30, claim_visible_days: 7, claim_hidden_days: 90, quote_validity_days: 30 },
    division: { code: 'SRC', name: 'Product Sourcing', logo_key: 'octopus-b2b' },
  };
}

/**
 * Staging-only HTML preview of renderDocumentHtml() across UAE proforma / UAE VAT invoice /
 * zero-rated export tax invoice / legacy Shenzhen invoice. Returns 404 outside staging.
 */
export async function GET(req: NextRequest) {
  if (!isStaging()) {
    return new Response('Not found', { status: 404 });
  }
  const raw = req.nextUrl.searchParams.get('kind');
  const kind: PreviewKind = KINDS.includes(raw as PreviewKind) ? (raw as PreviewKind) : 'proforma-ae';
  const html = renderDocumentHtml(buildBundle(kind), {
    origin: req.nextUrl.origin,
    print: req.nextUrl.searchParams.get('print') === '1',
  });
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}

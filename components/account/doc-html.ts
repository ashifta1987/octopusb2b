import 'server-only';
import { BANK_COLS, accountFor, bankLines, type BankAccount } from '@/lib/bank-accounts';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { factoryLabel, type FactoryInfo } from '@/lib/factory-label';
import { COUNTRY_NAMES, humanize, asCurrency, CURRENCY_PREFIX, type Currency } from '@/lib/format';
import { BRAND } from '@/lib/brand';
import { DIVISION_LOGOS } from '@/lib/divisions/shared';
import { isUaeVatEntity, type EntityLike } from '@/lib/company-entity';
import { NON_CONFORMITY_NOTICE, isDdpIncoterm, isOrderBlIncoterm } from '@/lib/orders/gates';

/**
 * Print-ready, self-contained HTML for customer documents (Invoice.png, QC reports, statements, credit notes).
 * Seller is resolved from the document's issuing legal_entity_id (never silently falling back to another entity's
 * Chinese legal name or address). UAE entity documents render "Tax Invoice" / "Proforma Invoice" / "Tax Credit Note",
 * TRN, Licence, Arabic legal name, ADCB bank details, and 5% UAE VAT vs 0% Zero-rated export, alongside principal-seller
 * inspection window, non-conformity, DDP shipment gate, and FOB/CIF ORDER Bill of Lading terms. Customer copies show
 * the factory only as "Verified factory · ..." (order_factory view); supplier codes appear on staff copies only.
 */

export const DOC_TITLE: Record<string, string> = {
  proforma_invoice: 'Proforma invoice',
  commercial_invoice: 'Commercial invoice',
  receipt: 'Receipt',
  confirmation: 'Order confirmation',
  statement: 'Statement',
  credit_note: 'Credit note',
  qc_report: 'QC report',
  purchase_order: 'Purchase order',
  remittance: 'Remittance',
};

export function documentTitleFor(docType: string, company?: EntityLike | null, hasVatLabel = false): string {
  if (isUaeVatEntity(company) || hasVatLabel) {
    if (docType === 'commercial_invoice') return 'Tax Invoice';
    if (docType === 'proforma_invoice') return 'Proforma Invoice';
    if (docType === 'credit_note') return 'Tax Credit Note';
  }
  return DOC_TITLE[docType] ?? humanize(docType);
}

export function esc(v: unknown): string {
  if (v == null) return '';
  return String(v).replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[c]!);
}

/** Minor units in the DOCUMENT's currency (SPEC §15.1): "US$ 190.00" / "CN¥ 1,368.00" (code-style prefix, never a bare ¥). */
function money(cents: unknown, currency: Currency): string {
  const n = Number(cents);
  if (cents == null || !Number.isFinite(n)) return '—';
  const v = n / 100;
  const num = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(v) < 1 && v !== 0 ? 3 : 2 }).format(Math.abs(v));
  return `${v < 0 ? '-' : ''}${CURRENCY_PREFIX[currency]} ${num}`;
}
const CURRENCY_NAME: Record<Currency, string> = { USD: 'US dollars (USD)', CNY: 'Chinese yuan (CNY)' };
function date(d: string | Date | null | undefined) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

type Row = Record<string, unknown>;
export type DocBundle = {
  doc: Row & {
    id: string;
    doc_type: string;
    number: string;
    amount_cents: number | null;
    subtotal_cents?: number | null;
    vat_rate_bp?: number | null;
    vat_cents?: number | null;
    vat_label?: string | null;
    legal_entity_id?: string | null;
    currency: string | null;
    status: string | null;
    data: Row | null;
    created_at: string;
    order_id: string | null;
    org_id: string | null;
    pdf_path?: string | null;
  };
  org: Row | null;
  order: Row | null;
  company: Row | null;
  kyc: Row | null;
  rfq: Row | null;
  quote: Row | null;
  /** Staff copies only — never loaded for customers. */
  supplier: { code: string; country: string | null } | null;
  /** Customer-safe factory label data (verified + country + province). */
  factory?: FactoryInfo | null;
  hsCode: string | null;
  /** principal company account in the document currency (company_bank_accounts) */
  bank: BankAccount | null;
  settings: {
    deposit_pct: number;
    claim_visible_days: number;
    claim_hidden_days: number;
    quote_validity_days: number;
    inspection_window_days?: number;
    claim_window_days?: number;
  };
  /** divisions step 5: the division that issued the document (name under the company name, logo) */
  division?: { code: string; name: string; logo_key: string } | null;
  /** credit notes: the invoice they credit */
  originalNumber?: string | null;
  /** itemised lines (service proformas / invoices issued with invoice_lines) */
  lines?: { description: string | null; qty: number | null; unit_cents: number | null; amount_cents: number | null }[];
};

/** Loads a document and its context with the user's RLS client. Returns null when not visible. */
export async function loadDocument(id: string, opts: { staff?: boolean } = {}): Promise<DocBundle | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const sb = await createClient();
  const { data: doc } = await sb
    .from('documents')
    .select(
      'id, org_id, doc_type, number, order_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, status, pdf_path, data, created_at, currency, division_id, legal_entity_id, original_document_id',
    )
    .eq('id', id)
    .maybeSingle();
  if (!doc) return null;

  const [orgR, orderR, companyR, entityR, kycR, settingsR] = await Promise.all([
    doc.org_id ? sb.from('organizations').select('id, name, country, city, registration_no, website').eq('id', doc.org_id).maybeSingle() : Promise.resolve({ data: null }),
    doc.order_id
      ? sb
          .from('orders')
          .select(
            'id, code, title, quantity, unit_price_cents, shipping_cents, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, currency, deposit_pct, deposit_cents, paid_cents, incoterm, rfq_id, quote_id, created_at, inspection_window_days, claim_window_days, inspection_issued_at, inspection_window_ends_at, accepted_for_payment, accepted_as_conforming',
          )
          .eq('id', doc.order_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    sb
      .from('company_profile')
      .select('legal_name, legal_name_cn, legal_name_ar, brand, address, address_cn, registered_in, registration_no, tax_id, contact_person, phone, whatsapp, email, website')
      .eq('id', 1)
      .maybeSingle(),
    doc.legal_entity_id
      ? sb
          .from('legal_entities')
          .select('id, code, legal_name, legal_name_cn, legal_name_ar, registration_no, tax_id, address, address_cn, registered_in, phone')
          .eq('id', doc.legal_entity_id as string)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    doc.org_id ? sb.from('kyc_submissions').select('company_name, registration_no, address, contact_name, contact_phone, contact_email').eq('org_id', doc.org_id).order('created_at', { ascending: false }).limit(1).maybeSingle() : Promise.resolve({ data: null }),
    sb.from('site_settings').select('key, value').in('key', ['deposit_pct', 'claim_visible_days', 'claim_hidden_days', 'quote_validity_days', 'orders.inspection_window_days', 'orders.claim_window_days']),
  ]);
  const rawCo = (companyR.data as Row | null) ?? null;
  const ent = (entityR.data as Row | null) ?? null;
  // Legal entity fields strictly come from ent when doc.legal_entity_id is set so Shenzhen CN strings never leak onto UAE docs (or vice versa)
  const mergedCompany: Row | null = ent
    ? {
        brand: rawCo?.brand ?? 'Octopus B2B',
        contact_person: rawCo?.contact_person ?? null,
        whatsapp: rawCo?.whatsapp ?? null,
        email: rawCo?.email ?? null,
        website: rawCo?.website ?? null,
        legal_name: ent.legal_name,
        legal_name_cn: ent.legal_name_cn ?? null,
        legal_name_ar: ent.legal_name_ar ?? null,
        registration_no: ent.registration_no ?? null,
        tax_id: ent.tax_id ?? null,
        address: ent.address ?? null,
        address_cn: ent.address_cn ?? null,
        registered_in: ent.registered_in ?? null,
        phone: ent.phone ?? rawCo?.phone ?? null,
        legal_entity_code: ent.code,
      }
    : rawCo;
  const order = (orderR.data as Row | null) ?? null;
  const s: Record<string, unknown> = {};
  ((settingsR.data ?? []) as Row[]).forEach((r) => (s[r.key as string] = r.value));

  let rfq: Row | null = null;
  let quote: Row | null = null;
  let supplier: DocBundle['supplier'] = null;
  let factory: FactoryInfo | null = null;
  let hsCode: string | null = null;
  if (order) {
    const [rfqR, quoteR, supR] = await Promise.all([
      order.rfq_id ? sb.from('rfqs').select('code, product_id, unit, destination_country, destination_city').eq('id', order.rfq_id as string).maybeSingle() : Promise.resolve({ data: null }),
      order.quote_id ? sb.from('quotes').select('code, valid_until, lead_time_days').eq('id', order.quote_id as string).maybeSingle() : Promise.resolve({ data: null }),
      sb.from('order_factory').select('verified, country, province').eq('order_id', order.id as string).maybeSingle(),
    ]);
    rfq = (rfqR.data as Row | null) ?? null;
    quote = (quoteR.data as Row | null) ?? null;
    factory = (supR.data as FactoryInfo | null) ?? null;
    if (opts.staff) {
      const admin = createAdminClient();
      const { data: o } = await admin.from('orders').select('supplier_id').eq('id', order.id as string).maybeSingle();
      if (o?.supplier_id) {
        const { data: sp } = await admin.from('suppliers').select('code, country').eq('id', o.supplier_id as string).maybeSingle();
        supplier = (sp as DocBundle['supplier']) ?? null;
      }
    }
    if (rfq?.product_id) {
      const { data: p } = await sb.from('products').select('hs_code').eq('id', rfq.product_id as string).maybeSingle();
      hsCode = (p?.hs_code as string | null) ?? null;
    }
  }

  const [divR, origR, linesR, banksR] = await Promise.all([
    doc.division_id ? sb.from('divisions').select('code, name, logo_key').eq('id', doc.division_id as string).maybeSingle() : Promise.resolve({ data: null }),
    doc.original_document_id ? sb.from('documents').select('number').eq('id', doc.original_document_id as string).maybeSingle() : Promise.resolve({ data: null }),
    sb.from('invoice_lines').select('description, qty, unit_cents, amount_cents, created_at').eq('document_id', doc.id as string).order('created_at'),
    sb.from('company_bank_accounts').select(BANK_COLS).eq('active', true),
  ]);

  return {
    division: (divR.data as DocBundle['division']) ?? null,
    lines: ((linesR.data ?? []) as DocBundle['lines']) ?? [],
    originalNumber: ((origR.data as { number?: string } | null)?.number as string | undefined) ?? ((doc.data as Row | null)?.original_invoice as string | undefined) ?? null,
    doc: doc as DocBundle['doc'],
    org: (orgR.data as Row | null) ?? null,
    order,
    company: mergedCompany,
    kyc: (kycR.data as Row | null) ?? null,
    rfq,
    quote,
    supplier,
    factory,
    hsCode,
    bank: accountFor(
      (banksR.data ?? []) as BankAccount[],
      (doc.currency as string | null) ?? (order?.currency as string | undefined),
      (doc.legal_entity_id as string | null) ?? null,
    ),
    settings: {
      deposit_pct: num(s.deposit_pct) ?? 30,
      claim_visible_days: num(s.claim_visible_days) ?? 7,
      claim_hidden_days: num(s.claim_hidden_days) ?? 30,
      quote_validity_days: num(s.quote_validity_days) ?? 30,
      inspection_window_days: num(s['orders.inspection_window_days']) ?? 7,
      claim_window_days: num(s['orders.claim_window_days']) ?? 30,
    },
  };
}

const STATUS_TEXT: Record<string, string> = {
  awaiting_payment: 'Awaiting payment',
  paid: 'Paid',
  issued: 'Issued',
  draft: 'Draft',
  cancelled: 'Cancelled',
  void: 'Void',
  part_paid: 'Part paid',
  invoiced: 'Paid · invoiced',
};

export function renderDocumentHtml(b: DocBundle, opts: { origin: string; print?: boolean; showSupplier?: boolean }): string {
  const { doc, org, order, company: co, kyc, rfq, quote, supplier, settings } = b;
  const d: Row = doc.data ?? {};
  const type = doc.doc_type;
  const vatCents = num(doc.vat_cents) ?? num(d.vat_cents) ?? num(order?.vat_cents) ?? 0;
  // Held at null: Octopus charges no VAT, so no stored label may reach the document title ("Tax Invoice"),
  // the tax row or the terms. This is upstream of displayVatLabel and isUaeDoc on purpose — it is the single
  // point that keeps every VAT path off a document, including for any row written before migration 345.
  const vatLabelRaw: string | null = null;
  const isUaeDoc = isUaeVatEntity(co as EntityLike | null) || Boolean(vatLabelRaw) || Boolean(d.vat_trn);
  const title = documentTitleFor(type, co as EntityLike | null, Boolean(vatLabelRaw));
  const isInvoice = type === 'proforma_invoice' || type === 'commercial_invoice';
  const legal = esc(co?.legal_name ?? 'Sanford Middle East DWC LLC');
  const website = String(co?.website ?? 'octopusb2b.com').replace(/^https?:\/\//, '');
  const cur = asCurrency((doc.currency as string | null) ?? (d.currency as string | undefined) ?? (order?.currency as string | undefined));
  const m = (cents: unknown) => money(cents, cur);

  // Line item values & VAT breakdown
  const qty = num(d.qty) ?? num(order?.quantity);
  const unitPrice = num(d.unit_price_cents) ?? num(order?.unit_price_cents);
  const shipping = num(d.shipping_cents) ?? num(order?.shipping_cents) ?? 0;
  const itemTitle = (d.title as string) ?? (order?.title as string) ?? title;
  const unit = (d.unit as string) ?? (rfq?.unit as string) ?? 'pcs';
  const incoterm = (d.incoterm as string) ?? (order?.incoterm as string) ?? null;
  const lines = b.lines ?? [];
  const lineSum = lines.length ? lines.reduce((a, l) => a + Number(l.amount_cents ?? 0), 0) : null;
  const total = num(doc.amount_cents) ?? (lineSum != null ? lineSum : qty != null && unitPrice != null ? qty * unitPrice + shipping + vatCents : null) ?? num(order?.total_cents);
  const netSubtotal =
    num(doc.subtotal_cents) ??
    num(d.subtotal_cents) ??
    num(order?.subtotal_cents) ??
    (total != null ? Math.max(0, total - vatCents) : qty != null && unitPrice != null ? qty * unitPrice + shipping : null);
  const itemRowSubtotal = qty != null && unitPrice != null ? qty * unitPrice : netSubtotal;
  const hasExplicitVatLineInLines = lines.some((l) => /^UAE VAT/i.test(l.description ?? ''));
  // Octopus charges no VAT: billing is issued by the Hong Kong entity, which has none, and
  // compute_uae_vat() returns zero with a null label for every entity and buyer (migration 345). Holding this
  // at null makes every VAT branch below — the tax row, the credit-note tax treatment, the "(excl. VAT)"
  // subtotal label and the item-line VAT row — take its no-VAT path, so no document shows a tax line or a tax
  // registration number. There is no VAT data to display: all five document tables hold zero such rows.
  const displayVatLabel: string | null = null;

  const depPct = num(d.deposit_pct) ?? num(order?.deposit_pct) ?? settings.deposit_pct;
  const depCents = num(d.deposit_cents) ?? num(order?.deposit_cents) ?? (total != null ? Math.round((total * depPct) / 100) : null);
  const paid = num((doc as Row).paid_cents) ?? num(d.paid_cents) ?? num(order?.paid_cents);
  const balance = num(d.balance_cents) ?? (total != null && paid != null ? Math.max(0, total - paid) : null);
  const leadDays = num(d.lead_time_days) ?? num(quote?.lead_time_days);
  const quoteCode = (d.quote as string) ?? (quote?.code as string) ?? null;
  const rfqCode = (d.rfq as string) ?? (rfq?.code as string) ?? null;
  const inspDays = num(d.inspection_window_days) ?? num(order?.inspection_window_days) ?? settings.inspection_window_days ?? 7;
  const claimDays = num(order?.claim_window_days) ?? settings.claim_window_days ?? settings.claim_hidden_days ?? 30;
  const validUntil = quote?.valid_until
    ? (quote.valid_until as string)
    : new Date(new Date(doc.created_at).getTime() + settings.quote_validity_days * 86400_000).toISOString();

  /* ── meta strip ── */
  const meta: [string, string, boolean?][] = [['Issue date', date(doc.created_at)]];
  if (type === 'proforma_invoice') meta.push(['Valid until', date(validUntil)]);
  if (quoteCode || rfqCode) meta.push(['Quotation / RFQ', [quoteCode, rfqCode].filter(Boolean).map(esc).join(' · '), true]);
  if (type === 'receipt') {
    meta.push(['Method', esc(humanize((d.method as string) ?? '—'))]);
    if (d.reference) meta.push(['Reference', esc(d.reference), true]);
  }
  if (type === 'credit_note' && b.originalNumber) meta.push(['Credits invoice', esc(b.originalNumber), true]);
  if (type === 'commercial_invoice' && d.from_proforma) meta.push(['For proforma', esc(d.from_proforma), true]);
  if (type === 'statement') {
    if (d.period_from && d.period_to) {
      meta.push(['Statement period', `${date(d.period_from as string)} – ${date(d.period_to as string)}`]);
    }
    const entCode = (co?.legal_entity_code as string | undefined) ?? (d.legal_entity_code as string | undefined);
    if (entCode) meta.push(['Legal entity', esc(entCode), true]);
  }
  if (order?.code) meta.push(['Order', esc(order.code), true]);

  /* ── bill to ── */
  const billName = esc((kyc?.company_name as string) || (org?.name as string) || '—');
  const addr = [kyc?.address, [org?.city, org?.country ? COUNTRY_NAMES[org.country as string] ?? org.country : null].filter(Boolean).join(', ')].filter((x) => x && String(x).trim());
  const reg = (kyc?.registration_no as string) || (org?.registration_no as string) || null;
  const contact = [kyc?.contact_name, kyc?.contact_email, kyc?.contact_phone].filter(Boolean).map(esc).join(' · ');

  const destination = [rfq?.destination_city, rfq?.destination_country ? COUNTRY_NAMES[rfq.destination_country as string] ?? rfq.destination_country : null].filter(Boolean).join(', ');
  const isF = incoterm ? /^(FOB|FCA|EXW|FAS)(\s|$)/i.test(incoterm.trim()) : false;

  /* ── body sections ── */
  let main = '';
  const showSingleVatLineInItems = !hasExplicitVatLineInLines && !lines.length && displayVatLabel && (isInvoice || type === 'confirmation');
  if (type === 'qc_report') {
    const qcRes = humanize((d.result as string) ?? 'pass');
    const qcSummary = (d.summary as string) ?? '';
    const fileName = (d.file_name as string) ?? '';
    const endIso = (d.inspection_window_ends_at as string) ?? (order?.inspection_window_ends_at as string) ?? null;
    main += `
    <div class="box">
      <div class="lbl">Quality check &amp; inspection findings</div>
      <div class="kv"><b>Outcome:</b> ${esc(qcRes)}</div>
      ${order ? `<div class="kv"><b>Product:</b> ${esc(order.title)} (${qty != null ? esc(new Intl.NumberFormat('en-US').format(qty)) : '—'} ${esc(unit)})</div>` : ''}
      ${opts.showSupplier && supplier ? `<div class="kv"><b>Supplier:</b> <span class="mono">${esc(supplier.code)}</span>${supplier.country ? ` · ${esc(supplier.country)}` : ''}</div>` : b.factory ? `<div class="kv"><b>Factory:</b> ${esc(factoryLabel(b.factory))}</div>` : ''}
      ${endIso ? `<div class="kv"><b>Inspection window ends:</b> ${esc(date(endIso))} (${esc(inspDays)} calendar days)</div>` : ''}
      ${fileName ? `<div class="kv"><b>Attached report file:</b> <span class="mono">${esc(fileName)}</span></div>` : ''}
      ${qcSummary ? `<div class="kv" style="margin-top:8px;white-space:pre-wrap">${esc(qcSummary)}</div>` : ''}
    </div>`;
  } else if (isInvoice || type === 'confirmation' || (qty != null && unitPrice != null)) {
    main += `
    <table class="items">
      <thead><tr><th style="width:28px">#</th><th>Description</th><th>HS code</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount (${cur})</th></tr></thead>
      <tbody>
        ${lines.length
          ? lines
              .map(
                (l, i) => `<tr>
          <td class="mono">${i + 1}</td>
          <td><b>${esc(l.description ?? itemTitle)}</b>${i === 0 && rfqCode ? `<div class="sub">${esc(rfqCode)}</div>` : ''}</td>
          <td class="mono">${/^UAE VAT/i.test(l.description ?? '') ? '—' : esc(b.hsCode ?? '—')}</td>
          <td class="r mono">${l.qty != null ? esc(new Intl.NumberFormat('en-US').format(Number(l.qty))) : '—'}</td>
          <td class="r mono">${m(l.unit_cents)}</td>
          <td class="r mono"><b>${m(l.amount_cents)}</b></td>
        </tr>`,
              )
              .join('')
          : `<tr>
          <td class="mono">1</td>
          <td><b>${esc(itemTitle)}</b>${opts.showSupplier && supplier ? `<div class="sub">Supplier ${esc(supplier.code)}${supplier.country ? ` · ${esc(supplier.country)}` : ''}${rfqCode ? ` · ${esc(rfqCode)}` : ''}</div>` : b.factory || rfqCode ? `<div class="sub">${[b.factory ? esc(factoryLabel(b.factory)) : '', rfqCode ? esc(rfqCode) : ''].filter(Boolean).join(' · ')}</div>` : ''}</td>
          <td class="mono">${esc(b.hsCode ?? '—')}</td>
          <td class="r mono">${qty != null ? esc(new Intl.NumberFormat('en-US').format(qty)) : '—'}<div class="sub">${esc(unit)}</div></td>
          <td class="r mono">${m(unitPrice)}</td>
          <td class="r mono"><b>${m(itemRowSubtotal)}</b></td>
        </tr>${
          showSingleVatLineInItems
            ? `<tr data-testid="vat-item-row">
          <td class="mono">2</td>
          <td><b>${esc(displayVatLabel)}</b><div class="sub">${vatCents > 0 ? 'UAE standard rate (5%)' : 'Supply outside the UAE (0% VAT)'}</div></td>
          <td class="mono">—</td>
          <td class="r mono">1</td>
          <td class="r mono">${m(vatCents)}</td>
          <td class="r mono"><b>${m(vatCents)}</b></td>
        </tr>`
            : ''
        }`}
      </tbody>
    </table>`;
  }

  if (type === 'receipt') {
    main += `
    <div class="box receipt">
      <div class="lbl">Payment received</div>
      <div class="big">${m(doc.amount_cents)}</div>
      <div class="kv"><b>Purpose:</b> ${esc(humanize((d.purpose as string) ?? 'payment'))}</div>
      <div class="kv"><b>Method:</b> ${esc(humanize((d.method as string) ?? '—'))}</div>
      ${d.reference ? `<div class="kv"><b>Reference:</b> <span class="mono">${esc(d.reference)}</span></div>` : ''}
      ${order ? `<div class="kv"><b>Order:</b> <span class="mono">${esc(order.code)}</span> · ${esc(order.title)} · order total ${m(order.total_cents)} · paid to date ${m(order.paid_cents)}</div>` : ''}
    </div>`;
  } else if (type === 'credit_note') {
    main += `
    <div class="box receipt">
      <div class="lbl">Credit issued</div>
      <div class="big">${m(doc.amount_cents)}</div>
      ${d.reason ? `<div class="kv"><b>Reason:</b> ${esc(d.reason)}</div>` : ''}
      ${order ? `<div class="kv"><b>Order:</b> <span class="mono">${esc(order.code)}</span> · ${esc(order.title)}</div>` : ''}
      ${displayVatLabel ? `<div class="kv" data-testid="credit-vat-line"><b>Tax treatment:</b> ${esc(displayVatLabel)} (${m(vatCents)}) · Net ${m(netSubtotal)}</div>` : ''}
      <div class="kv">Credited to your Octopus wallet / account balance.</div>
    </div>`;
  } else if (type === 'statement' && lines.length > 0) {
    main += `
    <table class="items" data-testid="statement-lines">
      <thead><tr><th style="width:28px">#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit amount</th><th class="r">Amount (${cur})</th></tr></thead>
      <tbody>
        ${lines
          .map(
            (l, i) => `<tr>
          <td class="mono">${i + 1}</td>
          <td><b>${esc(l.description ?? itemTitle)}</b></td>
          <td class="r mono">${l.qty != null ? esc(new Intl.NumberFormat('en-US').format(Number(l.qty))) : '—'}</td>
          <td class="r mono">${m(l.unit_cents)}</td>
          <td class="r mono"><b>${m(l.amount_cents)}</b></td>
        </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
  } else if (type !== 'qc_report' && !isInvoice && type !== 'confirmation' && !(qty != null && unitPrice != null)) {
    const rows = Object.entries(d).filter(([, v]) => v != null && typeof v !== 'object');
    main += `
    <table class="items"><thead><tr><th>Field</th><th class="r">Value</th></tr></thead><tbody>
      ${rows.length ? rows.map(([k, v]) => `<tr><td>${esc(humanize(k))}</td><td class="r">${/_cents$/.test(k) ? m(v) : esc(v)}</td></tr>`).join('') : '<tr><td colspan="2">No additional details.</td></tr>'}
    </tbody></table>`;
  }

  /* payment schedule + totals */
  let schedule = '';
  if (type === 'proforma_invoice' || type === 'confirmation') {
    const bal = total != null && depCents != null ? total - depCents : null;
    schedule = `
      <div class="lbl">Payment schedule</div>
      <div class="row"><span>${esc(depPct)}% deposit on order confirmation</span><b class="mono">${m(depCents)}</b></div>
      <div class="row"><span>${esc(100 - depPct)}% balance after ${esc(inspDays)}-day QC inspection window</span><b class="mono">${m(bal)}</b></div>`;
  } else if (type === 'commercial_invoice') {
    schedule = `
      <div class="lbl">Payment status</div>
      <div class="row"><span>Paid to date</span><b class="mono">${m(paid)}</b></div>
      <div class="row"><span>Balance due (${isDdpIncoterm(incoterm) ? 'before DDP shipment' : isOrderBlIncoterm(incoterm) ? 'before BL release' : 'before despatch'})</span><b class="mono">${m(balance)}</b></div>`;
  }
  const payBox = schedule
    ? `<div class="box pay" data-testid="doc-pay-box">${schedule}
        <div class="lbl" style="margin-top:14px">Pay to</div>
        ${b.bank ? bankLines(b.bank).map(([k, v]) => `<div class="kv"><b>${esc(k)}:</b> <span${/number|IBAN|SWIFT|code/i.test(k) ? ' class="mono"' : ''}>${esc(v)}</span></div>`).join('') + (b.bank.notes ? `<div class="kv">${esc(b.bank.notes)}</div>` : '') : `<div class="kv">${legal}</div>`}
        <div class="kv">Reference: <b class="mono">${esc(doc.number)}</b> · or pay from your Octopus wallet</div>
      </div>`
    : '<div></div>';

  const vatRowHtml = displayVatLabel
    ? `<div class="row" data-testid="doc-vat-row"><span>${esc(displayVatLabel)}</span><span class="mono">${m(vatCents)}</span></div>`
    : '';

  const totalsBox =
    isInvoice || type === 'confirmation'
      ? `<div class="totals" data-testid="doc-totals">
        <div class="row"><span>Subtotal${displayVatLabel ? ' (excl. VAT)' : ''}</span><span class="mono" data-testid="doc-subtotal">${m(itemRowSubtotal)}</span></div>
        ${lines.length === 0 ? `<div class="row"><span>Freight</span><span class="mono">${shipping > 0 ? m(shipping) : `Excluded${incoterm ? ` (${esc(incoterm)})` : ''}`}</span></div>` : ''}
        <div class="row"><span>Duties &amp; import taxes</span><span class="mono">${isF || !incoterm ? `Buyer${incoterm ? ` (${esc(incoterm)})` : ''}` : esc(incoterm)}</span></div>
        ${vatRowHtml}
        <div class="grand"><span class="lbl" style="color:#fff">Total ${cur}</span><span class="amt" data-testid="doc-total">${m(total)}</span></div>
      </div>`
      : type === 'statement'
        ? `<div class="totals" data-testid="doc-totals">
          <div class="row"><span>Total charges</span><span class="mono">${m(doc.amount_cents)}</span></div>
          <div class="row"><span>Paid (Wallet / settled)</span><span class="mono">${m(num((doc as Row).paid_cents) ?? num(d.paid_cents) ?? 0)}</span></div>
          <div class="grand"><span class="lbl" style="color:#fff">Balance due ${cur}</span><span class="amt" data-testid="doc-total">${m(num(d.unpaid_cents) ?? Math.max(0, Number(doc.amount_cents ?? 0) - Number((doc as Row).paid_cents ?? d.paid_cents ?? 0)))}</span></div>
        </div>`
        : type === 'credit_note'
          ? `<div class="totals" data-testid="doc-totals">
          ${displayVatLabel ? `<div class="row"><span>Subtotal (excl. VAT)</span><span class="mono">${m(netSubtotal)}</span></div>${vatRowHtml}` : ''}
          <div class="grand"><span class="lbl" style="color:#fff">Credit ${cur}</span><span class="amt" data-testid="doc-total">${m(doc.amount_cents)}</span></div>
        </div>`
          : `<div class="totals" data-testid="doc-totals"><div class="grand"><span class="lbl" style="color:#fff">${type === 'receipt' ? 'Received' : 'Amount'} ${cur}</span><span class="amt" data-testid="doc-total">${m(doc.amount_cents)}</span></div></div>`;

  const showTotals =
    type !== 'qc_report' &&
    !(type !== 'receipt' && type !== 'credit_note' && !isInvoice && type !== 'confirmation' && doc.amount_cents == null);

  /* key terms */
  const terms: string[] = [];
  if (type === 'proforma_invoice') {
    terms.push(
      `PROFORMA – not a tax invoice. Prices in ${CURRENCY_NAME[cur]}; valid for ${settings.quote_validity_days} days from the issue date. The ${isUaeDoc ? 'Tax Invoice' : 'tax invoice'} is issued when the order is invoiced.`,
    );
  } else {
    terms.push(`All amounts in ${CURRENCY_NAME[cur]}. This document keeps the currency it was issued in.`);
  }
  if (isInvoice || type === 'confirmation') {
    terms.push(`${legal} sells as principal and is the seller of record.`);
    terms.push(`${depPct}% deposit on order confirmation, balance due after the ${inspDays}-day inspection window following the QC report. Raising a defect within the window pauses the due date until resolved. Bank charges at both ends are paid by the buyer.`);
    terms.push(esc(NON_CONFORMITY_NOTICE));
    terms.push('The order is binding only when Octopus B2B confirms it in writing; it can’t then be cancelled or amended without our written agreement.');
    if (incoterm) terms.push(`Delivery, duties and import taxes follow the Incoterm ${esc(incoterm)} (Incoterms 2020).`);
    if (isDdpIncoterm(incoterm)) {
      terms.push('DDP shipment gate: the full balance must clear before the shipment is booked or dispatched.');
    } else if (isOrderBlIncoterm(incoterm)) {
      terms.push(`${esc(incoterm)} document gate: shipment is issued under an ORDER Bill of Lading (consignee "To order"); BL release, telex release, and surrender remain blocked until the balance has cleared.`);
    }
  }
  // Dropship self-collect (FCA Octopus warehouse): the document carries its own terms (set by the database on issue)
  if (Array.isArray(d.terms_notes)) for (const n of d.terms_notes as unknown[]) if (typeof n === 'string' && n.trim()) terms.push(esc(n));
  // No VAT clause. Octopus charges no VAT — billing is issued by the Hong Kong entity, which has none — so
  // compute_uae_vat() returns a null label for every entity and buyer (migration 345) and no tax note belongs
  // on a document. Nothing here falls back to a hardcoded tax registration number.
  terms.push(`Post-delivery claim window: ${claimDays} days after delivery (visible shortage or transit damage within ${settings.claim_visible_days} days, hidden defects within ${Math.max(claimDays, settings.claim_hidden_days)} days).`);
  terms.push(`Full terms: ${esc(website)}/legal/terms`);

  const deliveryBox =
    isInvoice || type === 'confirmation'
      ? `<div class="box">
        <div class="lbl">Delivery terms</div>
        ${incoterm ? `<div class="kv"><b>Incoterm:</b> ${esc(incoterm)} (Incoterms 2020)</div>` : ''}
        ${destination ? `<div class="kv"><b>Ship to:</b> ${esc(destination)}</div>` : ''}
        ${leadDays != null ? `<div class="kv"><b>Lead time:</b> ${esc(leadDays)} days after deposit</div>` : ''}
        ${isF ? `<div class="kv"><b>Carrier:</b> buyer's forwarder (${esc(incoterm)})</div>` : '<div class="kv"><b>Carrier:</b> arranged by Octopus B2B</div>'}
      </div>`
      : `<div class="box">
        <div class="lbl">Details</div>
        <div class="kv"><b>Document:</b> ${esc(title)} <span class="mono">${esc(doc.number)}</span></div>
        ${order ? `<div class="kv"><b>Order:</b> <span class="mono">${esc(order.code)}</span></div>` : ''}
        <div class="kv"><b>Status:</b> ${esc(STATUS_TEXT[doc.status ?? ''] ?? humanize(doc.status ?? 'issued'))}</div>
      </div>`;

  const statusText =
    type === 'proforma_invoice' && doc.status === 'awaiting_payment'
      ? 'Accepted · awaiting deposit'
      : STATUS_TEXT[doc.status ?? ''] ?? humanize(doc.status ?? 'issued');
  const statusTone = doc.status === 'paid' ? 'ok' : doc.status === 'cancelled' || doc.status === 'void' ? 'bad' : doc.status === 'awaiting_payment' ? 'warn' : 'info';

  const phone = co?.phone ? esc(co.phone) : '';
  const wa = co?.whatsapp ? String(co.whatsapp).replace(/[^0-9]/g, '') : '';
  const generated = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const logoKey = (b.division?.logo_key ?? 'octopus-b2b') as keyof typeof DIVISION_LOGOS;
  const logoSrc = DIVISION_LOGOS[logoKey] ?? DIVISION_LOGOS['octopus-b2b'];
  const logoAlt = logoKey === 'octopus-dropship' ? 'Octopus Dropship' : String(co?.brand ?? 'Octopus B2B');
  const divisionLine = b.division ? `${String(co?.brand ?? 'Octopus B2B')} · ${b.division.name}` : null;

  const regText = co?.registration_no
    ? /^licence\b/i.test(String(co.registration_no))
      ? esc(co.registration_no)
      : `Reg. no. ${esc(co.registration_no)}`
    : '';
  const taxText = co?.tax_id
    ? isUaeDoc
      ? `<span data-testid="doc-trn">TRN ${esc(co.tax_id)}</span>`
      : `Tax ID ${esc(co.tax_id)}`
    : '';
  const regLine = [regText, taxText].filter(Boolean).join(' · ');

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} ${esc(doc.number)}</title>
<style>
@page{size:A4;margin:14mm 14mm 16mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html,body{margin:0;background:${BRAND.fill};color:${BRAND.black};font:400 12px/1.5 Figtree,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans Arabic","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
a{color:${BRAND.coralText};text-decoration:none}
.mono{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.page{width:210mm;min-height:297mm;margin:24px auto;background:#fff;padding:16mm 16mm 14mm;box-shadow:0 2px 16px rgba(17,19,60,.08)}
.toolbar{position:sticky;top:0;z-index:5;display:flex;justify-content:center;gap:10px;padding:10px;background:${BRAND.ink}}
.toolbar button,.toolbar a{font:600 13px/1 Figtree,system-ui,sans-serif;border-radius:8px;padding:10px 16px;border:1px solid #fff;cursor:pointer;background:#fff;color:${BRAND.ink}}
.toolbar .primary{background:${BRAND.coral};border-color:${BRAND.coral};color:#fff}
.head{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}
.logo{height:44px;width:auto;display:block}
.division{font-weight:600;color:${BRAND.coralText};font-size:12px;margin:-2px 0 8px}
.proforma{margin-top:10px;display:inline-block;border:1.5px solid ${BRAND.warn};color:${BRAND.warn};font-weight:700;font-size:12px;letter-spacing:.04em;padding:6px 10px;border-radius:8px}
h1{font:700 22px/1.2 Lexend,Figtree,system-ui,sans-serif;margin:20px 0 8px;text-transform:uppercase;letter-spacing:.01em}
h1 .num{color:${BRAND.coralText}}
.pill{display:inline-block;font-size:11px;font-weight:600;padding:4px 10px;border-radius:999px}
.pill.warn{background:${BRAND.warnBg};color:${BRAND.warn}}.pill.ok{background:${BRAND.okBg};color:${BRAND.ok}}.pill.bad{background:${BRAND.badBg};color:${BRAND.bad}}.pill.info{background:${BRAND.tint};color:${BRAND.coralText}}
.seller{font-size:11px;color:${BRAND.black}}.seller b{display:block;color:${BRAND.ink};font-size:12px;margin-bottom:6px}.seller p{margin:0 0 6px}
.meta{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;background:${BRAND.pearl};border-radius:10px;padding:14px 16px;margin:22px 0 16px}
.lbl{font:600 9.5px/1.2 Jost,"Futura PT",Futura,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:${BRAND.muted};margin-bottom:6px}
.meta .v{font-weight:600;font-size:12.5px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:18px}
.box{border:1px solid ${BRAND.line};border-radius:10px;padding:14px 16px}
.box .name{font-weight:700;font-size:13px;margin-bottom:4px}
.kv{margin:3px 0}
table.items{width:100%;border-collapse:collapse;margin-bottom:8px}
table.items th{font:600 9.5px/1.2 Jost,"Futura PT",Futura,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:${BRAND.muted};text-align:left;padding:8px 10px;border-bottom:1.5px solid ${BRAND.ink}}
table.items td{font-size:12px;padding:10px;border-bottom:1px solid ${BRAND.line};vertical-align:top}
.r{text-align:right!important}
.sub{color:${BRAND.muted};font-size:11px}
.bottom{display:grid;grid-template-columns:1.15fr 1fr;gap:20px;margin-top:16px;align-items:start}
.row{display:flex;justify-content:space-between;gap:12px;margin:5px 0}
.totals .row{color:${BRAND.black}}
.grand{display:flex;justify-content:space-between;align-items:center;background:${BRAND.ink};color:#fff;border-radius:10px;padding:14px 16px;margin-top:10px}
.grand .amt{font:700 20px/1 Lexend,Figtree,system-ui,sans-serif}
.receipt .big{font:700 26px/1.1 Lexend,Figtree,system-ui,sans-serif;margin:4px 0 10px}
.foot{display:grid;grid-template-columns:1.4fr 1fr;gap:24px;border-top:1px solid ${BRAND.line};margin-top:22px;padding-top:16px;align-items:end}
.terms h3{font-size:12px;color:${BRAND.coral};margin:0 0 6px}
.terms ul{margin:0;padding-left:16px;font-size:10.5px;color:${BRAND.black}}.terms li{margin:2px 0}
.sign{text-align:center;border-top:1px solid ${BRAND.ink};padding-top:8px}.sign b{display:block;font-size:12px}.sign span{font-size:10.5px;color:${BRAND.muted}}
.help{text-align:center;margin-top:22px;font-size:11px;color:${BRAND.black}}.help b{display:block;color:${BRAND.ink};margin-bottom:4px}
.gen{font:400 9.5px/1.4 Jost,"Futura PT",Futura,system-ui,sans-serif;color:${BRAND.muted};margin-top:4px}
@media print{html,body{background:#fff}.toolbar{display:none!important}.page{margin:0;width:auto;min-height:0;padding:0;box-shadow:none}.box,table.items,.bottom,.foot{break-inside:avoid}}
@media screen and (max-width:820px){.page{width:auto;margin:0;padding:20px}.head,.two,.bottom,.foot{grid-template-columns:1fr}.meta{grid-template-columns:1fr 1fr}}
</style>
</head>
<body>
<div class="toolbar" role="toolbar" aria-label="Document actions">
  <button type="button" class="primary" onclick="window.print()">Print / Save as PDF</button>
  <button type="button" onclick="if(history.length>1){history.back()}else{window.close()}">Close</button>
</div>
<main class="page">
  <header class="head">
    <div>
      <img class="logo" src="${esc(opts.origin)}${logoSrc}" alt="${esc(logoAlt)}" data-logo="${esc(b.division?.logo_key ?? 'octopus-b2b')}">
      <h1>${esc(title)} <span class="num">${esc(doc.number)}</span></h1>
      <span class="pill ${statusTone}">${esc(statusText)}</span>
      ${type === 'proforma_invoice' ? '<div class="proforma" data-testid="proforma-notice">PROFORMA – not a tax invoice</div>' : ''}
    </div>
    <div class="seller">
      <b>${legal}</b>
      ${divisionLine ? `<div class="division" data-testid="division-line">${esc(divisionLine)}</div>` : ''}
      ${co?.legal_name_ar ? `<p lang="ar" dir="rtl" data-testid="seller-legal-ar">${esc(co.legal_name_ar)}</p>` : ''}
      ${co?.legal_name_cn ? `<p lang="zh">${esc(co.legal_name_cn)}</p>` : ''}
      ${co?.address ? `<p>${esc(co.address)}</p>` : ''}
      ${co?.address_cn ? `<p lang="zh">${esc(co.address_cn)}</p>` : ''}
      ${regLine ? `<p data-testid="seller-reg">${regLine}</p>` : ''}
      <p>${[co?.contact_person, co?.phone, co?.email].filter(Boolean).map(esc).join(' · ')}</p>
    </div>
  </header>

  <section class="meta">
    ${meta.map(([k, v, mono]) => `<div><div class="lbl">${esc(k)}</div><div class="v${mono ? ' mono' : ''}">${v}</div></div>`).join('')}
  </section>

  <section class="two">
    <div class="box">
      <div class="lbl">Bill to</div>
      <div class="name">${billName}</div>
      ${addr.length ? `<div class="kv">${addr.map((x) => esc(x)).join(', ')}</div>` : ''}
      ${reg ? `<div class="kv">Reg. no. ${esc(reg)}</div>` : ''}
      ${contact ? `<div class="kv">${contact}</div>` : ''}
    </div>
    ${deliveryBox}
  </section>

  ${main}

  ${showTotals ? `<section class="bottom">${payBox}${totalsBox}</section>` : ''}

  <footer>
    <div class="foot">
      <div class="terms">
        <h3>Key terms</h3>
        <ul>${terms.map((t) => `<li>${t}</li>`).join('')}</ul>
      </div>
      <div class="sign"><b>Authorised signature</b><span>For ${legal}</span></div>
    </div>
    <div class="help">
      <b>Need help?</b>
      WhatsApp / phone ${wa ? `<a href="https://wa.me/${esc(wa)}">${phone}</a>` : phone}${co?.email ? ` · <a href="mailto:${esc(co.email)}">${esc(co.email)}</a>` : ''} · ${esc(website)}
      <div class="gen">Generated ${esc(generated)}${quoteCode ? ` from ${esc(quoteCode)}` : ''} · ${esc(doc.number)}</div>
    </div>
  </footer>
</main>
${opts.print ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.print()},300)});</script>' : ''}
</body></html>`;
}

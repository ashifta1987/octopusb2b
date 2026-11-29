import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), createAdminClient: vi.fn() }));
import {
  NON_CONFORMITY_NOTICE,
  blReleaseGateError,
  buildPaymentDocumentTimeline,
  ddpShipmentGateError,
  isBalanceCleared,
  isDdpIncoterm,
  isOrderBlIncoterm,
  validateOrderBl,
  type OrderGateSnapshot,
} from '@/lib/orders/gates';
import { dueNow } from '@/components/account/order-utils';
import { mapDbError } from '@/lib/format';
import { renderDocumentHtml, type DocBundle } from '@/components/account/doc-html';
import { orderMoves } from '@/app/ods/office/orders/_lib/order-core';

const makeSnapshot = (over: Partial<OrderGateSnapshot> = {}): OrderGateSnapshot => ({
  status: 'qc',
  incoterm: 'DDP',
  totalCents: 100_000,
  paidCents: 30_000,
  inspectionStatus: 'window_open',
  inspectionWindowDays: 7,
  inspectionIssuedAt: '2026-11-20T09:00:00Z',
  inspectionWindowEndsAt: '2026-11-27T09:00:00Z',
  inspectionPausedAt: null,
  inspectionRemainingSeconds: null,
  defectRaisedAt: null,
  defectSummary: null,
  defectResolvedAt: null,
  defectResolution: null,
  balanceDueAt: null,
  balanceClearedAt: null,
  acceptedForPayment: false,
  acceptedForPaymentAt: null,
  acceptedAsConforming: false,
  acceptedAsConformingAt: null,
  claimWindowDays: 30,
  claimWindowEndsAt: null,
  deliveredAt: null,
  qcDocNumber: 'QC-2026-0001-1',
  shipment: null,
  ...over,
});

const makeBundle = (docType: string, incoterm: string | null = 'FOB Shenzhen', data: Record<string, unknown> | null = null): DocBundle => ({
  doc: {
    id: '00000000-0000-4000-8000-000000000009',
    doc_type: docType,
    number: docType === 'proforma_invoice' ? 'PF-2026-0009' : docType === 'qc_report' ? 'QC-2026-0009-1' : 'OCT-SRC-2026-000009',
    amount_cents: 100_000,
    currency: 'USD',
    status: 'issued',
    data,
    created_at: '2026-11-20T00:00:00Z',
    order_id: 'o9',
    org_id: 'g9',
  },
  org: { name: 'Buyer Trading Co' },
  order: {
    id: 'o9',
    code: 'OCT-SRC-2026-0009',
    title: 'Stainless tumblers',
    quantity: 500,
    unit_price_cents: 200,
    shipping_cents: 0,
    total_cents: 100_000,
    currency: 'USD',
    deposit_pct: 30,
    deposit_cents: 30_000,
    paid_cents: 30_000,
    incoterm,
    created_at: '2026-11-20T00:00:00Z',
    inspection_window_days: 7,
    claim_window_days: 30,
  },
  company: { legal_name: 'Octopus Free Zone Entity Ltd.' },
  kyc: null,
  rfq: { code: 'RFQ-9' },
  quote: null,
  supplier: { code: 'SUP-9999', country: 'CN' },
  factory: { verified: true, country: 'CN', province: 'Guangdong' },
  hsCode: '7323.93',
  bank: null,
  settings: { deposit_pct: 30, claim_visible_days: 7, claim_hidden_days: 30, quote_validity_days: 14, inspection_window_days: 7, claim_window_days: 30 },
});

describe('lib/orders/gates · DDP, FOB/CIF Order BL & timeline rules', () => {
  it('identifies DDP vs FOB/CIF incoterms regardless of port suffix or casing', () => {
    expect(isDdpIncoterm('ddp dubai')).toBe(true);
    expect(isDdpIncoterm('FOB')).toBe(false);
    expect(isOrderBlIncoterm('FOB Shenzhen')).toBe(true);
    expect(isOrderBlIncoterm('cif jebel ali')).toBe(true);
    expect(isOrderBlIncoterm('DDP')).toBe(false);
  });

  it('enforces DDP balance clearance & open defect before booking/dispatch', () => {
    expect(ddpShipmentGateError({ incoterm: 'DDP', totalCents: 100_000, paidCents: 30_000 })).toMatch(/full balance payment/i);
    expect(ddpShipmentGateError({ incoterm: 'DDP', totalCents: 100_000, paidCents: 100_000, inspectionStatus: 'defect_raised' })).toMatch(/open inspection defect/i);
    expect(ddpShipmentGateError({ incoterm: 'DDP', totalCents: 100_000, paidCents: 100_000 })).toBeNull();
    expect(ddpShipmentGateError({ incoterm: 'FOB', totalCents: 100_000, paidCents: 30_000 })).toBeNull();
  });

  it('requires ORDER Bill of Lading ("To order", never buyer) on FOB and CIF', () => {
    expect(validateOrderBl({ incoterm: 'FOB', blType: 'straight', blConsignee: 'To order' })).toMatch(/ORDER Bill of Lading/i);
    expect(validateOrderBl({ incoterm: 'CIF', blType: 'seaway', blConsignee: 'To order' })).toMatch(/ORDER Bill of Lading/i);
    expect(validateOrderBl({ incoterm: 'FOB', blType: 'order', blConsignee: 'Acme Buyer LLC', buyerName: 'Acme Buyer LLC' })).toMatch(/must be "To order"/i);
    expect(validateOrderBl({ incoterm: 'CIF', blType: 'order', blConsignee: 'To order of Acme Buyer LLC', buyerName: 'Acme Buyer LLC' })).toMatch(/cannot name the buyer/i);
    expect(validateOrderBl({ incoterm: 'FOB', blType: 'order', blConsignee: 'To order', buyerName: 'Acme Buyer LLC' })).toBeNull();
  });

  it('blocks BL release, telex release, and surrender until balance clears and BL number is present', () => {
    expect(blReleaseGateError({ totalCents: 100_000, paidCents: 30_000, blNumber: 'BL-1', incoterm: 'FOB' })).toMatch(/blocked until the balance/i);
    expect(blReleaseGateError({ totalCents: 100_000, paidCents: 100_000, blNumber: '', incoterm: 'FOB' })).toMatch(/Bill of Lading number/i);
    expect(blReleaseGateError({ totalCents: 100_000, paidCents: 100_000, blNumber: 'BL-1', incoterm: 'FOB', blType: 'order', blConsignee: 'To order' })).toBeNull();
  });

  it('builds the 4-stage timeline cleanly for open window, defect pause, and held FOB BL', () => {
    const openSteps = buildPaymentDocumentTimeline(makeSnapshot(), (iso) => (iso ? iso.slice(0, 10) : '—'));
    expect(openSteps.map((s) => s.id)).toEqual(['inspection_report', 'inspection_window', 'balance_due', 'documents_released']);
    expect(openSteps[1].label).toContain('2026-11-27');

    const pausedSteps = buildPaymentDocumentTimeline(makeSnapshot({ inspectionStatus: 'defect_raised', defectRaisedAt: '2026-11-22T00:00:00Z', inspectionRemainingSeconds: 4 * 86400 }), (iso) => (iso ? iso.slice(0, 10) : '—'));
    expect(pausedSteps[1].state).toBe('paused');
    expect(pausedSteps[2].state).toBe('paused');

    const heldFobSteps = buildPaymentDocumentTimeline(makeSnapshot({ status: 'shipped', incoterm: 'FOB', shipment: { blType: 'order', blNumber: 'BL-7', blConsignee: 'To order', blReleaseState: 'held', blReleasedAt: null } }), (iso) => (iso ? iso.slice(0, 10) : '—'));
    expect(heldFobSteps[3].state).toBe('blocked');
    expect(heldFobSteps[3].detail).toContain('held');
  });

  it('allows buyer balance payment on unpaid FOB/CIF shipped/delivered orders via dueNow', () => {
    expect(dueNow({ status: 'shipped', total_cents: 100_000, deposit_cents: 30_000, paid_cents: 30_000, incoterm: 'FOB', payment_option: 'pay_now' })).toEqual({ purpose: 'balance', amount: 70_000 });
    expect(dueNow({ status: 'shipped', total_cents: 100_000, deposit_cents: 30_000, paid_cents: 100_000, incoterm: 'FOB', payment_option: 'pay_now' })).toBeNull();
    expect(dueNow({ status: 'shipped', total_cents: 100_000, deposit_cents: 30_000, paid_cents: 30_000, incoterm: 'FOB', payment_option: 'pay_later' })).toBeNull();
  });

  it('respects orderMoves gate options & maps DB error codes clearly', () => {
    expect(orderMoves('qc', { defectOpen: true })).toEqual([]);
    expect(orderMoves('balance_pending', { incoterm: 'DDP', balanceCleared: false })).toEqual(['balance_paid']);
    expect(orderMoves('balance_pending', { incoterm: 'FOB', balanceCleared: false })).toEqual(['balance_paid', 'ready_to_ship']);
    expect(isBalanceCleared({ totalCents: 100, paidCents: 100 })).toBe(true);
    expect(mapDbError({ message: 'BL_RELEASE_BLOCKED: blocked' })).toMatch(/Bill of Lading/i);
    expect(mapDbError({ message: 'ORDER_BL_REQUIRED: bad' })).toMatch(/ORDER Bill of Lading/i);
  });
});

describe('components/account/doc-html · Principal seller & CISG gate terms + QC report white-label', () => {
  it('renders required non-conformity notice, principal seller terms, and FOB BL gate on proforma & commercial invoices', () => {
    for (const dt of ['proforma_invoice', 'commercial_invoice']) {
      const html = renderDocumentHtml(makeBundle(dt, 'FOB Shenzhen'), { origin: 'https://octopus.example' });
      expect(html).toContain(NON_CONFORMITY_NOTICE);
      expect(html).toContain('Octopus Free Zone Entity Ltd. sells as principal and is the seller of record.');
      expect(html).toContain('ORDER Bill of Lading (consignee "To order")');
      expect(html).toContain("buyer's forwarder (FOB Shenzhen)");
      expect(html).not.toMatch(/factory-to-buyer|collection agent/i);
      expect(html).not.toContain('SUP-9999');
    }
  });

  it('renders DDP shipment gate term on DDP invoices', () => {
    const html = renderDocumentHtml(makeBundle('proforma_invoice', 'DDP Dubai'), { origin: 'https://octopus.example' });
    expect(html).toContain('DDP shipment gate: the full balance must clear before the shipment is booked or dispatched.');
  });

  it('renders QC report without leaking supplier code to buyers, while allowing staff copies', () => {
    const data = { result: 'pass', summary: '200 cartons inspected, AQL 2.5 pass', file_name: 'qc.pdf', inspection_window_ends_at: '2026-11-27T00:00:00Z' };
    const buyerHtml = renderDocumentHtml(makeBundle('qc_report', 'FOB', data), { origin: 'https://octopus.example', showSupplier: false });
    expect(buyerHtml).toContain('QC-2026-0009-1');
    expect(buyerHtml).toContain('200 cartons inspected');
    expect(buyerHtml).not.toContain('SUP-9999');
    expect(buyerHtml).toContain('Verified factory · China (Guangdong)');

    const staffHtml = renderDocumentHtml(makeBundle('qc_report', 'FOB', data), { origin: 'https://octopus.example', showSupplier: true });
    expect(staffHtml).toContain('SUP-9999');
  });
});

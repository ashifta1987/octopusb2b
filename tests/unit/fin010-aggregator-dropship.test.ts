import { describe, expect, it } from 'vitest';
import type { OrderRow } from '@/lib/dropship-orders';
import { paymentLabel } from '@/lib/dropship-orders-shared';
import { orderProgress } from '@/lib/dropship-problems-shared';

const baseRow: OrderRow = {
  id: '1',
  order_number: 'SO-AGG-1',
  external_order_name: '#2001',
  channel: 'shopify',
  kind: 'store',
  created_at: '2026-12-01T10:00:00Z',
  destination_country: 'AE',
  incoterm: 'DDP',
  shipping_method: 'standard',
  total_cents: 1203,
  product_cents: 600,
  processing_cents: 120,
  shipping_cents: 426,
  payment_state: 'paid',
  merchant_status: 'processing',
  cancelled_at: null,
  delivered_at: null,
  buyer: 'Omar S.',
  items: [{ title: 'Pet water fountain', variant: null, qty: 1, model_no: 'DS-000001-01' }],
  other_items: 0,
  hold_code: null,
  hold_message: null,
  address_issue: null,
  payment_option: 'aggregator',
  payment_due_at: null,
  expired_at: null,
  days_left: null,
  cancel_state: null,
  cancel_message: null,
  problem_code: null,
  refunded_cents: 0,
  last_charge_error: null,
  charged_at: '2026-12-01T10:05:00Z',
  test_order: false,
  invoice_number: 'OCT-DS-2026-000099',
  invoice_due_at: null,
  invoice_status: 'paid',
  protection_status: null,
  protection_release_at: null,
  track_token: null,
  address: null,
};

describe('FIN-010 · aggregator payment_option labels', () => {
  it('renders Card · paid on orders list and Paid online in order progress', () => {
    expect(paymentLabel(baseRow)).toEqual({ label: 'Card · paid', tone: 'ok' });
    expect(paymentLabel({ ...baseRow, payment_state: 'refunded' })).toEqual({ label: 'Refunded to wallet', tone: 'neutral' });
    const progress = orderProgress({
      created_at: '2026-12-01T10:00:00Z',
      charged_at: '2026-12-01T10:05:00Z',
      payment_option: 'aggregator',
      address_ok: true,
      packing_started: false,
      packed: false,
      handed_over: false,
      delivered: false,
      cancelled: false,
      channel: 'shopify',
    });
    expect(progress[1]).toMatchObject({ label: 'Paid online', state: 'done' });
  });
});

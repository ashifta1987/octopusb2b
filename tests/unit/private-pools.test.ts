import { describe, expect, it } from 'vitest';
import { POOL_QUEUE_STATUSES, dollarsToCents, poolError, poolStatusOf, privatePoolQueueItem, type PoolQueueRow } from '@/lib/core/private-pools';
import { ownerValue, parseOwnerValue } from '@/app/ods/office/warehouse/_components/notice-owner';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const END_OF_TODAY = Date.parse('2026-12-05T23:59:59Z');
const row = (over: Partial<PoolQueueRow> = {}): PoolQueueRow => ({
  id: '11111111-1111-1111-1111-111111111111', code: 'PP-1001', status: 'requested', requested_qty: 500, agreed_qty: null,
  wants_branding: false, approval_id: null, due_at: '2026-12-07T10:00:00Z', created_at: '2026-12-05T07:00:00Z', assigned_to: null,
  organizations: { name: 'Acme Trading' }, products: [{ title: 'Steel bottle' }], ...over,
});

describe('private pools in the staff work queue', () => {
  it('queues new requests and paid pools only (quoted waits for the merchant)', () => {
    expect(POOL_QUEUE_STATUSES).toEqual(['requested', 'paid']);
  });

  it('maps a request like an RFQ: due_at, age from created_at, Dropshipping, links to the staff detail page', () => {
    const q = privatePoolQueueItem(row(), END_OF_TODAY, NOW);
    expect(q).toMatchObject({
      key: 'pp-11111111-1111-1111-1111-111111111111', customer: 'Acme Trading', service: 'dropship', ref: 'PP-1001',
      item: 'Private stock · Steel bottle · 500 units', due: '2026-12-07T10:00:00Z', dueLabel: '7 Dec', late: false,
      age: 'New 3 h', href: '/office/dropship/private-pools/11111111-1111-1111-1111-111111111111', cta: 'Open request',
      primary: false, owner: false,
    });
    expect(q.needed).toMatch(/Quote the unit cost/);
  });

  it('is late when due by the end of today, and says when a quote waits for approval', () => {
    const q = privatePoolQueueItem(row({ due_at: '2026-12-05T08:00:00Z', approval_id: 'a1' }), END_OF_TODAY, NOW);
    expect(q.late).toBe(true);
    expect(q.needed).toMatch(/Waiting for the owner or manager/);
  });

  it('a paid pool asks staff to link the private product, using the agreed quantity', () => {
    const q = privatePoolQueueItem(row({ status: 'paid', agreed_qty: 450 }), END_OF_TODAY, NOW);
    expect(q.cta).toBe('Link product');
    expect(q.item).toContain('450 units');
    expect(q.needed).toMatch(/link the private product/);
  });

  it('falls back cleanly when joins are missing', () => {
    const q = privatePoolQueueItem(row({ organizations: null, products: null, due_at: null }), END_OF_TODAY, NOW);
    expect(q.customer).toBe('Customer');
    expect(q.item).toBe('Private stock · Private stock · 500 units');
    expect(q.dueLabel).toBe('No deadline');
    expect(q.late).toBe(false);
  });
});

describe('private pool helpers', () => {
  it('turns database errors into plain sentences', () => {
    expect(poolError('INVALID_QTY: Enter the quantity you want (1 or more).')).toBe('Enter the quantity you want (1 or more).');
    expect(poolError('BAD_TRANSITION: stocked → closed is not allowed')).toBe('Stocked → closed is not allowed');
    expect(poolError('FORBIDDEN')).toMatch(/permission/);
  });
  it('parses dollar amounts', () => {
    expect(dollarsToCents('12.5')).toBe(1250);
    expect(dollarsToCents('1,200')).toBe(120000);
    expect(dollarsToCents('0')).toBeNull();
    expect(dollarsToCents('abc')).toBeNull();
  });
  it('unknown status reads as requested', () => {
    expect(poolStatusOf('stocked')).toBe('stocked');
    expect(poolStatusOf('weird')).toBe('requested');
  });
});

describe('Receive stock owner options', () => {
  it('client and merchant option values never collide (a merchant has no org id)', () => {
    const client = { kind: 'client' as const, org_id: 'org-1', owner_id: null, name: 'Client', preferred_warehouse: 'FS1' };
    const merchant = { kind: 'merchant' as const, org_id: null, owner_id: 'own-1', name: 'M (private stock)', preferred_warehouse: null };
    const merchant2 = { ...merchant, owner_id: 'own-2' };
    expect(ownerValue(client)).toBe('client:org-1');
    expect(ownerValue(merchant)).toBe('merchant:own-1');
    expect(new Set([client, merchant, merchant2].map(ownerValue)).size).toBe(3);
    expect(parseOwnerValue('octopus')).toEqual({ orgId: null, ownerId: null });
    expect(parseOwnerValue('client:org-1')).toEqual({ orgId: 'org-1', ownerId: null });
    expect(parseOwnerValue('merchant:own-1')).toEqual({ orgId: null, ownerId: 'own-1' });
  });
  it('an owner list from before 298 (no kind) is read as clients', () => {
    expect(ownerValue({ org_id: 'org-9', name: 'Old', preferred_warehouse: null })).toBe('client:org-9');
  });
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyInvoice,
  hasErrors,
  invoiceRef,
  isInvoiceService,
  lineMinor,
  lineUsed,
  linesPayload,
  subtotalMinor,
  validateInvoice,
  type NewInvoiceInput,
} from '../../app/ods/office/accounts/invoices/_lib/new-invoice-core';

const good = (over: Partial<NewInvoiceInput> = {}): NewInvoiceInput => ({
  ...emptyInvoice(),
  orgId: '11111111-2222-3333-4444-555555555555',
  title: 'Storage and handling · November',
  lines: [{ description: 'Pallet storage, 4 pallets', qty: '4', unitPrice: '12.50' }],
  ...over,
});

describe('services and currencies', () => {
  it('accepts only the four services issue_service_proforma allows', () => {
    for (const s of ['sourcing', 'dropship', 'warehouse', 'brand']) expect(isInvoiceService(s)).toBe(true);
    // turnkey has its own RPC (tk_issue_fee_proforma) and must not be offered here
    for (const s of ['turnkey', 'pools', 'saas', '']) expect(isInvoiceService(s)).toBe(false);
  });
});

describe('line maths', () => {
  it('counts a row once it has a description or a price', () => {
    expect(lineUsed({ description: '', qty: '1', unitPrice: '' })).toBe(false);
    expect(lineUsed({ description: 'Handling', qty: '1', unitPrice: '' })).toBe(true);
    expect(lineUsed({ description: '', qty: '1', unitPrice: '10' })).toBe(true);
  });

  it('turns qty × unit price into minor units, rounded once', () => {
    expect(lineMinor({ description: 'x', qty: '4', unitPrice: '12.50' })).toBe(5000);
    expect(lineMinor({ description: 'x', qty: '3', unitPrice: '0.335' })).toBe(101); // 1.005 → 101, not 3 × 34
    expect(lineMinor({ description: 'x', qty: '', unitPrice: '99' })).toBe(9900); // blank qty means one
    expect(lineMinor({ description: 'x', qty: '1,000', unitPrice: '1.00' })).toBe(100_000); // thousands separator
    expect(Number.isNaN(lineMinor({ description: 'x', qty: '2', unitPrice: 'abc' }))).toBe(true);
  });

  it('adds up only the rows in use', () => {
    expect(
      subtotalMinor([
        { description: 'a', qty: '2', unitPrice: '10' },
        { description: '', qty: '1', unitPrice: '' },
        { description: 'b', qty: '1', unitPrice: '5.25' },
      ]),
    ).toBe(2525);
  });
});

describe('validateInvoice', () => {
  it('passes a complete invoice', () => {
    expect(hasErrors(validateInvoice(good()))).toBe(false);
  });

  it('needs a customer, a title and at least one priced line', () => {
    expect(validateInvoice(good({ orgId: '' })).orgId).toBeTruthy();
    expect(validateInvoice(good({ orgId: 'not-a-uuid' })).orgId).toBeTruthy();
    expect(validateInvoice(good({ title: 'ab' })).title).toBeTruthy();
    expect(validateInvoice(good({ lines: [{ description: '', qty: '1', unitPrice: '' }] })).form).toBeTruthy();
  });

  it('rejects an invoice that does not come to more than zero (the RPC raises INVALID_AMOUNT)', () => {
    expect(validateInvoice(good({ lines: [{ description: 'Free sample', qty: '1', unitPrice: '0' }] })).form).toBeTruthy();
  });

  it('flags the line that is wrong, by index', () => {
    const e = validateInvoice(good({ lines: [{ description: 'ok', qty: '1', unitPrice: '10' }, { description: 'bad qty', qty: '0', unitPrice: '10' }] }));
    expect(e.lines[0]).toBeUndefined();
    expect(e.lines[1]).toBeTruthy();
  });

  it('rejects a service the RPC would refuse', () => {
    expect(validateInvoice(good({ service: 'turnkey' })).service).toBeTruthy();
  });
});

describe('payload for issue_service_proforma', () => {
  it('sends one object per row in use, in the shape the RPC reads', () => {
    expect(linesPayload([{ description: ' Pallet storage ', qty: '4', unitPrice: '12.50' }, { description: '', qty: '1', unitPrice: '' }])).toEqual([
      { description: 'Pallet storage', qty: 4, unit_cents: 1250, amount_cents: 5000 },
    ]);
  });

  it('falls back to the title for the ledger memo when no reference is given', () => {
    expect(invoiceRef(good({ reference: 'SF-2026-114' }))).toBe('SF-2026-114');
    expect(invoiceRef(good({ reference: '' }))).toBe('Storage and handling · November');
  });
});

describe('static guards', () => {
  const root = join(__dirname, '..', '..');
  const read = (p: string) => readFileSync(join(root, p), 'utf8');

  it('issuing goes through the RPC behind a finance:create check, never a direct table write', () => {
    const src = read('app/ods/office/accounts/invoices/new-invoice-actions.ts');
    expect(src).toContain("can(s, 'finance', 'create')");
    expect(src).toContain("rpc('issue_service_proforma'");
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });

  it('the Accounts "add" actions reuse today’s Finance actions rather than new money code', () => {
    const src = read('app/ods/office/accounts/_shared/new-entry-actions.ts');
    expect(src).toContain("from '@/app/admin/finance/actions'");
    expect(src).not.toMatch(/\.rpc\(/);
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });
});

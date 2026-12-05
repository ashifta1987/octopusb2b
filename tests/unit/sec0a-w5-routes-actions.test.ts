import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/lib/auth';

const mocks = vi.hoisted(() => ({
  session: null as Session | null,
  adminCalled: 0,
  exportWorkbookCalled: 0,
  postmanSyncCalled: 0,
  testBucketCalled: 0,
  storageUploadCalled: 0,
  skusRpcCalled: 0,
  stageImportCalled: 0,
  commitImportCalled: 0,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  supplierPayloads: [] as { op: 'insert' | 'update'; data: Record<string, unknown> }[],
  mfaFresh: true,
  orderRow: { id: '11111111-1111-4111-8111-111111111111', code: 'ORD-1001', org_id: '22222222-2222-4222-8222-222222222222', currency: 'USD' },
  topupRow: { id: '33333333-3333-4333-8333-333333333333', org_id: '22222222-2222-4222-8222-222222222222', amount_cents: 500000, currency: 'CNY', reference: 'TT-CNY-1', status: 'pending' },
  approvalReadyId: null as string | null,
  approvalRequestRes: { required: true, id: '44444444-4444-4444-8444-444444444444', code: 'APR-00099', limit_minor: 250000 },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('next/server', async (orig) => {
  const actual = await orig<typeof import('next/server')>();
  return { ...actual, connection: async () => {}, after: vi.fn() };
});

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.10' }),
  cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }),
}));

vi.mock('@/lib/auth', async (orig) => {
  const actual = await orig<typeof import('@/lib/auth')>();
  return {
    ...actual,
    getSession: async () => mocks.session,
  };
});

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => {
    mocks.adminCalled++;
    return {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'skus_with_prefix') mocks.skusRpcCalled++;
        return { data: [], error: null };
      },
      storage: {
        from: () => ({
          createSignedUploadUrl: async () => ({ data: { path: 'p', token: 't' }, error: null }),
          upload: async () => { mocks.storageUploadCalled++; return { error: null }; },
          download: async () => ({ data: new Blob(['xlsx']), error: null }),
        }),
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 'run-1', status: 'previewed', source: {} }, error: null }),
            single: async () => ({ data: { staging: { products: [] } }, error: null }),
            order: () => ({ limit: async () => ({ data: [], error: null }) }),
          }),
          in: () => ({ is: async () => ({ data: [] }) }),
        }),
        insert: async () => ({ error: null }),
        update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
      }),
    };
  },
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      mocks.rpcCalls.push({ fn, args });
      if (fn === 'mfa_fresh') return { data: mocks.mfaFresh, error: null };
      if (fn === 'staff_approval_ready') return { data: mocks.approvalReadyId, error: null };
      if (fn === 'staff_approval_request') return { data: mocks.approvalRequestRes, error: null };
      if (fn === 'staff_approval_mark_executed') return { data: { ok: true }, error: null };
      if (fn === 'record_payment') return { data: 'pay-1', error: null };
      if (fn === 'confirm_topup') return { data: null, error: null };
      if (fn === 'confirm_bank_transfer') return { data: 'doc-1', error: null };
      if (fn === 'update_backup_settings') return { data: null, error: null };
      if (fn === 'set_site_media') return { data: null, error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === 'suppliers') {
        return {
          insert: (data: Record<string, unknown>) => {
            mocks.supplierPayloads.push({ op: 'insert', data });
            return { select: () => ({ maybeSingle: async () => ({ data: { code: 'OCT-9999' }, error: null }) }) };
          },
          update: (data: Record<string, unknown>) => {
            mocks.supplierPayloads.push({ op: 'update', data });
            return { eq: () => ({ select: async () => ({ data: [{ id: 'sup-1' }], error: null }) }) };
          },
        };
      }
      if (table === 'orders') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.orderRow, error: null }) }) }) };
      }
      if (table === 'wallet_topups') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.topupRow, error: null }) }) }) };
      }
      if (table === 'site_media') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { path: null }, error: null }) }) }) };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    },
  }),
}));

vi.mock('@/lib/import/export', () => ({
  exportSupplierWorkbookData: async () => {
    mocks.exportWorkbookCalled++;
    return {
      supplier: { external_id: 'SUP-1', manufacturer_code: 'M1', contact: null, phone: null, email: null, handle: null, variants: [], exclusivity_flag: null },
      rows: [],
    };
  },
}));
vi.mock('@/lib/import/template', () => ({
  buildTemplate: async () => Buffer.from('xlsx'),
}));
vi.mock('@/lib/import/core', () => ({
  stageImport: async () => { mocks.stageImportCalled++; return { runId: 'run-1', batch: {}, diff: {} }; },
  commitImport: async () => { mocks.commitImportCalled++; return { products: { create: 0 } }; },
}));
vi.mock('@/lib/hs/server', () => ({
  queueHsClassification: async () => {},
  runHsClassification: async () => {},
}));
vi.mock('@/lib/api/postman-sync', () => ({
  runPostmanSync: async () => { mocks.postmanSyncCalled++; return { result: { ok: true, pushed: false } }; },
  syncLogRow: () => ({ integration_code: 'postman', direction: 'out', status: 200, summary: 'ok' }),
}));
vi.mock('@/lib/backup/s3', () => ({
  s3ConfigFromEnv: () => ({ bucket: 'b', region: 'auto', accessKeyId: 'a', secretAccessKey: 's' }),
  testBucket: async () => { mocks.testBucketCalled++; return { ok: true, steps: [] }; },
}));

import { GET as importTemplateGet } from '@/app/admin/import/template/route';
import { createImportUploads, stageImportRun, commitImportRun, discardImportRun } from '@/app/admin/import/actions';
import { GET as postmanGet, POST as postmanPost } from '@/app/api/postman/sync/route';
import { POST as offsiteTestPost } from '@/app/api/backups/offsite/test/route';
import { saveSiteMedia } from '@/app/admin/content/media-actions';
import { POST as fillSkusPost } from '@/app/distributor/products/import/fill-skus/route';
import { recordPayment as financeRecordPayment } from '@/app/admin/finance/actions';
import { runTwoPersonPayment, type GateResult } from '@/app/ods/office/accounts/invoices/_lib/invoice-core';
import { confirmTransferGated } from '@/app/ods/admin/finance/_accounts-b/gated-actions';
import { createSupplier, updateSupplier } from '@/app/admin/suppliers/actions';

const mkSess = (over: Partial<Session> = {}): Session => ({
  userId: 'u-1',
  email: 'staff@octopusb2b.com',
  profile: { full_name: 'Staff', phone: null, country: null, totp_required: true },
  roles: ['operations'],
  permissions: new Set(['products:edit', 'products:view', 'integrations:view', 'integrations:edit', 'content:edit', 'finance:approve', 'wallet:approve', 'suppliers:create', 'suppliers:edit']),
  org: null,
  isStaff: true,
  isAdmin: false,
  aal: 'aal2',
  ...over,
});

describe('Phase 0A W5 app-level routes and server actions', () => {
  beforeEach(() => {
    mocks.session = null;
    mocks.adminCalled = 0;
    mocks.exportWorkbookCalled = 0;
    mocks.postmanSyncCalled = 0;
    mocks.testBucketCalled = 0;
    mocks.storageUploadCalled = 0;
    mocks.skusRpcCalled = 0;
    mocks.stageImportCalled = 0;
    mocks.commitImportCalled = 0;
    mocks.rpcCalls = [];
    mocks.supplierPayloads = [];
    mocks.mfaFresh = true;
    mocks.approvalReadyId = null;
  });

  it('SEC-002: distributor (and AAL1 staff) blocked from /admin/import/template and /admin/import/actions', async () => {
    // 1. AAL2 distributor (has products:edit, lacks products:view)
    mocks.session = mkSess({ roles: ['distributor'], permissions: new Set(['products:create', 'products:edit']), aal: 'aal2' });
    const resDist = await importTemplateGet(new Request('http://localhost/admin/import/template?kind=prefilled&supplier=11111111-1111-4111-8111-111111111111'));
    expect(resDist.status).toBe(403);
    expect(mocks.exportWorkbookCalled).toBe(0);

    const upDist = await createImportUploads([{ name: 'a.xlsx', size: 100, kind: 'xlsx' }]);
    expect(upDist.ok).toBe(false);
    const stDist = await stageImportRun({ name: 'Test Import', validFrom: '2026-12-01', xlsxPath: 'a.xlsx' });
    expect(stDist.ok).toBe(false);
    const cmDist = await commitImportRun('11111111-1111-4111-8111-111111111111');
    expect(cmDist.ok).toBe(false);
    const dsDist = await discardImportRun('11111111-1111-4111-8111-111111111111');
    expect(dsDist.ok).toBe(false);
    expect(mocks.adminCalled).toBe(0);

    // 2. AAL1 operations staff
    mocks.session = mkSess({ aal: 'aal1' });
    const resAal1 = await importTemplateGet(new Request('http://localhost/admin/import/template?kind=prefilled&supplier=11111111-1111-4111-8111-111111111111'));
    expect(resAal1.status).toBe(403);
    expect(mocks.exportWorkbookCalled).toBe(0);
    const upAal1 = await createImportUploads([{ name: 'a.xlsx', size: 100, kind: 'xlsx' }]);
    expect(upAal1.ok).toBe(false);
    expect(mocks.adminCalled).toBe(0);
  });

  it('SEC-003: AAL1 staff blocked on /api/postman/sync, /api/backups/offsite/test, saveSiteMedia, and fill-skus before admin/external calls', async () => {
    mocks.session = mkSess({ isAdmin: true, roles: ['admin', 'distributor'], aal: 'aal1' });

    expect((await postmanGet()).status).toBe(403);
    expect((await postmanPost()).status).toBe(403);
    expect(mocks.postmanSyncCalled).toBe(0);

    expect((await offsiteTestPost()).status).toBe(403);
    expect(mocks.testBucketCalled).toBe(0);

    const fdMedia = new FormData();
    fdMedia.set('key', 'hero.banner');
    fdMedia.set('alt', 'Hero banner picture description');
    fdMedia.set('file', new File(['img'], 'a.png', { type: 'image/png' }));
    const mediaRes = await saveSiteMedia(null, fdMedia);
    expect(mediaRes.ok).toBe(false);
    expect(mocks.storageUploadCalled).toBe(0);

    const resSkus = await fillSkusPost(new Request('http://localhost/distributor/products/import/fill-skus', { method: 'POST' }));
    expect(resSkus.status).toBe(403);
    expect(mocks.adminCalled).toBe(0);
  });

  it('BO-001 / SOP-006: Finance overview recordPayment enforces two-person gate, runTwoPersonPayment fails closed, and confirmTransferGated keeps currency', async () => {
    mocks.session = mkSess({ roles: ['finance'], aal: 'aal2' });
    const fd = new FormData();
    fd.set('order_id', mocks.orderRow.id);
    fd.set('amount', '3000.00');
    fd.set('method', 'bank_transfer');
    fd.set('reference', 'TT-OVER-LIMIT');
    const r = await financeRecordPayment(null, fd);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Second approver needed|APR-/i);
    expect(mocks.rpcCalls.some((c) => c.fn === 'record_payment')).toBe(false);

    // runTwoPersonPayment must fail closed when gate RPC is unavailable
    const off: GateResult<never> = { ok: false, error: 'Gate unavailable', code: 'UNAVAILABLE', unavailable: true };
    let execCalled = false;
    const closed = await runTwoPersonPayment({
      ready: async () => off,
      request: async () => ({ ok: true, data: { required: false } }),
      execute: async () => { execCalled = true; return { ok: true }; },
      markExecuted: async () => ({ ok: true, data: null }),
    });
    expect(closed.kind).toBe('error');
    expect(execCalled).toBe(false);

    // confirmTransferGated uses transfer currency (CNY), not hardcoded USD
    mocks.rpcCalls = [];
    await confirmTransferGated({ topupId: mocks.topupRow.id, received: '5000.00', bankRef: 'CNY-REF-1', reason: '', reasonText: '', note: '' });
    const reqCall = mocks.rpcCalls.find((c) => c.fn === 'staff_approval_request');
    expect(reqCall?.args.p_currency).toBe('CNY');
  });

  it('SRC-006: createSupplier forces verified=false and updateSupplier never writes verified', async () => {
    mocks.session = mkSess({ roles: ['operations'], aal: 'aal2' });
    const fd1 = new FormData();
    fd1.set('legal_name', 'Unvetted Factory Co');
    fd1.set('country', 'CN');
    fd1.set('verified', 'on');
    await createSupplier(null, fd1);
    expect(mocks.supplierPayloads[0]?.op).toBe('insert');
    expect(mocks.supplierPayloads[0]?.data.verified).toBe(false);

    const fd2 = new FormData();
    fd2.set('id', '11111111-1111-4111-8111-111111111111');
    fd2.set('legal_name', 'Unvetted Factory Co');
    fd2.set('country', 'CN');
    fd2.set('verified', 'on');
    await updateSupplier(null, fd2);
    expect(mocks.supplierPayloads[1]?.op).toBe('update');
    expect('verified' in (mocks.supplierPayloads[1]?.data ?? {})).toBe(false);
  });
});

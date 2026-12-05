import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';

const mcpMocks = vi.hoisted(() => ({
  logs: [] as Record<string, unknown>[],
  audits: [] as Record<string, unknown>[],
  orCalls: [] as string[],
}));

function makeQuery(table: string) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    or: (expr: string) => {
      mcpMocks.orCalls.push(expr);
      return chain;
    },
    eq: () => chain,
    is: () => chain,
    lte: () => chain,
    in: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({
      data: table === 'products' ? { id: 'p1', sku: 'SKU-1', slug: 'sku-1', title: 'Fan', min_price_cents: 500, currency: 'USD' } : null,
      error: null,
    }),
    then: (res: (v: unknown) => void) => {
      if (table === 'products') return Promise.resolve({ data: [{ id: 'p1', sku: 'SKU-1', slug: 'sku-1', title: 'Fan', min_price_cents: 500 }], error: null }).then(res);
      if (table === 'price_tiers') return Promise.resolve({ data: [], error: null }).then(res);
      return Promise.resolve({ data: [], error: null }).then(res);
    },
    insert: async (row: Record<string, unknown>) => {
      if (table === 'integration_logs') mcpMocks.logs.push(row);
      if (table === 'audit_log') mcpMocks.audits.push(row);
      return { data: null, error: null };
    },
  };
  return chain;
}

vi.mock('@/lib/mcp/supabase', () => ({
  supabase: {
    from: (table: string) => makeQuery(table),
  },
  ok: (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }),
  fail: (message: string) => ({ content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true }),
}));

import { GET, POST } from '@/app/mcp/route';

describe('ARC-003 / INT-011 / SEC-011: MCP endpoint containment', () => {
  beforeEach(() => {
    mcpMocks.logs = [];
    mcpMocks.audits = [];
    mcpMocks.orCalls = [];
    process.env.OCTOPUS_MCP_KEY = 'super-secret-mcp-key-value';
  });

  it('uses timingSafeEqual for x-api-key check and rejects wrong key with 401 + integration_logs audit', async () => {
    const spy = vi.spyOn(crypto, 'timingSafeEqual');
    const res = await POST(new Request('https://example.test/mcp', {
      method: 'POST',
      headers: {
        'x-api-key': 'wrong-key',
        'x-trace-id': 'trace-mcp-401',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }));
    expect(res.status).toBe(401);
    expect(spy).toHaveBeenCalled();
    expect(mcpMocks.logs.length).toBeGreaterThanOrEqual(1);
    expect(mcpMocks.logs[0]).toMatchObject({
      integration_code: 'mcp',
      direction: 'in',
      status: 401,
      endpoint: '/mcp',
      trace_id: 'trace-mcp-401',
    });
    expect(JSON.stringify(mcpMocks.logs[0])).not.toContain('wrong-key');
    expect(JSON.stringify(mcpMocks.logs[0])).not.toContain('super-secret-mcp-key-value');
    spy.mockRestore();
  });

  it('sanitizes PostgREST .or() filter interpolation and logs authorized calls to integration_logs', async () => {
    const initRes = await POST(new Request('https://example.test/mcp', {
      method: 'POST',
      headers: {
        'x-api-key': 'super-secret-mcp-key-value',
        'x-trace-id': 'trace-mcp-200',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'search_products',
          arguments: { query: 'fan,status.eq.draft)' },
        },
      }),
    }));
    expect(initRes.status).toBe(200);
    expect(mcpMocks.orCalls.length).toBeGreaterThanOrEqual(1);
    // The injected comma/parens must be stripped from every search term
    expect(mcpMocks.orCalls[0]).not.toContain('status.eq.draft)');
    const searchPatterns = mcpMocks.orCalls[0].split(',').map((part) => part.replace(/^[^.]+\.ilike\./, ''));
    expect(searchPatterns).toHaveLength(4);
    for (const pat of searchPatterns) {
      expect(pat).not.toMatch(/[,()]/);
    }
    expect(mcpMocks.logs.some((l) => l.integration_code === 'mcp' && l.status === 200 && l.trace_id === 'trace-mcp-200')).toBe(true);
  });

  it('returns 500 and logs when OCTOPUS_MCP_KEY is unset', async () => {
    delete process.env.OCTOPUS_MCP_KEY;
    const res = await GET(new Request('https://example.test/mcp', { method: 'GET' }));
    expect(res.status).toBe(500);
    expect(mcpMocks.logs.some((l) => l.integration_code === 'mcp' && l.status === 500)).toBe(true);
  });
});

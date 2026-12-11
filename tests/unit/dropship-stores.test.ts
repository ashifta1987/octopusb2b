import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const query = vi.hoisted(() => ({ result: { data: [] as unknown[], error: null as null | { message: string } }, calls: [] as unknown[][] }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => {
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'order']) chain[m] = (...a: unknown[]) => { query.calls.push([m, ...a]); return m === 'order' ? Promise.resolve(query.result) : chain; };
    return chain;
  },
}));

import { getMyStores, storeSwitcherLabel } from '@/lib/dropship-stores';

describe('storeSwitcherLabel', () => {
  it('no active store → null (shell shows "No store connected")', () => {
    expect(storeSwitcherLabel([])).toBeNull();
    expect(storeSwitcherLabel([{ status: 'needs_reconnect', shop_name: 'A', shop_domain: 'a.myshopify.com' }])).toBeNull();
  });
  it('one active store → its name, falling back to the domain', () => {
    expect(storeSwitcherLabel([{ status: 'active', shop_name: 'Octopus Staging 1', shop_domain: 'a.myshopify.com' }])).toBe('Octopus Staging 1');
    expect(storeSwitcherLabel([{ status: 'active', shop_name: '  ', shop_domain: 'a.myshopify.com' }])).toBe('a.myshopify.com');
  });
  it('several active stores → a count', () => {
    expect(storeSwitcherLabel([
      { status: 'active', shop_name: 'A', shop_domain: 'a.myshopify.com' },
      { status: 'active', shop_name: 'B', shop_domain: 'b.myshopify.com' },
      { status: 'disconnected', shop_name: 'C', shop_domain: 'c.myshopify.com' },
    ])).toBe('2 stores connected');
  });
});

describe('getMyStores', () => {
  it('reads only the given org, excludes disconnected stores, selects no secret columns', async () => {
    query.calls.length = 0;
    query.result = { data: [{ id: '1' }], error: null };
    expect(await getMyStores('org-1')).toEqual([{ id: '1' }]);
    expect(query.calls).toContainEqual(['from', 'store_connections']);
    expect(query.calls).toContainEqual(['eq', 'org_id', 'org-1']);
    expect(query.calls).toContainEqual(['neq', 'status', 'disconnected']);
    const cols = String(query.calls.find((c) => c[0] === 'select')?.[1]);
    expect(cols).not.toMatch(/token|secret|scopes|remote_webhook/);
  });
  it('throws on a read error (page shows its error notice, shell falls back)', async () => {
    query.result = { data: [], error: { message: 'denied' } };
    await expect(getMyStores('org-2')).rejects.toThrow('denied');
  });
});

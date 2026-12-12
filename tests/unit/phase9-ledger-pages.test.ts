import { expect, it, vi } from 'vitest';
import { loadLedgerFacts } from '../../app/ods/office/accounts/reports/_lib/data';

const state = vi.hoisted(() => ({ count: 0, sorts: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from() { return this; },
    select() { return this; },
    lt() { return this; },
    order(column: string) { state.sorts.push(column); return this; },
    range(start: number, end: number) {
      const size = Math.max(0, Math.min(state.count, end + 1) - start);
      return { error: null, data: Array(size).fill({ account_id: 'a', created_at: '2026-12-01' }) };
    },
  }),
}));

it.each([0, 999, 1000, 1001, 50000, 50001])('loads a complete ledger or suppresses all %i lines', async count => {
  state.count = count;
  state.sorts = [];
  const result = await loadLedgerFacts('2026-12-12');
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') return;
  expect(result.truncated).toBe(count > 50000);
  expect(result.facts).toHaveLength(count > 50000 ? 0 : count);
  expect(state.sorts.slice(0, 2)).toEqual(['created_at', 'id']);
});

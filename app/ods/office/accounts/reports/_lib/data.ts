import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { endExclusive, type LedgerFact } from './reports-core';

/** Hard cap: the statements aggregate in the app, so a runaway ledger must not become a runaway response. */
const MAX_ROWS = 50_000;
const PAGE = 1_000;

export type FactsResult = { kind: 'ok'; facts: LedgerFact[]; truncated: boolean } | { kind: 'error'; error: string } | { kind: 'forbidden' };

/**
 * Every ledger line up to `to`, with its account and the journal's stream. The balance sheet needs the cumulative
 * position, so this is NOT filtered by `from` — the statements narrow it themselves. Seed rows are left out so the
 * figures match what Finance sees elsewhere.
 */
export async function loadLedgerFacts(to: string): Promise<FactsResult> {
  const sb = await createClient();
  const facts: LedgerFact[] = [];
  const before = new Date(endExclusive(to)).toISOString();

  for (let page = 0; page * PAGE < MAX_ROWS; page++) {
    const { data, error } = await sb
      .from('ledger_entries')
      .select('account_id, debit_cents, credit_cents, currency, created_at, is_seed, ledger_accounts!inner(code, name, kind), journals!inner(stream)')
      .eq('is_seed', false)
      .lt('created_at', before)
      .order('created_at', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);

    if (error) {
      if (/row-level security|permission denied/i.test(error.message ?? '')) return { kind: 'forbidden' };
      return { kind: 'error', error: 'We couldn’t load the ledger for these reports.' };
    }
    const rows = data ?? [];
    for (const r of rows) {
      const a = r.ledger_accounts as unknown as { code: string; name: string; kind: string } | null;
      const j = r.journals as unknown as { stream: string | null } | null;
      facts.push({
        accountId: r.account_id as string,
        code: (a?.code as string) ?? '—',
        name: (a?.name as string) ?? '—',
        kind: (a?.kind as string) ?? 'asset',
        currency: String(r.currency ?? 'USD').trim() || 'USD',
        debit: Number(r.debit_cents ?? 0),
        credit: Number(r.credit_cents ?? 0),
        at: r.created_at as string,
        stream: (j?.stream as string | null) ?? null,
      });
    }
    if (rows.length < PAGE) return { kind: 'ok', facts, truncated: false };
  }
  return { kind: 'ok', facts, truncated: true };
}

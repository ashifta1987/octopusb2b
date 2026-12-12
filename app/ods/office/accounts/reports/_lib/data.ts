import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { endExclusive, type LedgerFact } from './reports-core';

/** Hard cap: the statements aggregate in the app, so a runaway ledger must not become a runaway response. */
const MAX_ROWS = 50_000;
const PAGE = 1_000;

export type FactsResult = { kind: 'ok'; facts: LedgerFact[]; truncated: boolean } | { kind: 'error'; error: string } | { kind: 'forbidden' };

/**
 * Every ledger line up to `to`, with its account and the journal's stream. The balance sheet needs the cumulative
 * position, so this is NOT filtered by `from` — the statements narrow it themselves. The session has the same visibility as the Ledger page.
 */
export async function loadLedgerFacts(to: string): Promise<FactsResult> {
  const sb = await createClient();
  const facts: LedgerFact[] = [];
  const before = new Date(endExclusive(to)).toISOString();

  for (let page = 0; page * PAGE <= MAX_ROWS; page++) {
    const { data, error } = await sb
      .from('ledger_entries')
      // is_seed is NOT selectable by `authenticated` (it is hidden from session reads and only the service role
      // sees it), so asking for it fails the whole query with "permission denied for column". The other Accounts
      // pages do not filter seed rows out of session reads either, so the reports match what the Ledger page shows.
      .select('account_id, debit_cents, credit_cents, currency, created_at, ledger_accounts!inner(code, name, kind), journals!inner(stream)')
      .lt('created_at', before)
      .order('created_at', { ascending: true })
      // A journal can post many entries at the same instant.
      .order('id', { ascending: true })
      .range(page * PAGE, Math.min(MAX_ROWS, page * PAGE + PAGE - 1));

    if (error) {
      const raw = error.message ?? '';
      // Row-level security filters rows silently on SELECT, so an error here is a fault, not "you may not look".
      // Only a table-level denial means the reader genuinely lacks access.
      if (/permission denied for table/i.test(raw)) return { kind: 'forbidden' };
      if (/permission denied for column/i.test(raw)) return { kind: 'error', error: 'These reports asked the ledger for a column they are not allowed to read. This is a bug, not a permission you are missing.' };
      return { kind: 'error', error: 'We couldn’t load the ledger for these reports.' };
    }
    const rows = data ?? [];
    // Probe one extra line so a ledger of exactly MAX_ROWS remains usable.
    if (facts.length + rows.length > MAX_ROWS) return { kind: 'ok', facts: [], truncated: true };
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
  return { kind: 'ok', facts: [], truncated: true };
}

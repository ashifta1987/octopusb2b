import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const sql = readFileSync(join(root, 'supabase/migrations/20261101000398_accounting_periods_reversals.sql'), 'utf8');
const down = readFileSync(join(root, 'supabase/migrations/down/20261101000398_accounting_periods_reversals.down.sql'), 'utf8');

describe('migration 398 · accounting periods and reversals', () => {
  it('is additive: it alters or drops no existing RLS policy, table or column', () => {
    // CLAUDE.md rule 5. The only DROP POLICY/TRIGGER allowed is on objects this migration itself creates.
    expect(sql).not.toMatch(/alter\s+policy/i);
    expect(sql).not.toMatch(/drop\s+table/i);
    expect(sql).not.toMatch(/drop\s+column/i);
    const droppedPolicies = [...sql.matchAll(/drop policy if exists (\w+)/gi)].map((m) => m[1]);
    expect(droppedPolicies).toEqual(['ap_read']); // created two lines later
  });

  it('guards post_journal against drift before replacing it', () => {
    // 375 taught this the hard way: replacing a shared function without checking what is there hides a hand-edit.
    expect(sql).toContain('ae6001fda96d652a0f5a4eb97a4cd9ad');
    expect(sql).toMatch(/raise exception 'post_journal has drifted/);
    // and it detects the already-applied state by content, never by a hash nobody could compute in advance
    expect(sql).toMatch(/v_def like '%assert_period_open%'/);
  });

  it('keeps every pre-existing post_journal rule intact when it extends the function', () => {
    const body = sql.slice(sql.indexOf('create or replace function public.post_journal'));
    expect(body).toContain('LEDGER_UNBALANCED');
    expect(body).toContain('idempotency_key = p_idem'); // duplicate-event retry still returns the first journal
    expect(body).toMatch(/group by la\.currency having/); // still balances per currency, not in aggregate
    expect(body).toContain('assert_period_open'); // the one thing added
  });

  it('fails open when no period is defined, so deploying it changes no behaviour', () => {
    const start = sql.indexOf('function public.assert_period_open');
    const fn = sql.slice(start, sql.indexOf('$$;', start) + 3); // this function only, not the ones after it
    // only a CLOSED period raises; null (no period row) must fall through untouched
    expect(fn).toMatch(/period_status\(p_entity, p_on\) = 'closed'/);
    expect(fn).not.toMatch(/is null/i);
    expect(fn.match(/raise exception/g) ?? []).toHaveLength(1);
  });

  it('requires finance:approve for every state change, and a reason to reopen or reverse', () => {
    for (const f of ['open_accounting_period', 'close_accounting_period', 'reopen_accounting_period', 'reverse_journal']) {
      const seg = sql.slice(sql.indexOf(`function public.${f}`), sql.indexOf(`function public.${f}`) + 900);
      expect(seg, f).toMatch(/can\('finance', 'approve'\)/);
    }
    expect(sql.slice(sql.indexOf('function public.reopen_accounting_period'))).toMatch(/REASON_REQUIRED/);
    expect(sql.slice(sql.indexOf('function public.reverse_journal'))).toMatch(/REASON_REQUIRED/);
  });

  it('lets a journal be reversed once only, enforced in the database not just in code', () => {
    expect(sql).toMatch(/create unique index if not exists journals_reversal_of_key[\s\S]*?where reversal_of is not null/i);
    const fn = sql.slice(sql.indexOf('function public.reverse_journal'));
    expect(fn).toContain('ALREADY_REVERSED');
    expect(fn).toContain('ALREADY_A_REVERSAL');
  });

  it('grants the session functions and keeps the internal one internal (migration 278 rule)', () => {
    for (const f of ['period_status(uuid, date)', 'open_accounting_period(uuid, text, date, date)', 'close_accounting_period(uuid)', 'reopen_accounting_period(uuid, text)', 'reverse_journal(uuid, text)']) {
      expect(sql, f).toContain(`grant execute on function public.${f} to authenticated`);
    }
    // assert_period_open is called by definer functions only
    expect(sql).toContain('grant execute on function public.assert_period_open(uuid, date) to service_role;');
    expect(sql).not.toMatch(/grant execute on function public\.assert_period_open\(uuid, date\) to authenticated/);
  });

  it('has a down file that restores the exact pre-398 post_journal and keeps posted reversals', () => {
    expect(down).toContain('create or replace function public.post_journal');
    expect(down).not.toContain('assert_period_open(v_entity');
    expect(down).toMatch(/drop table if exists public\.accounting_periods/);
    // deleting reversal journals would unbalance the ledger
    expect(down).not.toMatch(/delete from public\.journals/i);
    expect(down).not.toMatch(/delete from public\.ledger_entries/i);
  });
});

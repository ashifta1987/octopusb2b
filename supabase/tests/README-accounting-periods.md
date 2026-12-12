# Phase 1 acceptance run (local, no staging needed)

Migration 398 was verified against a throwaway PostgreSQL, not guessed at. To reproduce:

```bash
initdb -D /tmp/pgdata -U postgres --auth=trust
pg_ctl -D /tmp/pgdata -o '-p 5433 -k /tmp' start
psql -h /tmp -p 5433 -U postgres -c "create role authenticated; create role anon; create role service_role;"
psql -h /tmp -p 5433 -U postgres -f supabase/tests/accounting-periods-reversals.scaffold.sql
psql -h /tmp -p 5433 -U postgres -f supabase/migrations/20261101000398_accounting_periods_reversals.sql
psql -h /tmp -p 5433 -U postgres -f supabase/tests/accounting-periods-reversals.acceptance.sql
```

The scaffold recreates the pre-398 `post_journal` body exactly: its `pg_get_functiondef` md5 is
`ae6001fda96d652a0f5a4eb97a4cd9ad`, the same value measured on live and on staging, which is what makes the
drift guard in 398 meaningful rather than decorative.

What the acceptance run proves: a balanced opening entry posts; an unbalanced one is refused; a duplicate event
retry returns the same journal and leaves one row; journals are stamped with the legal entity; a reversal posts the
mirror and links it; a journal cannot be reversed twice and a reversal cannot be reversed; the ledger still balances
afterwards; periods cannot overlap; posting into a closed period is blocked; reopening demands a reason and is
audited; and with no period defined the behaviour is unchanged.

Re-applying 398 is a clean no-op, and the down file restores `post_journal` to the pre-398 hash while leaving the
reversal journals in place so the ledger stays balanced.

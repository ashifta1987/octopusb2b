\set ON_ERROR_STOP off
\pset tuples_only on
\echo '═══ 1. balanced opening entry posts ═══'
select 'journal: ' || public.post_journal('Opening balance', jsonb_build_array(
  jsonb_build_object('account',(select id from ledger_accounts where code='cash:bank'),'debit',500000,'credit',0),
  jsonb_build_object('account',(select id from ledger_accounts where code='inv:stock'),'debit',0,'credit',500000)
), 'opening:2026', 'opening', 'opening_balance', null);

\echo '═══ 2. unbalanced entry is refused ═══'
select public.post_journal('Bad', jsonb_build_array(
  jsonb_build_object('account',(select id from ledger_accounts where code='cash:bank'),'debit',100,'credit',0),
  jsonb_build_object('account',(select id from ledger_accounts where code='inv:stock'),'debit',0,'credit',99)
), null, 'manual', null, null);

\echo '═══ 3. duplicate event retry returns the SAME journal (no double post) ═══'
select 'same id again: ' || public.post_journal('Opening balance retry', jsonb_build_array(
  jsonb_build_object('account',(select id from ledger_accounts where code='cash:bank'),'debit',500000,'credit',0),
  jsonb_build_object('account',(select id from ledger_accounts where code='inv:stock'),'debit',0,'credit',500000)
), 'opening:2026', 'opening', 'opening_balance', null);
select 'journal rows (must be 1): ' || count(*) from journals where idempotency_key='opening:2026';

\echo '═══ 4. journals are stamped with the legal entity ═══'
select 'entity stamped: ' || (legal_entity_id is not null) from journals where idempotency_key='opening:2026';

\echo '═══ 5. reversal posts the mirror and links it ═══'
select 'reversal: ' || public.reverse_journal((select id from journals where idempotency_key='opening:2026'), 'wrong account used');
select 'linked: ' || (reversal_of is not null) from journals where reversal_of is not null;

\echo '═══ 6. a journal cannot be reversed twice ═══'
select public.reverse_journal((select id from journals where idempotency_key='opening:2026'), 'second attempt');

\echo '═══ 7. a reversal cannot itself be reversed ═══'
select public.reverse_journal((select id from journals where reversal_of is not null), 'reverse the reversal');

\echo '═══ 8. ledger still balances after the reversal ═══'
select 'debits=' || sum(debit_cents) || ' credits=' || sum(credit_cents) ||
       case when sum(debit_cents)=sum(credit_cents) then '  BALANCED' else '  OUT OF BALANCE' end from ledger_entries;

\echo '═══ 9. periods may not overlap ═══'
select 'period 1: ' || public.open_accounting_period((select id from legal_entities), 'Dec 2026', '2026-12-01','2026-12-31');
select public.open_accounting_period((select id from legal_entities), 'Overlap', '2026-12-15','2027-01-15');

\echo '═══ 10. posting into a CLOSED period is blocked ═══'
select public.close_accounting_period((select id from accounting_periods where label='Dec 2026'));
select public.post_journal('Into closed period', jsonb_build_array(
  jsonb_build_object('account',(select id from ledger_accounts where code='cash:bank'),'debit',100,'credit',0),
  jsonb_build_object('account',(select id from ledger_accounts where code='inv:stock'),'debit',0,'credit',100)
), null, 'manual', null, null);

\echo '═══ 11. reopening needs a reason ═══'
select public.reopen_accounting_period((select id from accounting_periods where label='Dec 2026'), 'no');

\echo '═══ 12. reopen with a reason works, and posting resumes ═══'
select public.reopen_accounting_period((select id from accounting_periods where label='Dec 2026'), 'audit adjustment approved by owner');
select 'posted after reopen: ' || public.post_journal('After reopen', jsonb_build_array(
  jsonb_build_object('account',(select id from ledger_accounts where code='cash:bank'),'debit',100,'credit',0),
  jsonb_build_object('account',(select id from ledger_accounts where code='inv:stock'),'debit',0,'credit',100)
), null, 'manual', null, null);

\echo '═══ 13. period close/reopen is audited ═══'
select action from audit_log order by id;

\echo '═══ 14. no period defined = unchanged behaviour (fails open) ═══'
select 'status for 2030 (null = no period): [' || coalesce(public.period_status((select id from legal_entities),'2030-06-01'),'null') || ']';

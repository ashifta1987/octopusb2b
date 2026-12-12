-- Aggregate evidence only. No PII, payment references, store domains or credentials.
with latest as (
  select id from public.wallet_reconciliation_runs order by run_at desc limit 1
), findings as (
  select f.* from public.wallet_reconciliation_findings f join latest on latest.id=f.run_id
), owners as (
  select warehouse_id,item_id,sum(on_hand_qty) qty,sum(reserved_qty) res
  from public.warehouse_stock_owners group by 1,2
), active_suppliers as (
  select s.id from public.suppliers s join public.supplier_switches w on s.id=w.supplier_id
  where s.verified and s.archived_at is null and w.portal_login and s.user_id is not null
)
select jsonb_build_object(
  'unbalanced_journal_currencies',(select count(*) from (
    select journal_id,currency from public.ledger_entries group by 1,2
    having sum(debit_cents)<>sum(credit_cents)) t),
  'account_currency_errors',(select count(*) from public.ledger_entries e left join public.ledger_accounts a
    on a.id=e.account_id where a.id is null or a.currency is distinct from e.currency),
  'latest_wallet_run',(select id is not null from latest),
  'open_high_findings',(select count(*) from findings where severity='high' and status='open'),
  'matching_mock_settlement_alerts',(select count(*) from findings f join public.payment_settlements s on s.id::text=f.ref_id
    where f.check_kind='settlement_missing_in_ledger' and s.provider='mock' and exists(
      select from public.payment_reconciliation_alerts a where a.provider=s.provider
      and a.provider_payment_id=s.provider_payment_id and a.status='open')),
  'invalid_stock',(select count(*) from public.warehouse_stock where reserved_qty<0 or on_hand_qty<reserved_qty),
  'owner_mismatches',(select count(*) from public.warehouse_stock s full join owners o using(warehouse_id,item_id)
    where s.item_id is null or s.on_hand_qty<>coalesce(o.qty,0) or s.reserved_qty<>coalesce(o.res,0)),
  'eligible_supplier_records',(select count(*) from active_suppliers),
  'active_shopify_connections',(select count(*) from public.store_connections where platform='shopify' and status='active'),
  'import_orgs',(select count(distinct org_id) from public.dropship_import_list),
  'import_orgs_with_shopify_and_rules',(select count(distinct i.org_id) from public.dropship_import_list i
    join public.store_connections s on s.org_id=i.org_id and s.platform='shopify' and s.status='active'
    join public.dropship_pricing_rules r on r.org_id=i.org_id and r.saved_at is not null),
  'push_jobs',(select count(*) from public.dropship_push_jobs),
  'open_pools',(select count(*) from public.pools where status='open'),
  'open_turnkey_projects',(select count(*) from public.tk_client_projects where status='open'),
  'turnkey_client_quotes',(select count(*) from public.tk_client_quotes)
) as audit;

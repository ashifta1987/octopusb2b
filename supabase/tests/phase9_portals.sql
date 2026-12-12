-- Staging only. Synthetic portal users and projects. Return counts only.
begin;
do $test$
declare
  buyer uuid:=gen_random_uuid();
  vendor uuid:=gen_random_uuid();
  org uuid;
  other_org uuid;
  project uuid;
  other_project uuid;
  supplier uuid;
  prod uuid; pool_id_test uuid; pledge uuid;
begin
  if (select value #>> '{}' from public.site_settings where key='app_environment') is distinct from 'staging'
    then raise exception 'Staging only'; end if;
  insert into auth.users(id,email,aud,role,instance_id)
    select x,x||'@phase9.example','authenticated','authenticated','00000000-0000-0000-0000-000000000000'::uuid
    from unnest(array[buyer,vendor]) x;
  insert into public.profiles(id,full_name) values(buyer,'Buyer fixture'),(vendor,'Supplier fixture') on conflict(id) do nothing;
  insert into public.organizations(name) values('Phase 9 buyer') returning id into org;
  insert into public.organizations(name) values('Phase 9 unrelated') returning id into other_org;
  insert into public.org_members(user_id,org_id) values(buyer,org);
  insert into public.tk_client_projects(org_id,title) values(org,'Buyer project') returning id into project;
  insert into public.tk_client_projects(org_id,title) values(other_org,'Other project') returning id into other_project;
  insert into public.suppliers(code,legal_name,country,verified,user_id)
    values('P9-'||left(vendor::text,8),'Portal supplier fixture','CN',true,vendor) returning id into supplier;
  insert into public.supplier_switches(supplier_id,portal_login) values(supplier,true)
    on conflict(supplier_id) do update set portal_login=true;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  if not exists(select 1 from public.tk_client_projects where id=project)
    or exists(select 1 from public.tk_client_projects where id=other_project) then raise exception 'Project visibility'; end if;
  begin
    perform public.tk_staff_quotes(project);
    raise exception 'Expected staff rejection';
  exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise; end if; end;
  begin
    perform public.ds_sup_orders();
    raise exception 'Expected supplier rejection';
  exception when raise_exception then if sqlerrm not like 'SUPPLIER_ONLY:%' then raise; end if; end;
  execute 'reset role';
  insert into public.products(supplier_id,external_id,division_id,slug,title,currency)
    values(supplier,buyer::text,public.division_id_of('POOL'),'phase9-'||buyer,'Sample fixture','USD') returning id into prod;
  insert into public.price_tiers(product_id,min_qty,unit_price_cents,currency) values(prod,1,100,'USD');
  insert into public.pools(product_id,supplier_id,target_qty,filled_qty,min_pledge,deadline_at,currency,division_id,status,deposit_pct)
    values(prod,supplier,100,0,1,now()+interval '7 days','USD',public.division_id_of('POOL'),'open',30) returning id into pool_id_test;
  perform public.post_journal('Phase 9 temporary funding',jsonb_build_array(
    jsonb_build_object('account',public.cash_account('USD'),'debit',1000,'credit',0),
    jsonb_build_object('account',public.wallet_account(org,'USD'),'debit',0,'credit',1000,'org',org)), 'phase9-'||org);
  execute 'set local role authenticated';
  begin
    perform public.join_pool(pool_id_test,2);
    raise exception 'Expected variant rejection';
  exception when raise_exception then if sqlerrm<>'VARIANT_REQUIRED' then raise; end if; end;
  pledge:=public.join_pool(p_pool=>pool_id_test,p_qty=>2,p_variant=>'Standard',p_pay_source=>'wallet');
  begin
    perform public.join_pool(p_pool=>pool_id_test,p_qty=>2,p_variant=>'Standard',p_pay_source=>'wallet');
    raise exception 'Expected duplicate rejection';
  exception when raise_exception then if sqlerrm<>'ALREADY_PLEDGED' then raise; end if; end;
  execute 'reset role';
  if public.wallet_available(org,'USD') is distinct from 940 or not exists(select from public.pool_pledges
    where id=pledge and org_id=org and qty=2 and variant='Standard' and status='paid' and deposit_minor=60)
    then raise exception 'Unexpected pledge or debit'; end if;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',vendor,'role','authenticated')::text,true);
  if public.ds_sup_orders()->'orders' is distinct from '[]'::jsonb then raise exception 'Supplier order isolation'; end if;
  execute 'reset role';
  update public.supplier_switches set portal_login=false where supplier_id=supplier;
  execute 'set local role authenticated';
  begin
    perform public.ds_sup_orders();
    raise exception 'Expected disabled portal';
  exception when raise_exception then if sqlerrm not like 'SUPPLIER_ONLY:%' then raise; end if; end;
  execute 'reset role';
end;
$test$;
select true as portal_checks_passed;
rollback;

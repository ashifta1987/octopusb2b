-- Keep historical collection points readable. Check active status at write time.
create function public.wh_check_collection_site() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.warehouses where code=new.warehouse_code and status='active' for share;
  if not found then
    raise exception 'NOT_READY: This pickup warehouse is inactive. Contact the warehouse team before proceeding.';
  end if;
  return new;
end $$;
revoke all on function public.wh_check_collection_site() from public, anon, authenticated;
create trigger wh_collection_active_site before insert or update of warehouse_code, collection_date, booked_at, released_at, ready_at
on public.ds_collections for each row execute function public.wh_check_collection_site();

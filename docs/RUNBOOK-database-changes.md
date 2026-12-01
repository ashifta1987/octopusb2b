# Runbook — database changes, extensions and Postgres upgrades

## Function permissions baseline (since migration 278)

A new function is **private by default**. Only `postgres` and `service_role` can execute it.
If signed-in users must call it, the same migration must say so explicitly:

```sql
revoke all on function public.my_fn(args) from public, anon;
grant execute on function public.my_fn(args) to authenticated;
```

A missing grant shows up as `permission denied for function …` for signed-in users while the service role works.
That is a missing grant, not a broken permission check.

## Releasing 277 + 278 to live

Apply them as one unit so there is no window where new functions are PUBLIC-executable:

```sh
node scripts/db-migrate.mjs --live --one-transaction
```

Afterwards, run a probe inside a rolled-back transaction:
1. `create function public.zz_probe() returns int language sql as 'select 1'`
2. Read its `proacl`. Expected: `{postgres=X/postgres,service_role=X/postgres}`.

## Checklist — after installing ANY extension, or after a Postgres upgrade

Since 278, functions created by `postgres` get no PUBLIC EXECUTE in any schema, extension functions included.
Failure mode: the extension works for the service role and fails for signed-in users.

- [ ] List the functions of the new or upgraded extension and their grants:
      ```sql
      select p.oid::regprocedure, p.proacl
        from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e'
        join pg_extension e on e.oid = d.refobjid
       where e.extname = '<extension>';
      ```
- [ ] Wherever signed-in users (RLS policies, defaults, RPCs) need a function, grant it explicitly to `authenticated`, and to `anon` only if public pages need it.
- [ ] Re-check the extensions already in `public`: `pg_trgm` (search) and `pg_net` (outbound calls from cron jobs).
- [ ] After the pending Postgres upgrade (off 17.11.0.016), recheck all of the following:
  - extension function grants;
  - `pg_default_acl` for role `postgres`, which must still carry the global function entry from 278;
  - the new-function probe above.
- [ ] Smoke test as a signed-in customer and as staff, not only with the service role.

## Known residual

`supabase_admin` has its own public-schema function default, which grants anon and authenticated.
- Migrations run as `postgres`, so they are covered.
- A function created as `supabase_admin` would still come out open.
- Changing that default needs superuser.

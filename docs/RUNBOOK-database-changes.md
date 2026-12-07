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

## Integration batch 1 release (migrations 276–282 + app code)

**When:** in a window when warehouse and finance staff are working and someone is watching. Failures in this batch
surface through people (permission errors, a search that returns nothing), not alerts.

**Order: code first, then database.** Every code change works against the database before 276–282:
- The finance overdue action already uses the service role.
- The new safe-tracking calls simply return no events until 279 exists. That is a gap of minutes, not a leak.

The reverse order would break the finance overdue button: old code plus 277 gives permission denied.

1. **Pre-flight, read-only on live.** The last migration must be 275. The "before" bodies in the down files must equal
   live's current functions (checked 2 Dec 2026: all 9 match).
2. **Merge `fix/integration-batch1` to `main`.** Wait for the production build and check that the main pages load.
   Note the previous production deployment as the app rollback target.
3. **Apply the database:** `node scripts/db-migrate.mjs --live --one-transaction`. All seven commit together or none
   do, so 277 and 278 can never be split.
4. **Checks, read-only.** Do NOT run the fixture tests on live: their writes roll back, but they still use up
   WS-/SHP- numbers.
   - the two system functions are refused for `authenticated`;
   - the new-function probe gives `{postgres=X,service_role=X}`;
   - `company_name` is NOT NULL;
   - the 4PX row reads `Other`.
5. **Staff smoke test:** a warehouse Orders search by WO- and by WS-. Finance must not press "Run overdue check" just
   to test it: on live it really blocks customers.

**Rollback rules: undo the one migration that is failing, never the whole batch in reverse.**
- **277 + 278 are never undone.** Undoing them reopens the open functions, which is the live security hole this batch
  closes. If the finance button fails, fix the code or the permission; don't undo the revoke.
- **276, 280, 282:** each can be undone on its own; nothing else depends on them. Code and database can roll back in
  either order: 282's code is only the search-box wording.
- **279 and 281 have no safe half-rollback.**
  - Rolling back the app while they stay: carrier text and numbers come back in the merchant API, the assistant and the
    shipping board, which read the tables directly. The carrier-number lookups from the merchant API and the assistant
    also come back.
  - Undoing the migration while the app stays: they come back on the public /t/ page, in the store push and in the
    merchant CSV.
  - So an app rollback of this release also needs `down/…279` and `down/…281`, or a fix-forward.
  - While live has no dropship shipments (2 Dec 2026: zero) either half is harmless. Check
    `select count(*) from shipments where store_order_id is not null` plus `wh_shipments` before choosing.
- **App rollback with 277 applied:** the old finance action calls the overdue job as the signed-in user and gets
  permission denied. That is a broken button, not a hole; fix forward.

## Product purchase cost must be recorded before the product's first paid order

**Rule:** record every Octopus-stocked product's purchase cost (finance: *Record stock purchase*,
`ds_record_stock_purchase`) **before the first order containing it is paid**. A cost recorded afterwards never corrects
that order, so its margin is wrong for good.

Why:
- Goods cost is stamped on the order once, at payment. The revenue split (trigger `trg_cc_split_revenue_entry` →
  `cc_split_revenue_entry`, migration 305) calls `cc_capture_costs`. That writes one `ds_order_costs` row and returns the
  same row on every later call.
- The cost it uses is `ds_stock_cost.avg_unit_cost_cents` (written only by `ds_record_stock_purchase`). Failing that it
  uses `product_costs.supplier_cost_cents`. Failing both it uses **0**, with `goods_cost_basis = 'none'`, and then no
  `cogs:dropship:goods` line posts at all.
- Receiving stock into the warehouse does **not** record its cost. A stock purchase does **not** add stock. Do both.
- The moving-average basis is used up per unit sold (`qty_basis`). Record new purchases before the recorded quantity
  runs out, or later orders fall back to 0 as well.

Check before a product's first order: `select * from ds_stock_cost where item_id = '<item>' and qty_basis > 0` returns a row.
To find orders already stamped with no cost: `select * from ds_order_costs where goods_cost_basis = 'none'`.

# Shopify order intake — mother side (branch feat/shopify-order-intake, commit 545d0f8)

Worktree: /Users/ashifabdulkhadar/.gemini/antigravity/brain/756a3ef8-3acb-44d8-b17c-4eee42193875/scratch/mother-orders (from origin/main a94a8b8). Pushed; no PR opened. The feature/pricing-v2 checkout was not touched. No LIVE access, .env.live never read.

## Migration
`supabase/migrations/20261101000358_shopify_order_intake.sql` + `down/20261101000358_shopify_order_intake.down.sql`.
358 is the next free number: 357 is the highest in use on any branch (343-357 all checked across refs/heads, refs/remotes and every local worktree's migrations dir). It depends only on objects from main's migrations up to 353 (store_connections 240/250, dropship_*_links 240, ds_order_intake/channel_cancel/err/stock_short 245/297, dropship_channel_tasks 245/260, c1_active_connection 260, ds_fx_for 240, write_audit 001).

DDL:
1. `store_orders.store_connection_id uuid NULL REFERENCES store_connections(id) ON DELETE SET NULL`. Why SET NULL: every other operational reference to a store connection uses it (webhook_inbox, dropship_channel_tasks); disconnecting keeps the row anyway; an order must outlive its store link.
2. `store_orders.external_parent_order_id text NULL` (CHECK: not blank, at most 255 chars). For Shopify it holds the Order GID.
3. `CREATE UNIQUE INDEX store_orders_connection_ext_uidx ON store_orders (store_connection_id, external_order_id) WHERE store_connection_id IS NOT NULL`. This is the per-store idempotency key. Because store_connection_id is its leading column, it also covers the FK, so I did not add a separate plain index.
4. Backfill: sets store_connection_id only where the org has exactly ONE connection (any status) on the order's channel. On staging it matched 0 of 17 rows.
5. `ds_order_channel_task` replaced: the store task now uses the order's own `store_connection_id` first, then falls back to `c1_active_connection` as before. Without this, two Shopify stores in one org would send every task to the newest store. The down script restores the 260 body word for word.
6. New functions, all SECURITY DEFINER, `search_path=public`, revoked from public/anon/authenticated, granted to service_role only: `ds_shopify_fulfillment_request(text, jsonb, text)`, `ds_shopify_cancellation_request(text, text, text)`, `ds_shopify_order_outcome(uuid)`.

## Uniqueness decision
The old key `store_orders_org_channel_ext_uidx (org_id, channel, external_order_id)` is left as it is. On the Shopify path, external_order_id is the **FulfillmentOrder GID**. Shopify GIDs are unique across all shops, and the FO is the unit Shopify asks us to fulfil, cancel and track. The order name ("#1001") goes in external_order_name, which is not unique; the Order GID goes in external_parent_order_id. So two stores in one org with the same order number (even the same Order GID) cannot collide, and no index is dropped or relaxed. The new partial unique index adds the per-store key. If an FO GID ever showed up for a different store, the RPC rejects it with ORDER_CONFLICT.

Bonus: the claim on the 357 branch (`c1_shopify_task_claim`) returns `so.external_order_id`, which is now the FO GID — exactly what `fulfillmentCreate` needs.

## RLS verification
- No policy or grant on store_orders was changed. The only policy is store_orders_read (SELECT, `my_org_ids()` or DS/finance staff).
- The new columns are not granted to authenticated, because column grants are explicit.
- On staging, before and after the persistent apply, the md5 of the store_orders policies and of the authenticated/anon column privileges (40 rows) was **identical**. RLS stays on (relrowsecurity=true), and the row count was unchanged (17).
- The DB test confirms another org sees 0 of org A's Shopify orders, a signed-in user gets "permission denied" on the RPC, and anon has nothing.

## RPC behaviour (ds_shopify_fulfillment_request)
1. Resolves the shop: `shop_domain` → the active Shopify store_connection. Unknown or inactive → `{ok:false, code:'STORE_NOT_CONNECTED'}`.
2. Takes `pg_advisory_xact_lock('ds-shopify-fo:'||conn||':'||fo)`.
3. If there is already an order for (conn, FO), returns `already:true` with the same outcome. Orders recorded before the connection id was known are matched on (org, 'shopify', FO) and adopted.
4. Validates. Reject TRUNCATED; reject INVALID_ADDRESS when it is missing a name (first or last), address1, city or a 2-letter country_code (no email needed); reject CURRENCY_MISMATCH. A bad quantity, shop or GID raises INVALID_INPUT.
5. Maps lines by `variant_gid` → this store's own `dropship_variant_links` (product link of this connection and org, status linked). Any line that does not map → reject UNMAPPED_LINE.
6. FX: for non-USD orders, `ds_fx_for` gives the rate and fx = 1/rate. No rate → reject FX_RATE_MISSING.
7. Calls the **existing `ds_order_intake(org,'shopify',order)`** inside a sub-transaction. Landed cost, wallet charge (key `ds-charge:<so>`), reservation on payment and holds are all the mother rules.
   - The order turns out to be short of stock (existing `ds_order_stock_short`) or partly not visible → the sub-transaction is rolled back and the result is reject OUT_OF_STOCK / PRODUCT_UNAVAILABLE. Nothing is recorded or charged.
   - Intake refuses on purpose (FEATURE_OFF, DROPSHIP_PAUSED, KYC_NOT_VERIFIED, NO_RATE_SET, BUYER_PRICE_MISSING…) → reject with intake's code and message.
   - A business exception (P0001) raised deeper → reject with its code. Any other SQLSTATE propagates, and the route answers 503.
8. On accept, sets store_connection_id and external_parent_order_id, then works out hold_reason: paid → null; WALLET_INSUFFICIENT → `INSUFFICIENT_BALANCE`; an intake hold → `upper(hold_code)` (DELIVERY_CHOICE, ADDRESS, HIGH_RISK); any other unpaid state → `AWAITING_PAYMENT`. The message is merchant-safe and includes the DSO number.
9. A repeat for an order cancelled since then → reject ORDER_CANCELLED.
10. `write_audit('ds_shopify.fulfillment_request', ...)` records ids and codes only: org, connection, FO GID, webhook_id, store_order_id, already, decision, code, hold_reason.

## RPC behaviour (ds_shopify_cancellation_request)
1. Same shop resolution and lock as above.
2. Finds the order by (conn, FO). None → accepted, store_order_id null. Already cancelled → already:true, accepted.
3. Otherwise calls the **existing `ds_order_channel_cancel(org,'shopify',FO,'Cancellation requested in Shopify')`** → `ds_order_cancel_core`. Packing started → refused with the existing reason; otherwise cancelled with wallet refund (`ds-refund:<so>`), credit note and stock release.
4. The resulting accept_cancellation / reject_cancellation store task is marked done, because the app answers Shopify synchronously.
5. A repeated refusal returns already:true.
6. Audited with ids and codes only.

## Routes
`app/api/internal/dropship/shopify/fulfillment-request/route.ts` and `cancellation-request/route.ts`, with shared code in `lib/dropship-shopify-orders.ts`.
- Auth: `checkInternalApp` → 401.
- Body limited to 64 KB; JSON parsed and validated with zod (`contract_version` literal 1, shop regex, GID regexes for FulfillmentOrder / Order / FulfillmentOrderLineItem / ProductVariant, 1–250 lines, quantity 1–10000, ISO currency/country codes, string size caps). Any failure → 400 INVALID_INPUT, listing field paths only, never values.
- Unknown keys (email) are stripped by zod. The note, titles and SKUs are not forwarded (explicit `toRpcRequest`).
- RPC result mapping: `INVALID_INPUT:` → 400; STORE_NOT_CONNECTED → 409; any other error or an empty result → 503 TRY_LATER; otherwise 200 with exactly the contract shape.
- `traceLog` lines carry shop, FO id, decision, code, hold_reason and store_order_id only.

## Contract deviations (mother rules won)
1. **No SKU fallback.** `dropship_variant_links` has the rule "orders are matched by these IDs, never by SKU" (comment since 240). Lines match by variant_gid only, scoped to this store. SKU is accepted in the request but ignored.
2. **OUT_OF_STOCK.** The mother rule records a stock-short order ON HOLD (stock_shortage). To honour "reject, nothing recorded" without a second stock system, I call intake and, if the existing `ds_order_stock_short` says short, roll intake back and reject. The stock rule itself is unchanged.
3. **hold_reason values other than INSUFFICIENT_BALANCE can occur:** AWAITING_PAYMENT (auto-pay off, or any non-wallet charge refusal), DELIVERY_CHOICE (no rate card, so intake falls back to Self ship), ADDRESS (the stricter `ds_order_address_problem`, e.g. US ZIP format), HIGH_RISK. All are decision accept.
4. **Extra reject codes:** CURRENCY_MISMATCH, FX_RATE_MISSING, PRODUCT_UNAVAILABLE, ORDER_CONFLICT, ORDER_CANCELLED, plus intake's own codes (FEATURE_OFF, DROPSHIP_PAUSED, KYC_NOT_VERIFIED, NO_RATE_SET, BUYER_PRICE_MISSING, …).
5. **Rejects are not stored,** so a repeat of a rejected request is re-evaluated (already:false). This lets a merchant fix an address in Shopify and resubmit.
6. **Merchant cancellation message:** checked for size, but neither stored nor logged (it can name the buyer). The fixed reason "Cancellation requested in Shopify" is stored instead.
7. **Body too large → 400 INVALID_INPUT,** not 413, to stay inside the contract's status list.
8. **Missing `buyer_unit_price_minor` → reject BUYER_PRICE_MISSING.** This is the existing customs-value rule.

## Staging apply (option B)
Command: `node scripts/db-migrate.mjs --staging`, run from a temporary copy of the tree whose migrations dir excludes main's 351/352/353. A pending check first confirmed that only 358 was pending.

Output:
```
→ 20261101000358_shopify_order_intake.sql … ok
```

`_migrations` records 358 at 2026-12-11 15:13:44 IST. Main's 351-353 are still NOT applied; staging still has only fx/rate-approval's nov9 351-353.

Read-only post-apply check:
- Both columns exist (uuid NULL, text NULL).
- FK `store_orders_store_connection_id_fkey ... ON DELETE SET NULL`.
- Both unique indexes are present.
- The 3 functions: secdef, `search_path=public`, ACL `{postgres=X, service_role=X}`.
- Policy and column-grant hashes identical before and after.
- 0 rows backfilled.

## Test commands and results
| Command | Result |
|---|---|
| `pnpm exec eslint .` | exit 0 — 0 errors, 25 warnings, all in pre-existing files (none in mine) |
| `pnpm exec tsc --noEmit -p .` | exit 0 |
| `pnpm exec vitest run` (full) | 141 files, **1495/1495 passed** |
| `pnpm exec vitest run tests/unit/shopify-order-intake.test.ts` | **28/28 passed** |
| `node supabase/tests/shopify-order-intake.test.mjs` (staging, one rolled-back txn) | **35/35 passed**, both before and after the persistent apply |
| `node scripts/check-migration-roundtrip.mjs 20261101000358_shopify_order_intake.sql` | "up → down schema diff is EMPTY (72462 schema items)" — both before and after the apply |
| `node supabase/tests/conn-s1-runtime.test.mjs` | 56/56 passed |
| `node supabase/tests/conn-s2b-push.test.mjs` | 24/24 passed |
| `node supabase/tests/self-ship.test.mjs` | 34/34 passed |
| `node supabase/tests/ds8-dropship.test.mjs` | 33 passed, 14 failed — **pre-existing** (see below) |

The 28 unit tests cover:
- 401 (missing or wrong secret)
- accept, with the explicit field list (no email, note, title or SKU)
- duplicate → already
- UNMAPPED_LINE, OUT_OF_STOCK, INVALID_ADDRESS, TRUNCATED
- insufficient balance → accept + hold
- a variant-less line goes to the RPC (no 400)
- 409 STORE_NOT_CONNECTED
- 11 kinds of 400 (bad JSON, version, shop, GIDs, quantity 0, 0 or 251 lines, currency, missing truncated, more than 64 KB)
- RPC INVALID_INPUT → 400; deadlock or empty result → 503
- cancellation: accepted, rejected, unknown, repeat, 409, 400, 503
- after every test, no buyer name, street, phone or email appears in any console output

The 35 DB checks cover:
- structure, FK, indexes, grants, policy unchanged, no column grants
- backfill (down → legacy orders → up inside the txn): the org with one connection gets it, the org with two stays null
- two stores, same "#1001" and same Order GID → two orders, each on its own store
- funded org: paid through the existing wallet rule, exactly one `ds-charge` journal
- duplicate → already, still one order and one charge
- the unique index refuses a second row
- UNMAPPED_LINE, including a variant linked only in the org's other store
- INVALID_ADDRESS, TRUNCATED
- OUT_OF_STOCK with intake rolled back; zero orders recorded across all refusals
- unknown and disconnected shop → STORE_NOT_CONNECTED; bad FO GID → INVALID_INPUT
- empty wallet → accept, hold INSUFFICIENT_BALANCE, unpaid, no charge journal; its repeat → already
- cancellation of an unknown FO → accepted
- cancellation before packing: accepted, one refund journal, wallet +2378, stock reserve 1 / release 1, store task done and tied to store 2 (not the org's newest store); repeat → already with no second refund
- after packing → refused with the existing reason; its repeat → already
- RLS across orgs
- 15 audit rows, none containing personal data

**ds8 is pre-existing.** I ran the same ds8 checks with 358 rolled back inside the transaction (scratch runner `.../36ac5153-.../scratch/ds8-without-358.mjs`): 33 passed / 14 failed, an **identical failure list**. The cause is staging drift: staging's `ds_order_charge_core` comes from the unmerged feature/pricing-v2 (338) and returns AUTOPAY_MANDATE_REQUIRED, so ds8's auto-pay checks fail. My DB test adds a `wallet_mandates` fixture, only when that table exists, so main's rules are what it exercises.

Concurrency: the RPC serialises on an advisory lock per (connection, FO), and the partial unique index is the hard stop. The DB test proves the duplicate path and the index. A true two-connection race test would need committed fixtures on shared staging, so it was not run.

## Incident (resolved)
Running two DB scripts at the same time — each does the 358 down/up inside a rolled-back transaction — plus one client ETIMEDOUT left 2 of my own pooled sessions idle-in-transaction holding store_orders locks. This blocked staging pg_cron (`process_dropship_domain_events`, `ds_order_jobs`, `job_connector_sync`) for about 3 minutes. I stopped my local processes and ran pg_terminate_backend on exactly those 2 sessions of mine (their transactions only rolled back test work). The cron jobs then ran and no idle-in-transaction sessions remained. 358 stayed applied. All later runs were sequential.

## Files changed
- supabase/migrations/20261101000358_shopify_order_intake.sql
- supabase/migrations/down/20261101000358_shopify_order_intake.down.sql
- lib/dropship-shopify-orders.ts
- app/api/internal/dropship/shopify/fulfillment-request/route.ts
- app/api/internal/dropship/shopify/cancellation-request/route.ts
- tests/unit/shopify-order-intake.test.ts
- supabase/tests/shopify-order-intake.test.mjs

## Blocks / to know before production
1. **Live needs 358 applied** (`db-migrate --live`, owner-run), plus the adapter deployed with the same OCTOPUS_INTERNAL_CONNECT_SECRET.
2. **pricing-v2 interaction.** pv2's `ds_order_charge_core` picks the mandate store as "newest active connection of org+channel" and needs an auto-debit mandate. Once pv2 merges, it should read `store_orders.store_connection_id`. Note that intake charges before my wrapper sets store_connection_id (same transaction), so a per-store mandate would need intake to accept the connection id. On pv2 staging, Shopify orders without a mandate are accepted with hold_reason AWAITING_PAYMENT.
3. **Main numbering (corrected 11 Dec 2026).** Production already applied main's 351/352/353 under those names, so they must NOT be renumbered (the renumbering branches must not merge). Only staging differs: it has fx/rate-approval's nov9 351-353 instead. See docs/shopify-order-intake-release-plan.md.
4. **Live data.** Live orders from orgs with 2+ Shopify connections stay store_connection_id NULL; the RPC adopts them on the next request for the same FO GID. Pre-existing live Shopify orders, if any, used other external ids and are not affected.
5. **Rate cards and FX.** Accept/charge needs an active rate card for the destination (otherwise DELIVERY_CHOICE hold or NO_RATE_SET reject) and a dropship_fx_rates row for non-USD buyer currencies (otherwise reject FX_RATE_MISSING).
6. **Not done here:** the adapter side. Accepted orders' `send_tracking` tasks are claimed via the 357 branch, which is unmerged.

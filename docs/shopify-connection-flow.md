# Shopify connection flow (octopusb2b ↔ Octopus Dropship Shopify app)

Status: **current** (deployed design, "Option A", confirmed 11 Dec 2026). This document describes how a Shopify store is
attached to an Octopus company today. Where older comments or migration headers disagree with it, this document wins.

## Who holds what

| Party | Holds | Never holds |
| --- | --- | --- |
| Octopus Dropship Shopify app (separate Remix deployment, `SHOPIFY_APP_URL`) | Shopify API key/secret, OAuth / token exchange, the store's **offline access token** (and refreshes it — offline tokens expire hourly), the receipt signing key | The organisation a store belongs to; database credentials for octopusb2b's Supabase |
| octopusb2b (this repo) | The merchant's signed-in session (organisation), `store_connections` rows, push job queue | **Any Shopify access token.** Since 8 Dec 2026 no token crosses to octopusb2b; nothing seals or stores one |
| Both | `OCTOPUS_INTERNAL_CONNECT_SECRET` (≥ 32 chars, same value on both deployments), used as a Bearer secret in both directions | — |

## Sequence

```mermaid
sequenceDiagram
  participant M as Merchant (browser)
  participant S as Shopify admin
  participant A as Shopify app (SHOPIFY_APP_URL)
  participant P as octopusb2b portal
  participant DB as Supabase (service role)

  M->>S: Install Octopus Dropship
  S->>A: OAuth / token exchange
  A->>A: Keep offline token, create fulfilment service + location
  M->>A: Press "Continue to Octopus" (embedded app)
  A->>A: Mint short-lived signed receipt naming the shop
  A-->>M: Open /account/dropship/stores/finish?receipt=...&shop=x.myshopify.com
  M->>P: GET finish page (requireDropshipV2Merchant: must be signed in)
  P-->>M: "Connect x.myshopify.com to <your company>?"
  M->>P: Submit form (server action finishShopifyConnect)
  Note over P: org = session.org.id (never from the link or the app)
  P->>DB: as the merchant: dropship_feature_on('stores'), dropship_merchant_any_org(), ds_settings_page().my_role
  Note over P: feature on, same org, role owner/manager, else FEATURE_OFF / ROLE_FORBIDDEN
  P->>A: POST /api/internal/install/claim {receipt} (Bearer OCTOPUS_INTERNAL_CONNECT_SECRET)
  A-->>P: {ok, shop_domain, scopes, shop_name, currency, external_store_id, location_id, fulfillment_service_id}
  P->>P: validate the answer (ClaimSchema), else CLAIM_INVALID
  P->>P: shop_domain must equal the shop on the form, else SHOP_MISMATCH
  P->>DB: rpc s5_connection_activate(p_org = session org, ids from the claim)
  DB-->>P: store_connections.id
  P-->>M: Redirect /account/dropship/stores?connected=x.myshopify.com
```

After that, octopusb2b only queues push jobs and wakes the app (`lib/dropship-push-wake.ts` →
`POST ${SHOPIFY_APP_URL}/api/internal/push/run`, carrying no job and no token). The app claims jobs through
`/api/internal/dropship/shopify/push/claim` (`ds_push_claim_for_shop`, migration 342) and runs them with the token it holds.
Uninstall arrives via `/api/internal/dropship/shopify/disconnect`.

Code:

- `app/account/dropship/stores/finish/page.tsx` — confirmation page, error messages.
- `app/account/dropship/stores/finish/actions.ts` — `finishShopifyConnect`, the only place a Shopify store is attached to an org.
- `app/account/dropship/stores/finish/claim.ts` — `ClaimSchema` (zod), app error-code allowlist, `roleAllowsSetup`.
- `lib/api/internal.ts` — `checkInternalApp`, guard for the app → octopusb2b internal routes.
- `lib/dropship-push-wake.ts` — octopusb2b → app wake call.
- Tests: `tests/unit/shopify-connect-finish.test.ts`.

## Authorisation (before the app is contacted)

Runs with the merchant's own user-scoped Supabase client, using RPCs already granted to `authenticated` (no new SQL):

1. `dropship_feature_on('stores')` must be `true` — the rule `ds_feature_guard('stores')` enforces. Otherwise `FEATURE_OFF`.
2. `dropship_merchant_any_org()` must equal the session organisation (the role below is resolved for that org).
3. `ds_settings_page().my_role` (from `ds_team_role`) must allow `setup` under the `ds_role_allows` rule of migration 247:
   `owner` or `manager`. `support`, an unknown value, a missing role, or a different org → `ROLE_FORBIDDEN`.
   `ds_assert_role` itself is service-role only, so it cannot be called from the merchant session; the same
   `ds_settings_page().my_role` pattern is used by `uploadLogoAction` (`app/account/dropship/ds12-actions.ts`).
   Unlike `ds_assert_role`, a missing role is refused, because activation runs with the service role.
4. Any of these RPCs failing → `ACCESS_CHECK_FAILED` (fails closed). `ds_settings_page` itself requires the `settings`
   feature (on in the early-access defaults).

## Contracts

### octopusb2b → app: `POST ${SHOPIFY_APP_URL}/api/internal/install/claim`

- Headers: `Authorization: Bearer ${OCTOPUS_INTERNAL_CONNECT_SECRET}`, `Content-Type: application/json`.
- Request: `{ "receipt": "<string, 1..1024 chars>" }`.
- Success (2xx), validated by `ClaimSchema` (unknown keys stripped; every field except `shop_domain` may be null):
  `shop_domain` `^[a-z0-9][a-z0-9-]*\.myshopify\.com$`; `scopes` ≤ 50 × `^[a-z_]{1,64}$`; `shop_name` ≤ 255 chars;
  `currency` `^[A-Z]{3}$`; `external_store_id` `gid://shopify/Shop/<n>`; `location_id` `gid://shopify/Location/<n>`;
  `fulfillment_service_id` `gid://shopify/FulfillmentService/<n>` optionally followed by `?id=true`. Anything else → `CLAIM_INVALID`.

  ```json
  {
    "ok": true,
    "shop_domain": "mystore.myshopify.com",
    "scopes": ["write_products", "..."],
    "shop_name": "My Store",
    "currency": "USD",
    "external_store_id": "gid://shopify/Shop/1",
    "location_id": "gid://shopify/Location/2",
    "fulfillment_service_id": "gid://shopify/FulfillmentService/3"
  }
  ```

  **Never a token.** The action copies only the eight fields above into the RPC; any other field the app might send
  (for example an `access_token`) is dropped, never logged and never returned to the browser (tested).
- Refusal (non-2xx): `{ "ok": false, "code": "<CODE>" }`. Only `RECEIPT_EXPIRED`, `RECEIPT_INVALID`, `NOT_INSTALLED`,
  `NO_TOKEN`, `SHOP_UNREADABLE` are passed to the finish page; any other code becomes `CLAIM_REFUSED`. Logged once as
  `shopify_claim_refused`.
- Timeout: 15 s, after which the action reports `APP_UNREACHABLE`.

### octopusb2b → database: `s5_connection_activate` (migration 283)

`(p_org uuid, p_shop_domain text, p_shop_name, p_currency, p_external_store_id, p_scopes text[], p_location_id,
p_fulfillment_service_id) → uuid`. Service role only. Idempotent: the same org + shop returns the same connection id and
overwrites the location / fulfilment-service ids (Shopify deletes them on uninstall, so a reinstall brings new ones).
Raises `ALREADY_LINKED` if another org holds an active connection for the shop; the store-limit trigger raises `PLAN_LIMIT`.

## Error codes (shown on the finish page as `?error=CODE`)

| Code | Source | Meaning |
| --- | --- | --- |
| `NO_COMPANY` | action | Signed-in user has no organisation |
| `RECEIPT_INVALID` | action / app | Receipt missing, blank or over 1024 chars; or the app could not verify it |
| `RECEIPT_EXPIRED` | app | Receipt is past its lifetime — start again from Shopify |
| `NOT_INSTALLED` | app | The app is no longer installed on that shop |
| `NO_TOKEN` | app | The app has no usable access to that shop — reinstall |
| `SHOP_UNREADABLE` | app | The app could not read the shop from Shopify — try again |
| `FEATURE_OFF` | action | The `stores` Dropship feature is off |
| `ROLE_FORBIDDEN` | action | Team role does not allow `setup` (only owner / manager), or the role belongs to another company |
| `ACCESS_CHECK_FAILED` | action | The authorisation RPCs could not be read |
| `CLAIM_INVALID` | action | The app's success answer failed validation |
| `SHOP_INVALID` | action | `shop` is not a `*.myshopify.com` address |
| `SHOP_MISMATCH` | action | The app redeemed the receipt for a different shop than the page showed |
| `NOT_CONFIGURED` | action | `SHOPIFY_APP_URL` or `OCTOPUS_INTERNAL_CONNECT_SECRET` (≥ 32 chars) missing on octopusb2b |
| `APP_UNREACHABLE` | action | Network error, 15 s timeout, or an unparseable answer from the app |
| `CLAIM_REFUSED` | action | The app refused with no code, or a code not on the allowlist |
| `ALREADY_LINKED` | database | Store is connected to another Octopus company |
| `PLAN_LIMIT` | database | The plan's connected-store limit is reached |
| `ACTIVATE_FAILED` | action / database | Activation failed or returned no id |

Codes from `s5_connection_activate` other than `ALREADY_LINKED` / `PLAN_LIMIT` are shown with a generic message.

## Why the `s5_connect_start` state design was superseded (3 Dec 2026)

Migration `20261101000283_ds_shopify_connect_step5.sql` originally planned: the merchant calls `s5_connect_start(shop_domain)`
in the portal, which issues a one-time state carrying their org through the Shopify install; the app later redeems it with
`c2_connect_claim('shopify', state)` and calls `s5_connection_activate`.

That state is keyed on a **shop domain the caller merely types**. Anyone could mint a state for a store they do not own and
leave it waiting; when the real owner later installed the app, their store would attach itself to the stranger's company.
The deployed flow removes that possibility: the organisation is taken from the signed-in session at the moment the merchant
confirms, and the receipt (signed by the app after a real install) only names the shop.

Consequences:

- `s5_connect_start` is **not used for Shopify** (no caller in `app/` or `lib/`). It remains in the database and is still
  granted to `authenticated`; it can be dropped in a later migration.
- `c2_connect_claim` / `c2_connect_start` remain in use for the other platforms (WooCommerce approval links, Magento /
  PrestaShop pasted keys — `lib/connectors/key-connect.ts`, `lib/connectors/woocommerce-connect.ts`), not for Shopify.

## Historical notes in applied migrations

Migration 283's header says the access token "is sealed by the token box (lib/crypto/token-box.ts) into store_credentials
by the internal connect endpoint", and the SQL comment on `s5_connection_activate` says the same. Both are **historical and
superseded**: there is no internal connect endpoint, and since 8 Dec 2026 (`2f1cb79`, migration 342) octopusb2b never
receives a Shopify token. The migration file is left unchanged because it is applied history; a future migration may update
the function comment (`comment on function ...`) if desired. `store_credentials` rows for Shopify connections can exist only
from before 8 Dec; the disconnect route deletes them as cleanup.

`lib/connectors/platforms.ts` lists the Shopify requirements on octopusb2b as `SHOPIFY_APP_URL` and
`OCTOPUS_INTERNAL_CONNECT_SECRET` (what the code actually reads). `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`,
`SHOPIFY_API_VERSION` and `CONNECTOR_TOKEN_KEY` are not used by any Shopify code path in this repo.

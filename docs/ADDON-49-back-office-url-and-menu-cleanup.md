# Add-on 49: Back office menu context and the /admin → /office move

**Two independent tasks, two PRs.** Part 1 fixes the Dropshipping section menu swapping to Warehouse OS mid-click. Part 2 moves Customers out of `/admin` into `/office` and is the template every later module copies. Do them in either order; they touch different files.

Background: `docs/hostoctopus-audit-2026-11-08.md` and the Back Office URL audit (Dec 2026). The naming work it also called for shipped already — PR #11 (one name for the packing screen) and PR #12 (one vocabulary across both nav configs).

**Hard rules from `CLAUDE.md` §2 apply, especially rule 7: one task per PR, no refactoring you were not asked to do, no reformatting files you are not editing.**

---

## How the back office is served (read this first)

Two route trees answer the same public URLs:

| Public URL | ODS theme on | ODS theme off |
|---|---|---|
| `/admin/customers` | `app/ods/admin/customers/` | `app/admin/customers/` |
| `/office/dropship` | `app/ods/office/dropship/` | `app/office/dropship/` |

`proxy.ts` rewrites through `odsOfficeRewritePath()` in `lib/ods-routes.ts`, which is a plain prefix map (`/admin/x` → `/ods/admin/x`). The browser keeps the public URL; `/ods/*` is never served directly. Most ODS pages re-export today's `app/admin/*` module inside the ODS frame.

**Consequence for Part 2: every move is two folders, not one.** `lib/ods-routes.ts` itself needs no change, because it already handles both prefixes generically.

Two navigation configs also exist, and both must be edited together:

| File | Drives |
|---|---|
| `app/ods/office/_lib/nav.ts` | the live ODS sidebar, palette, G shortcuts |
| `lib/nav.ts` (`OFFICE_NAV`) | the legacy `StaffShell`, for anyone without `dropship_v2_ui` |
| `app/ods/office/_lib/section-nav.ts` | the Dropshipping / Warehouse OS / Shipping sub-menus |
| `components/shell/dropship-staff-shell.tsx`, `components/shell/warehouse-staff-shell.tsx` | the legacy sub-menus `section-nav.ts` is copied from |

---

## PART 1 · Keep the Dropshipping menu on its two warehouse screens

### The defect

`app/ods/office/_lib/section-nav.ts` `DS_ITEMS` has two entries pointing outside Dropshipping:

| Item | href |
|---|---|
| Fulfilment queue | `/office/warehouse/orders?source=dropship` |
| Packing station | `/office/warehouse/pack` |

`sectionFor(path, perms)` resolves the section menu from the path alone, and both paths start `/office/warehouse/`, so it returns `'warehouse'`. Clicking either item replaces the whole Dropshipping tab strip with the Warehouse OS one, and the sidebar highlight jumps from Dropshipping to Warehouse (3PL). The person did not leave Dropshipping in their head; the app says they did.

### What to build

Carry the origin in the query string, which `Fulfilment queue` already half does.

**1. Mark both links.** In `DS_ITEMS`, give Packing station `href: '/office/warehouse/pack?source=dropship'`. Leave `matchPrefix` alone. Mirror it in `STAFF_ITEMS` in `components/shell/dropship-staff-shell.tsx`, which `section-nav.ts` says must be kept in step.

`app/office/warehouse/pack/page.tsx` and `app/ods/office/warehouse/pack/page.tsx` read only `order` from `searchParams`, so the extra key is inert. Confirm that still holds before relying on it.

**2. Add the predicate** to `app/ods/office/_lib/nav.ts` — not to `section-nav.ts`, which already imports from `nav.ts`; the reverse direction would be a cycle:

```ts
/** The two Warehouse screens the Dropshipping menu links to (ADDON-49 Part 1). */
export const DROPSHIP_WAREHOUSE_PREFIXES = ['/office/warehouse/orders', '/office/warehouse/pack'];

/** Reached from the Dropshipping menu? Then the Dropshipping context stays. */
export function fromDropshipMenu(path: string, search: string | URLSearchParams | null): boolean {
  if (!search) return false;
  const sp = typeof search === 'string' ? new URLSearchParams(search) : search;
  if (sp.get('source') !== 'dropship') return false;
  return DROPSHIP_WAREHOUSE_PREFIXES.some((pre) => path === pre || path.startsWith(`${pre}/`));
}
```

**3. Thread it through, with defaults so no existing caller breaks:**

- `sectionFor(path, p, search = null)` — return `'dropship'` when `p.dropshipV2Ui && fromDropshipMenu(path, search)`, **before** the `/office/warehouse` check.
- `currentSidebarId(pathname, p, search = null)` — return `'dropship'` under the same condition, so the sidebar agrees with the tab strip. Leave `currentNavId` alone.

Do not change `navLabelFor`. A workspace tab for one of those URLs keeps its Warehouse title, which is correct: the tab is the screen, not the route in.

**4. Read the query in `OfficeFrame`.** `next.config.ts` sets `cacheComponents: true`, so `useSearchParams()` must sit inside a Suspense boundary. Copy the pattern in `app/ods/account/_components/account-frame.tsx` (`AccountSidebarNav` / `SidebarWithQuery` / `SidebarView`): a boundary whose fallback renders the same thing with `query = null`, so nothing moves when it resolves.

**Do not wrap the whole `OfficeFrame` in that boundary.** It owns workspace-tab state in `localStorage` and a remount would drop open tabs. Put boundaries around the two consumers only:

- the section-menu `<nav>` (currently inline at roughly `office-frame.tsx:530–555`) — extract to `OfficeSectionMenu`, taking `pathname`, `perms` and `navigate` as props;
- the sidebar's `current` value (`office-frame.tsx:134`) — extract the `OfficeSidebar` call site.

If extracting the sidebar turns out to pull in more of the frame than expected, stop and report before going further; a half-extracted frame is worse than the defect.

### Acceptance

- On `/office/warehouse/orders?source=dropship` and `/office/warehouse/pack?source=dropship`, the tab strip reads **Dropshipping**, the correct item carries `aria-current="page"`, and the sidebar highlights Dropshipping.
- On the same two paths **without** `?source=dropship`, everything reads Warehouse OS, exactly as today.
- Open workspace tabs survive navigating to and from those screens.
- `data-testid="warehouse-sidebar"` / `"dropship-staff-sidebar"` keep following the section that is shown.

### Tests

Extend `tests/unit/ods-office-shell.test.ts`:

```ts
expect(sectionFor('/office/warehouse/pack', perms({ dropshipV2Ui: true }))).toBe('warehouse');
expect(sectionFor('/office/warehouse/pack', perms({ dropshipV2Ui: true }), 'source=dropship')).toBe('dropship');
expect(sectionFor('/office/warehouse/pack', perms({}), 'source=dropship')).toBe('warehouse'); // flag off
expect(sectionFor('/office/warehouseX', perms({ dropshipV2Ui: true }), 'source=dropship')).toBeNull();
```

Plus a `currentSidebarId` case for each, and an e2e check that the tab strip does not change when Packing station is opened from the Dropshipping menu.

### If this proves bigger than two or three days

Fall back to labelling instead: keep both links in the Dropshipping menu but mark them as leaving (`Fulfilment queue ↗`), so the jump stops being a surprise. Half a day, no architectural change. Say so in the PR rather than shipping a partial extraction.

---

## PART 2 · Move Customers to /office/customers

The template for the whole namespace move. Nothing about Customers is special; do it once, carefully, and the remaining modules are the same five steps.

### Scope

`/admin/customers` and `/admin/customers/[id]` → `/office/customers` and `/office/customers/[id]`. **KYC is not in this PR** — `/office/kyc` moves under Customers in a later one.

### Steps

**1. Move both trees.** Use `git mv` so history follows:

| From | To |
|---|---|
| `app/admin/customers/` | `app/office/customers/` |
| `app/ods/admin/customers/` | `app/ods/office/customers/` |

Three legacy files (`page.tsx`, `[id]/page.tsx`, `actions.ts`) and the ODS tree with its `_components` and `_lib`.

**2. Add the redirects** to the `redirects()` block in `next.config.ts`, following the shape already used there — bare path and `:path*`, `permanent: true`, query strings passing through:

```ts
{ source: '/admin/customers', destination: '/office/customers', permanent: true },
{ source: '/admin/customers/:path*', destination: '/office/customers/:path*', permanent: true },
```

Both rules are needed: `:path*` alone adds a trailing slash and costs a second hop.

**3. Update every reference.** 96 occurrences across 44 files. They are not all hrefs — check each kind:

| Kind | Example | Note |
|---|---|---|
| Nav entry | `app/ods/office/_lib/nav.ts`, item `id: 'customers'` | also `lib/nav.ts` |
| Shell tabs and groups | `components/shell/staff-shell.tsx` | the `tabs` array and the `work` sections |
| Guard redirect target | `requireStaffOrManager('/admin/customers', ['customers', 'view'])` | the path is where the person is sent back after sign-in — **must** change |
| Palette records | `app/ods/office/_lib/search-core.ts` | customer records link here |
| Cross-module links | brand-projects, orders, RFQs, geography, receivables, assistant | |
| Dev fixtures | `app/dev/ui/screens/office-customer*/` | sample data, keep in step |
| E2E specs | `tests/e2e/ods-t8.spec.ts`, `ods-t9.spec.ts`, `one-app-shared.spec.ts` | |

**4. Check the literal prefix lists** in `app/ods/office/_lib/nav.ts`. `OFFICE_APPS[].prefixes` and `DESKTOP_EDITING_PREFIXES` hold hard-coded `/admin/…` strings. Neither names `/admin/customers` today — confirm that, and fix it if this move makes one stale.

**5. Verify.**

```
grep -rn "/admin/customers" --include=*.ts --include=*.tsx . | grep -v node_modules | grep -v next.config.ts
```

Must return nothing. `next.config.ts` is the only file allowed to keep the old path.

### Acceptance

- `/office/customers` and `/office/customers/<id>` render as `/admin/customers` does today, with the same guards.
- `/admin/customers` and `/admin/customers/<id>` 301 to the new paths in one hop, query strings intact.
- The sidebar item **Customers** is current on the new path, in both shells.
- A signed-out visit to `/office/customers/<id>` returns there after sign-in (step 3's guard change).
- `pnpm typecheck`, `pnpm test`, `pnpm build` clean.

---

## PART 3 · The rest of the move, after Customers

One module per PR, same five steps. Each PR must leave the app working on its own.

| Order | Module | Today | Target | Extra work |
|---|---|---|---|---|
| 1 | Customers | `/admin/customers` | `/office/customers` | Part 2 |
| 2 | KYC | `/office/kyc` | `/office/customers/kyc` | nests under Customers |
| 3 | MOQ pools | `/admin/pools` | `/office/pools` | — |
| 4 | Turnkey | `/admin/turnkey` | `/office/turnkey` | also promote `?tab=catalogue`, `?tab=services`, `?tab=leads` to real routes; merges with today's `/office/turnkey/inspect` |
| 5 | Make My Brand | `/admin/brand-projects` | `/office/make-my-brand` | slug follows the label |
| 6 | Dropshipping | `/office/dropship` | `/office/dropshipping` | slug follows the label; `private-pools` → `private-stock` |
| 7 | Finance | `/admin/finance`, `/admin/wallet` | `/office/finance`, `/office/finance/wallets` | largest; `OFFICE_APPS` Accounts prefixes change |
| 8 | `/admin` dashboard | `/admin` | retired | redirect to `/office/my-work`; drop it from My work's `match` list |

Platform settings — staff, divisions, company, integrations, backups, currency, geography, content, ads — **stay under `/admin`**. That is the line the two namespaces should have followed from the start: `/office` is daily work, `/admin` is configuring the platform.

### Rules that keep this from drifting again

1. Every staff route that is daily work begins `/office/`. New `/admin/` routes are platform settings only.
2. The URL slug is the sidebar label, lowercased and hyphenated. Shorten the label if the slug is too long; never let them differ.
3. One name per screen in all four places: sidebar item, slug, `<h1>`, browser title.
4. Every section root resolves — `/office/dropshipping` loads or redirects to its first tab, as `/office/shipping` already does. Staff truncate URLs.
5. Tabs are paths. A query string filters a list; it never selects a tab.
6. A sub-menu never leaves its module without saying so (Part 1).
7. Breadcrumbs follow the URL. `/office/shipping/b2b-shipments` reads *Shipping › B2B shipments*, not *Warehouse ›*.

---

## PART 4 · Back-office 404 (small, independent)

A mistyped `/office/*` or `/admin/*` URL renders the public storefront's not-found page — "Go to the homepage", "Browse products" — so a signed-in staff member is pushed into the customer site with no way back.

Add a `not-found.tsx` under the back-office layouts that keeps the frame and offers the command palette and a link to the dashboard. No route changes. Half a day, and it makes every PR above safer to ship, so it can go first.

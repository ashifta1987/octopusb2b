# Back office menu context and the /admin → /office move: paste this into Antigravity (ADDON-49)

Two separate jobs, two PRs, in either order. The naming part of this audit already shipped (PR #11 one name for the packing screen, PR #12 one vocabulary across both nav configs) — nothing to redo there.

In the repo already:
- `docs/ADDON-49-back-office-url-and-menu-cleanup.md`: how the two route trees are served, both tasks in full, the module order for the rest of the move, and the rules that stop it drifting again
- `CLAUDE.md` §2: hard rules, especially rule 7 (one task per PR, no unrelated refactoring)

Start with 49-C (back-office 404) if you want the safest first merge — it is half a day and makes everything after it less risky.

---

## 49-A · Dropshipping menu context

```
ROLE: Stop the Dropshipping section menu swapping to Warehouse OS when staff open Fulfilment queue or Packing station. Follow docs/ADDON-49-back-office-url-and-menu-cleanup.md PART 1. Work on STAGING. One PR, nothing else in it.

The defect: both items in DS_ITEMS (app/ods/office/_lib/section-nav.ts) point at /office/warehouse/*, and sectionFor() resolves the menu from the path alone, so the whole tab strip and the sidebar highlight jump to Warehouse.

Build it like this:
- Give Packing station href '/office/warehouse/pack?source=dropship' in DS_ITEMS, and the same in STAFF_ITEMS in components/shell/dropship-staff-shell.tsx (section-nav.ts says these two stay in step). Fulfilment queue already carries ?source=dropship. Do not touch matchPrefix. Confirm first that both pack pages still read only `order` from searchParams.
- Add DROPSHIP_WAREHOUSE_PREFIXES and fromDropshipMenu(path, search) to app/ods/office/_lib/nav.ts — NOT to section-nav.ts, which already imports from nav.ts; the other direction is an import cycle.
- Thread an optional search argument through sectionFor(path, p, search = null) and currentSidebarId(pathname, p, search = null), defaulting so no existing caller breaks. Both return 'dropship' when p.dropshipV2Ui && fromDropshipMenu(...). Leave currentNavId and navLabelFor alone.
- next.config.ts has cacheComponents: true, so useSearchParams() needs a Suspense boundary. Copy the pattern in app/ods/account/_components/account-frame.tsx (AccountSidebarNav / SidebarWithQuery / SidebarView): fallback renders the same thing with query = null so nothing moves.

DO NOT wrap the whole OfficeFrame in that boundary — it owns workspace-tab state in localStorage and a remount drops open tabs. Put boundaries around the two consumers only: the section-menu <nav> (office-frame.tsx around 530-555) and the sidebar's current value (office-frame.tsx:134).

STOP AND REPORT instead of continuing if extracting the sidebar pulls in more of the frame than expected, or if the whole job looks like more than three days. The fallback is to label the two items as leaving (Fulfilment queue ↗) — half a day, no architectural change. A half-extracted frame is worse than the defect.

Acceptance: with ?source=dropship on those two paths the tab strip reads Dropshipping, the right item has aria-current="page", and the sidebar highlights Dropshipping; without it everything reads Warehouse OS exactly as today; open workspace tabs survive navigating to and from those screens.

Tests: extend tests/unit/ods-office-shell.test.ts with the four sectionFor cases in PART 1 (with and without the query, flag off, and a near-miss path like /office/warehouseX), matching currentSidebarId cases, and an e2e check that the tab strip does not change when Packing station is opened from the Dropshipping menu.

pnpm typecheck, pnpm test and pnpm build must all be clean. Show me the changed files and a screenshot of both states before opening the PR.
```

---

## 49-B · Move Customers to /office/customers

```
ROLE: Move Customers out of /admin into /office. Follow docs/ADDON-49-back-office-url-and-menu-cleanup.md PART 2. Work on STAGING. One PR, Customers only — KYC moves in a later one.

Read "How the back office is served" in that doc first. Two route trees answer the same public URL, so this is two folder moves, not one. lib/ods-routes.ts itself needs no change.

Five steps:
1. git mv app/admin/customers/ -> app/office/customers/ and app/ods/admin/customers/ -> app/ods/office/customers/ (use git mv so history follows).
2. Add both redirect rules to the redirects() block in next.config.ts, in the shape already used there: the bare path AND :path*, permanent: true. Both are needed — :path* alone adds a trailing slash and costs a second hop.
3. Update all 96 references across 44 files. They are not all hrefs: the nav entry in app/ods/office/_lib/nav.ts AND lib/nav.ts, the tabs array and work sections in components/shell/staff-shell.tsx, the palette records in app/ods/office/_lib/search-core.ts, cross-module links from brand-projects / orders / RFQs / geography / receivables / assistant, the dev fixtures under app/dev/ui/screens/office-customer*/, and tests/e2e/ods-t8.spec.ts, ods-t9.spec.ts, one-app-shared.spec.ts.
4. The guard argument matters: requireStaffOrManager('/admin/customers', ['customers','view']) passes the path as the redirect-back target after sign-in. It must change too, in both page files.
5. Check OFFICE_APPS[].prefixes and DESKTOP_EDITING_PREFIXES in nav.ts — they hold hard-coded /admin/... strings. Neither names /admin/customers today; confirm that and fix it if this move makes one stale.

Verify with: grep -rn "/admin/customers" --include=*.ts --include=*.tsx . | grep -v node_modules | grep -v next.config.ts
That must return nothing. next.config.ts is the only file allowed to keep the old path.

Acceptance: /office/customers and /office/customers/<id> render as today with the same guards; /admin/customers/<id> 301s in ONE hop with the query string intact; the Customers sidebar item is current on the new path in both shells; a signed-out visit to /office/customers/<id> returns there after sign-in.

pnpm typecheck, pnpm test and pnpm build must all be clean. Report the grep output and the redirect test before opening the PR.

Do not start any other module. Customers is the template; I want to review it before pools, turnkey, brand projects, dropshipping and finance follow.
```

---

## 49-C · Back-office 404 (independent, half a day)

```
ROLE: A mistyped /office/* or /admin/* URL currently renders the public storefront's not-found page, so a signed-in staff member is pushed to "Browse products" with no way back into the back office. Add a not-found.tsx under the back-office layouts that keeps the frame and offers the command palette and a link to the dashboard. No route changes, no nav changes. Follow docs/ADDON-49-back-office-url-and-menu-cleanup.md PART 4.
```

## Decisions already made

- `/office` is daily work; `/admin` stays for platform settings (staff, divisions, company, integrations, backups, currency, geography, content, ads). That is the line the move follows.
- Module order after Customers: KYC, MOQ pools, Turnkey, Make My Brand, Dropshipping, Finance, then retire the `/admin` dashboard.
- `/office/shipping/b2b-shipments` keeps the label "B2B shipments" in the legacy config — it is not the same item as the ODS "Shipping" department (W7, tests/unit/warehouse-retire.test.ts).

## Still needed from you

- Whether anyone is still on the old `dropship_v2_ui` flag. If not, retiring `StaffShell` and `OFFICE_NAV` is cheaper than keeping two nav configs in step, and would shrink every task above.

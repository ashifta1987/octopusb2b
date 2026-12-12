# Back-office structural audit · 12 December 2026

Scope covers the ODS staff shell, RFQ dashboard and list, shipping and warehouse entry points, and the departmental pilot. Evidence comes from source code, staging schema definitions and synthetic checks. No business rows were used. The baseline is main at 5ba9a59. PR #54 is a separate pilot.

## Corrections in this branch

| Observed issue | Correction | Verification |
| --- | --- | --- |
| Sales mixed with support, Services mixed with fulfilment, 13 Accounts links | Separate Customer support, Logistics and Finance. Keep invoices, payments, credit notes, ledger and cost centres under Accounts. | Check group order, unique links and role filtering. |
| Both RFQ cards opened the same list. The first excluded work already in quoting. | Count submitted, assigned and quoting for To quote. Count quoted for Waiting for customer. Build both links and filters from the RFQ list definitions. | An assigned, submitted, quoting and quoted RFQ produce 3 and 1. Accepted RFQs appear in neither. |
| To quote selected Sourcing requests in the sidebar | Match the exact RFQ list and its f parameter. Preserve the general list and detail pages. | Check string and URLSearchParams queries. |
| Warehouse members without warehouse:view could miss the main entry. Shipping offered an orders-only page to other staff. | Include warehouse membership in the entry rule and check orders:view for B2B shipments in both menus. Keep the dispatch and rate rules separate. | Check member, orders, rates, fees and no-access personas. |

The public /office and /admin paths share the ODS frame through proxy.ts. Preserve those paths for links and bookmarks. The legacy shell remains unchanged.

## Open structural work in priority order

1. **Logistics evidence and return to Sales.** The staging ops_workflow.handoff function rejects freight completion. Keep this protection. Map a verified freight calculation to the RFQ, supplier nomination, scoped task, currency, service, amount, expiry and version. A default quotes.shipping_cents value cannot establish a calculated result. Test explicit free freight, missing evidence, expired evidence, retries and concurrent staff actions. Create exactly one Sales task on success. Sending a customer quote remains a separate action.
2. **Staff task visibility.** My work reads lib/core/work-queue.ts. The pilot uses ops_workflow.tasks. Integrate via the scoped list and history API once the pilot is available. Show responsible department, assignee, due time, blocker and next action. Preserve existing approvals. Test cross-division isolation and prevent duplicate items and badges.
3. **Acceptance and Finance.** Verify RFQ coverage of pricing_quote_freezes and pricing_quote_acceptances before adding storage. Link acceptance to the exact quote version. Require the finance domain to confirm clearance before purchasing. Test revised prices, cancelled orders, partial payments and replay.
4. **Procurement, receipt and QC.** No dedicated purchase-order or goods-receipt table was confirmed by the staging name scan. Trace existing order and supplier writes before proposing a migration. Check wh_asns, wh_asn_lines, wh_counts, wh_lots and wh_exceptions for receipt coverage. Inspect order_inspection_defects and tk_inspections for scope. Test partial receipt, rejected quantities, reinspection and returns before allowing dispatch.
5. **Closure.** Link delivery evidence, unresolved claims and ledger settlement to closure. Reuse audit_log, outbox_events, sla_policies and escalations where their contracts fit. Keep approvals, stock and ledger writes in their owning domains.

## Release checks

Run the full shell suite in a complete checkout, typecheck and build. In an isolated preview, navigate both RFQ cards, test sidebar and section links under the role matrix, then switch divisions and verify the count matches the destination. Check desktop and phone layouts and the legacy fallback. No migration or workflow flag change is included. Revert this branch to roll back the menu and dashboard edits.

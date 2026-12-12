# Phase 9 application audit

13 December 2026 · Release decision **Hold**

Reviewed mother main d5f6d81 together with the Phase 8 candidate ee047f3, customer main e90dfbb and selected Shopify adapter files on main a0519cd. All database observations below are from staging. Counts describe this snapshot. Production balances, live carrier bookings and provider settlements were outside the test.

## Release gates

| Area | Evidence | Next decision or verification |
| --- | --- | --- |
| Customer | The quote acceptance draft in customer #7 is restricted to staging. Customer main has a placeholder at /pay and disabled invoice and document PDF downloads. | Test a buyer accepting an offer and receiving the correct payment instructions. Verify private document delivery before promising downloads. |
| Suppliers | Four eligible supplier records and two shipped partner orders. The rollback test verified empty results for a new supplier, buyer denial and loss of access after disabling portal login. | Rehearse a real test order from assignment to supplier shipping with a second supplier excluded. |
| Dropshipping | 24 products, six imports across three organizations, zero saved rules and zero listings. Price band and parcel calculation tests passed. | Connect the intended test merchant, save its pricing rule, verify currency and landed cost and prepare a draft listing. |
| Shopify | Four active connections, none belonging to the three importing organizations. Zero push jobs. The adapter manifest declares product, inventory, order and fulfilment access. Its test script exists. No GitHub Actions result was visible for the reviewed revision. | Verify store ownership before linking. Push one draft twice to the same development store. Check one product, inventory sync, order ingestion, tracking and cancellation. No external store writes were made. |
| MOQ Pool | One open pool with a paid and a withdrawn pledge. Customer main omitted the required variant and converted 1.5 to 15. The wallet is debited at join. Customer #8 fixes consent, validation and variant submission. | Staging confirmed a 60-cent deposit exactly once. Test the UI, price lock, expiry and refund. Warehouse and direct routing have separate SQL coverage. |
| 3PL | 138 stock rows. No negative reservation, over-reservation or mismatch with owner totals. | Exercise physical scan, multi-client isolation and carrier handover with authorized sandbox credentials. |
| Turnkey | Two open projects, 16 stages, no client quotes, inspections or signoffs. Synthetic buyer sees its project only and cannot retrieve staff quotes. The portal directs BOQ decisions to staff. | Rehearse BOQ revision, milestone collection, inspection and handover with separate identities. |
| Finance | Accounts and Finance have separate navigation. Trial balance, P&L, balance sheet and direct cash movements are under Accounts. Cash movements are grouped by stream and lack operating, investing and financing classifications. | Verify mappings with Finance. Keep incomplete reports out of CSV exports. Test concurrent postings and obtain an independent reconciliation before launch. |

## Financial exceptions

All 68 journals and 217 entries were checked by journal and currency. Zero imbalances and zero missing or currency-mismatched accounts were found. The latest wallet reconciliation at 12 December 2026 01:00 UTC recorded four high-severity exceptions.

| Count | Staging evidence | Follow-up |
| --- | --- | --- |
| 2 | Two mock settlements of USD 45.59 each lacked ledger matches. Both correspond to the same two open provider alerts. The settlement rows carried a reconciled flag. | Check the posting history and reconciliation flag together. Count USD 91.18 once. |
| 1 | The open warehouse hold tagged test_asn was USD 120.00 against a zero hold ledger balance. | Trace the fixture and its journal before releasing or correcting anything. |
| 1 | Wallet balance was negative USD 790.50 against a USD 2,000 credit limit. | Verify whether credit is intentionally in use and whether the reconciliation rule should distinguish allowed credit. |

No exceptions were dismissed, balances changed or remedial entries posted. Re-run supabase/checks/phase9_audit.sql for aggregate evidence. Run supabase/tests/phase9_portals.sql only on isolated staging. It uses temporary accounts, products and wallet funding inside a transaction ending in rollback.

## Candidate changes

Ledger pagination now sorts timestamp ties by entry ID. A one-row probe distinguishes exactly 50,000 entries from an incomplete statement. Larger ledgers require server-side aggregation for complete reporting. The interface suppresses incomplete totals and exports. An earlier start date filter cannot resolve a cumulative balance sheet limit.

Keep the staging launch checklist and department coverage checks separate from this module audit. Passing a synthetic contract does not establish readiness for signed-in customer use.

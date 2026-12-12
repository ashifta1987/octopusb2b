# OctopusB2B sourcing launch checklist

**12 December 2026 · HOLD**  
Reviewed application commit `2750b991774b6207e77e8fc561997a4785a4f246`. The decision applies to standard single-item sourcing parcels handled by Foshan under Sanford China Co., Limited, Hong Kong. It does not certify any other business module.

## Three configuration holds

| Owner | Finding | Evidence needed before release |
| --- | --- | --- |
| Finance | No active Hong Kong USD collection account. Payment providers and wallet are disabled. | Confirm bank ownership and currency, configure the approved account and verify matched receipts and statement reconciliation. Verify a payment provider separately if online checkout will be offered. |
| Logistics pricing | No approved SRC freight rate. | Approve every launch lane, weight limit and service independently. Test chargeable weight, remote postcodes and expected cost. Do not reuse the UAE dropship rate. Missing prices stay unset. |
| Shipping operations | The Foshan live YunExpress account last passed its account check on 7 December. The shipping test flag is false. | Run a carrier-authorized test booking, label, cancellation, tracking and exception recovery. Record actual evidence before updating test status. The current workflow records external booking and label references. It does not purchase postage or generate a carrier label. |

## Verification record

Run [the read-only checks](../supabase/checks/sourcing_launch.sql) as a database owner. The main database returned **12 passes and 3 holds**. This query reports configuration and metadata only. It does not place the site in maintenance mode or grant launch approval.

- The workflow is enabled. The current issuer is HK-SANFORD. Foshan is the only receiving route, with 50 active bins at FS-01.
- Two active administrators have verified MFA factors and eligible assignments in all eight departments. Enrollment is distinct from testing both interactive sign-ins.
- All 15 workflow tables have row-level security and no direct app-role read or write grants. The expected workflow and audit triggers are enabled, and anonymous workflow execution is disabled.
- The latest completed runs for outbox dispatch, tracking, inspection windows and claim windows succeeded. This does not establish external delivery.
- The [staging contract](../supabase/tests/departmental_workflow.sql) passed using synthetic fixtures rolled back from RFQ to closure. Never run this fixture on main.
- Of 66 compared routine bodies, 61 matched. The main and staging definitions differ for `has_permission`, `is_admin`, `is_staff`, `record_payment` and `issue_payment_refund`. Earlier isolated tests covered these variants. A combined rerun using all five main definitions in staging was declined and remains unverified. Reconcile the versions through reviewed migrations or verify an isolated release candidate with all five together. Do not overwrite shared functions blindly.
- Component interactions were tested in isolated Chromium at 390 and 1,440 pixels. A signed-in, integrated browser rehearsal using two staff sessions and a buyer remains open.

The staging baseline returned eight holds. In addition to the three main holds, it lacks the same enabled routing, workflow flag, administrator coverage, Foshan storage and carrier setup. Its synthetic fixtures supply temporary configuration. Prepare a representative test environment with sandbox equivalents before integrated rehearsal. Never copy live credentials into staging.

## Release evidence still required

Use test environments and approved test destinations. Enter date, reviewer, result and evidence link for each item before sign-off. Keep personal data and credentials out of this file.

| Owner | Acceptance test | Record |
| --- | --- | --- |
| Operations | Two staff sign-ins with MFA. One prepares and another approves. Verify a revoked assignment disappears and prevents action. | Pending |
| Sales | Buyer submits, rejects a revision, accepts once and receives one order and proforma. Hold multi-item and restricted requests outside the standard flow. | Pending |
| Finance | Verify the five-function release candidate. Test partial payment, duplicate reference, deposit clearance, final balance, refund approval and matching credit note. Reconcile ledger and statement. | Pending |
| Warehouse | Print and physically scan GRN and bin labels. Check a damaged return, replacement, packing weight and blocked-bin hold. | Pending |
| QC | Test failure, rework and independent pass. Confirm only buyer-safe findings reach the buyer and open defects prevent dispatch. | Pending |
| Logistics | Confirm approved launch destinations, carrier test evidence and actual receipt of notifications in a test inbox. Replay a tracking event and verify no duplicate. | Pending |
| Support | Confirm disputed orders stay open. Verify resolution evidence and margin review before closure. | Pending |
| Engineering | Verify a restorable backup and rehearse rollback in isolation. Check deployment health and rerun every release check against the candidate. | Pending |
| Business owner | Record approved lanes, collection method, named launch owner and go-live time after all holds clear. | Pending |

## If a launch check fails

Keep commercial launch on hold. For a post-release issue, pause the affected intake and dispatch actions, preserve order and audit references, and reconcile outstanding payments and shipments before replaying anything. Roll back the application only to a database-compatible build. Review database changes separately. Never delete posted journals or issued documents to reset a workflow.

## First operating day

Finance reconciles collections and receipts. Operations checks unassigned work, aged tasks and approval queues. Logistics confirms tracking and exception handling. Support checks buyer reports and open complaints. Escalate unexpected charges, duplicate shipments or missing approvals immediately to the launch owner.

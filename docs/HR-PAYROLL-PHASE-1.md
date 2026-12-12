# HR and Payroll · Phase 1 review

## Baseline and boundaries

Mother main d5f6d812. Read AGENTS.md, the installed Next app routing and server/client guides, and docs/OPERATIONS-FOUNDATION.md. Keep identity and data in the mother. No satellite, service key, notification consumer, payment instruction or replacement workflow. Review against open #57 (work queue), #92 (period controls and reversals), #93 (integrated workflow candidate and Finance reports) before stacking. No edits to the accounting engine or routing configuration.

## Entry points and permissions

- /office/my-work in app/ods/office/my-work/page.tsx retains requireStaffOrManager from lib/auth.ts and the existing dashboard, approvals, wallet or account-manager gate. Staff lacking those permissions do not automatically gain portal navigation.
- app/ods/office/my-work/department-work.tsx uses ops_v1_open_work(p_division,p_before). ops_workflow.open_work uses require_staff and has_scope including division, branch, entity, department and site checks. Existing work and approval actions remain authoritative. Dates here use UTC. Daily and weekly personal duties use the assignment time zone. No personal details enter task payloads.
- app/ods/office/my-work/work-pay.tsx calls public.hr_v1_work(text,jsonb) as the signed-in user. Reads require an active staff identity, profile, AAL2 and valid session. Staff only see their current linked card. A manager sees active direct reports within their employer with no bank or salary fields. A personal duty is computed on demand with one completion per assignment and period. It creates no duplicate departmental tasks.
- HR writes require fresh MFA, division membership, and explicit ops_workflow.hr_access for the legal entity and branch. Provision only via reviewed database administration with a real approval reference. No seed grants. Transfers require both branch scopes. Reviewed profile UUID is optional at onboarding. No application role, warehouse_staff row or staff_scope is derived from a position. Checklist confirmation records review only. Existing access and final settlement actions remain separate.
- Five private tables use RLS and deny browser table access. Records and assignments are append-only through the API. The EMP- sequence is noncycling, at least six digits and may have gaps. One assignment per effective date. Use a later date for changes. Ended status takes effect on the first inactive day. No future-dated scheduling or login reassignment in this slice.
- The cost centre field matches the current ledger_entries.cost_centre constraint (shipping, warehousing, dropshipping). No standalone master was found in staging. Do not map unrelated roles to an arbitrary centre. Finance must approve a canonical master and migration for other centres before rollout.

## Staging evidence

Verified octopus-b2b-staging ydbxqrizjxpduqbgnwxg separately from main. Applied only 20261213001000_hr_employee_master_work_pay.sql via staging migration API. Run supabase/tests/hr_employee_master.sql as migration owner on staging. Synthetic staff sessions, linked and unlinked employees, scoped HR, direct reports, unrelated staff, stale sessions, reporting cycle, duplicate completion, stale assignment, immutable code across position change, audit checklist and access denials passed under rollback. Codes consumed by retries or rollback need not be contiguous. All five private tables have RLS and no authenticated SELECT.

Main supabase/tests/departmental_workflow.sql first failed at the unrouted RFQ assertion because staging already had automatic routing. Rehearsal passed after setting receives_src_from to NULL inside the test transaction immediately before the first RFQ insert. Rolled back, no persistent routing changes. Keep the shared fixture aligned with #93 separately. Isolated Chromium checks using synthetic RPC responses passed at 390 and 1440 pixels for completion, team display, offline creation and assignment form. No signed-in full-browser rehearsal or concurrent onboarding load test claimed.

## Release and next slices

Do not merge or enable HR grants before access review. Deploy DB before UI. Roll back UI first and revoke authenticated execute on public.hr_v1_work(text,jsonb) to disable access. Preserve employment and completion history.

Phase 2 needs calendar, shift, holiday, leave, approval, overtime, corrections, clock and import policy, time locks and exception owners. Existing staff_approval_request accepts financial kinds only. Extend the reviewed approval contract with independent scoped approvers before introducing HR decisions. Do not encode HR as a payment.

Phase 3 needs restricted documents, banking and compensation with field-level audit, employer and jurisdiction rules, allocations and rounding, input snapshots, approved adjustment policy, payslips, reconciliation, audited exports and exception queue. Reuse public.post_journal(text,jsonb,text,text,text,uuid), journals.idempotency_key, ledger_accounts and ledger_entries. Current staging post_journal inserts no cost_centre on entries. Coordinate that interface with #92. Require Finance-approved account mappings, currency, employer costs, proration, statutory deductions, payment evidence and pay periods. Keep individual pay outside generic journals. No payroll calculation, accounting posting, payout or end-to-end payroll proof in Phase 1.

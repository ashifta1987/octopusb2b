# HR & Payroll phase 3

Stack after #94 and #95. Apply 20261213003000_hr_payroll_accounts_reconciliation.sql once after attendance. Check the repository migration ledger against Supabase history before promotion. Staging used Supabase migration history. Do not replay older migrations blindly.

## My Work & Pay

Employees can expand and print their own approved payslips and see actual reconciliation status. Payroll and Finance opens a scoped desk for configuration, registers, funding, journal and centre totals, payment exceptions and audit history. The public hr_v3_pay RPC checks the caller. Private tables use RLS and deny direct client reads.

| Scope | Authority |
|---|---|
| Linked employee | Own payslips |
| Manager | No additional payroll access by title |
| prepare | Propose terms and policies, calculate from locked attendance and submit |
| approve | Inspect register, independently approve, resolve issues |
| finance | Batch totals and posting via post_journal |
| reconcile | Record external failures and confirmations |
| bank, documents | Separate sensitive record permissions |
| export | Restricted payout export |

Provision pay_access only after access approval with actor, employer, branch, division, capability and approval_ref. No seeded authority. Keep maker, checker and reconciliation independent. Inspect and export actions are audited. Restricted PDFs and bank data are in private database records. Review encryption, file scanning and retention before using real information.

## Verification

On octopus-b2b-staging all three rollback suites passed after migration. Run supabase/tests/hr_payroll.sql only in isolated staging with synthetic identities. The fixture covers employee setup, shifts, corrections, leave, overtime, lock, independent approvals, invalid and valid allocations, posting, payment retries, payslip and scope denial including documents, bank and export. In minor units gross 113000, net 110600, shipping 46000 and warehousing 69000. Failed payment produced no journal. Confirmations 60000 and 50600 cleared payable with three balanced journals including accrual. Post-test checks found zero payroll grants, batches and payroll journals. Six private tables had RLS, no authenticated direct reads and no anonymous RPC execute. Local browser checks used mocked responses for employee, preparer, approver and Finance at 390 and 1440 px. Signed-in deployment QA remains pending.

## Release gates

- Obtain jurisdiction, pay group, overtime, proration, leave, tax, settlement and ledger mapping approval. No statutory rules or payout providers activated. Positive net and USD/CNY only. Reimbursements use entered inputs. Split periods at assignment changes.
- Reuse Finance account-derived warehousing, shipping and dropship centres. Confirm period controls (#92) before posting outside staging. Finance posts after approval. Record actual confirmations separately. No funds move from this module.
- Run audit checks manually. Correct posted lines by referenced adjustment in a later run. Retain locked inputs and journals.
- For containment revoke execute on function public.hr_v3_pay(text,jsonb) from authenticated, revert UI and preserve snapshots and guards.

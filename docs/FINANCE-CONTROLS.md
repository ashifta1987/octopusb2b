# Accounts and Finance review

The mother repository owns the ledger. Finance controls use the current signed-in administrator session with two-factor authentication. Departmental clients should submit business events through their existing authorised workflows. Keep the posting engine private.

## Database rollout

1. Reconcile migration history against the actual schema. This branch incorporates PRs #92 and #99 with further changes. Do not apply both sets. The manual journal file moved from the duplicate 397 number to 20261213010000. Preserve the warehouse migration.
2. Check the supplier-payables migration 351, HR payroll migration and legal entity history. A missing supplier table is shown as unavailable. Confirm the historical entity selected by current_legal_entity_id for each journal date before accepting the backfill. Review the original post_journal fingerprint in migration 398.
3. Apply 398, the manual journal wrapper where missing 20261213020000_finance_controls and 20261213021000_finance_review together in one transaction before switching the UI. The report loader needs the new cash_activity column. On staging the final function was applied incrementally. Compare definitions before replaying any SQL.
4. Run supabase/tests/finance-controls.staging.sql and supabase/tests/hr_payroll.sql only against isolated staging. Both roll back fixtures and can consume sequence numbers. Use a staging database with no existing period covering the current month for the fixture test.
5. Smoke test the signed-in UI for /office/accounts/chart, /office/accounts/periods, /office/accounts/controls and /office/accounts/reports. Check XLSX, CSV, navigation and a denied session. If rollback is needed, restore the previous UI first. Preserve posted entries and audit history. Do not run the old periods down script while finance controls depend on it.

## Monthly workflow

- Choose non-overlapping periods per entity using UTC dates. Outside configured periods the original ledger remains open. Closing a period blocks postings. Reopening requires a reason. A period spanning a year is supported. No automatic closing journal moves prior earnings into equity.
- Create a shared account under a matching type and currency. Use existing system accounts for automatic postings. Never re-enter cumulative earnings already present in the ledger as opening equity.
- Review unmatched cash lines against independent statements. Enter signed amounts in account currency. Correct a match through the audited removal action. The displayed cleared amount is derived from matched lines. Review bank-only items separately.
- Classify cash journals individually. A transfer must net to zero across cash lines. Review unclassified amounts, including reversals. Split mixed-purpose transactions before posting.
- Register an equipment debit, enter residual value and useful life, then post each month in sequence. The initial release blocks missed months and duplicate charges. It does not backdate entries.
- Review budget variances and order balances with missing due dates. Open orders are operational balances, not a reconciled AR subledger. Group balances show original and consolidated figures by currency. Explicit matches remove equal opposing asset/liability or expense/revenue lines across entities within a month. FX remeasurement is an administrator-triggered current-month run. Use verified final manual rates for CNY per USD and review the exposure before posting. The run books the difference from previous adjustments once per account and month.
- Review payroll approvals and reconciliation in the HR workflow. No payroll policy, opening balance, exchange rate or staff approval has been invented by this migration.

## Submission and approval

Only the administrator can post a manual journal directly. Choose an active division. A future satellite may call finance_submit with its own two-factor session after explicit enrolment in finance_submitters for the current entity. No satellite has been enrolled. Pass an immutable reference per actor and entity, memo and 2–40 balanced lines with account UUID, division code and integer debit and credit in minor units. The first line specifies the division for the entire journal. Submission does not post. The administrator reviews and approves or rejects in Finance controls. Revoked submitters cannot be approved.

## Opening reconciliation

All 43 original stock-purchase journals reconciled to bank-funded purchase records totalling USD 1,559.50 before release. The bank account starts at zero in this ledger. Verify independent opening statements before posting any funding adjustment. No historical amounts were changed.

Group balances remain separate by currency. Cross-currency consolidation and automatic matching of related companies require a reporting policy. No fiscal calendar or rates were prefilled.

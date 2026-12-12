# Accounts and Finance review

The mother repository owns the ledger. Finance controls use the current signed-in administrator session with two-factor authentication. Departmental clients should submit business events through their existing authorised workflows. Keep the posting engine private.

## Database rollout

1. Reconcile migration history against the actual schema. This branch incorporates PRs #92 and #99 with further changes. Do not apply both sets. The manual journal file moved from the duplicate 397 number to 20261213010000. Preserve the warehouse migration.
2. Check the supplier-payables migration 351, HR payroll migration and legal entity history. A missing supplier table is shown as unavailable. Confirm the historical entity selected by current_legal_entity_id for each journal date before accepting the backfill. Review the original post_journal fingerprint in migration 398.
3. Apply 398, the manual journal wrapper where missing and 20261213020000_finance_controls before switching the UI. The report loader needs the new cash_activity column. On staging the final function was applied incrementally. Compare definitions before replaying any SQL.
4. Run supabase/tests/finance-controls.staging.sql and supabase/tests/hr_payroll.sql only against isolated staging. Both roll back fixtures and can consume sequence numbers. Use a staging database with no existing period covering the current month for the fixture test.
5. Smoke test the signed-in UI for /office/accounts/chart, /office/accounts/periods, /office/accounts/controls and /office/accounts/reports. Check XLSX, CSV, navigation and a denied session. If rollback is needed, restore the previous UI first. Preserve posted entries and audit history. Do not run the old periods down script while finance controls depend on it.

## Monthly workflow

- Choose non-overlapping periods per entity using UTC dates. Outside configured periods the original ledger remains open. Closing a period blocks postings. Reopening requires a reason. A period spanning a year is supported. No automatic closing journal moves prior earnings into equity.
- Create a shared account under a matching type and currency. Use existing system accounts for automatic postings. Never re-enter cumulative earnings already present in the ledger as opening equity.
- Review unmatched cash lines against independent statements. Enter signed amounts in account currency. Correct a match through the audited removal action. The displayed cleared amount is derived from matched lines. Review bank-only items separately.
- Classify cash journals individually. A transfer must net to zero across cash lines. Review unclassified amounts, including reversals. Split mixed-purpose transactions before posting.
- Register an equipment debit, enter residual value and useful life, then post each month in sequence. The initial release blocks missed months and duplicate charges. It does not backdate entries.
- Review budget variances and order balances with missing due dates. Open orders are operational balances, not a reconciled AR subledger. Group balances combine entities by currency before eliminations. FX estimates use attributable manual rates. Do not book estimates automatically.
- Review payroll approvals and reconciliation in the HR workflow. No payroll policy, opening balance, exchange rate or staff approval has been invented by this migration.

## Release decisions

Confirm the group reporting currency, entity scope, intercompany mappings, translation method, fiscal calendar, opening balances, journal approval policy and the handling of missed depreciation periods. The existing manual entry path allows a Finance approver to post directly. It does not enforce independent second approval. Review the pre-launch negative cash balance against source transactions before entering adjustments.

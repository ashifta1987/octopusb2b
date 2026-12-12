# HR phase 2 · Attendance and timesheet review

Stacked on #94. Ship the employee master first. No main deployment, real staff grants, bank changes or payments. The migration is additive and uses the private operations schema.

## My Work & Pay

Open /office/my-work → Attendance, leave and timesheets. Select the employee and load a 31-day window. Pending requests are included across dates. Managers use the direct-report selector for coverage, exceptions and decisions. A calendar entry is one work shift, holiday or rest day per employee and local start date. Enter each day explicitly. An earlier end time crosses midnight. A fixed unpaid break in minutes is subtracted from elapsed time. Dates and shift times use the job time zone. Review balances refer to the year of the window start. Clocking uses the server clock. The current window permits clocking four hours early through eight hours after shift end. These are trial settings, not jurisdictional rules.

Manual attendance import accepts one employee at a time, 1–62 lines per submission. Each line contains source key, shift date, start, end and reason. Example:

    register-A-001,2026-12-10,2026-12-10T22:00+08:00,2026-12-11T07:00+08:00,Verified register

The stable key is unique per employee. Exact retries return the existing review, changed payloads fail. The batch is atomic and each entry requires a separate decision. No photos, bank details or medical information belong in notes.

## Permission mapping and approval integration

- public.hr_v2_time(text,text,jsonb) checks active employee identity, staff status, AAL2 and current auth session. Writes other than manual clock require the existing step-up check. No anonymous execute. No direct authenticated table reads or writes. RLS is enabled on the four private tables.
- Employees see their records, clock in and out, request whole-day paid/unpaid leave, overtime minutes, corrected timestamp pairs and period locks. HR can submit on behalf of staff without logins. Managers read their current direct reports in the same employer. HR uses the current assignment branch, employer, division and Phase 1 grant. Managers and HR cannot decide their own requests or their own attendance.
- The database reuses public.staff_approvals_guard and staff_approval_status on an isolated review table, with public.write_audit and public.require_step_up. Finance-only public.staff_approval_request and its notifications are not used. Reviewers use the attendance panel, not the Finance queue. A second scoped HR operator is required for annual grants and controlled reopening. No employee entitlements or HR grants are seeded.
- Approved changes overlay original punches. Review reasons and decision notes are retained. Each day requires a calendar row for locking. Resolve missing punches, extra minutes, conflicts and pending decisions first. Periods span up to 62 days. Approved locks preserve the snapshot. Reopening the exact dates preserves the old sheet and requires a new approval to lock again. Phase 3 must block reopening posted periods and use payroll adjustments instead.

## Evidence and release gates

Verified octopus-b2b-staging (ydbxqrizjxpduqbgnwxg) with the #94 schema. Applied 20261213002000 only there. Both supabase/tests/hr_employee_master.sql and supabase/tests/hr_attendance.sql passed with transaction rollback. Synthetic overnight 22:00–06:00 with a 30-minute break scheduled 450 minutes. An imported 07:00 checkout gave 510 worked minutes and 60 approved overtime. Five approved leave days became four. Tests covered changed import keys, duplicate punch replay, overlaps, rejection immutability, direct read denial, self-approval denial, missing punches, late changes, reopening and historical snapshots. Isolated Chromium component checks at 390 and 1440 pixels used mock RPC responses. No authenticated browser or biometric device rehearsal.

Before rollout, approve clock windows, break policy, leave year and entitlement rules, time-zone and daylight-saving edge cases, overtime limits, reviewer coverage and reopening policy. No partial-day leave, roster templates, carry-over, automated device imports or salary calculation. Approving minutes creates no payment. Disable by reverting the UI first and revoking execute on public.hr_v2_time(text,text,jsonb) from authenticated. Preserve time records.

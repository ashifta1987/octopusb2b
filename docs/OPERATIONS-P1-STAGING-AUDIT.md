# P1 staging integration audit — 2026-12-12

Read-only audit of octopus-b2b-staging. No database changes. Companion to OPERATIONS-FOUNDATION.md and PR #51.

## Verified database contracts

- public.has_permission(uuid,text,text): service-role only; admin or role_permissions grants; inactive profile denied if present. AAL check only when actor equals auth.uid(). Never rely on arbitrary supplied actor or use service-role execution as proof of MFA.
- public.in_division(uuid,text[]): uses auth.uid(), active-profile check, staff_aal_ok(), and division_members. Admin, finance and support have company-wide access. This is division access, not department/branch/entity authorization.
- public.staff_aal_ok(): JWT aal2 required unless staff_security explicitly disables enforcement.
- public.current_legal_entity_id(timestamptz): selects scheduled/default active billing entity; does not prove staff entity entitlement.
- branches: directory, not membership. profiles.office and profiles.team are text, not verified scope relationships. RFQs have org_id and division_id, but no direct branch/entity columns in staging.
- public.claim_outbox_events(integer,integer): service-role only, locks eligible rows with SKIP LOCKED and leases them by setting dispatched and available_at. Existing dispatcher calls /api/cron/outbox. Consumer routing and acknowledgment semantics must be reviewed before adding an event.
- rfqs RLS includes customer, account-manager, distributor and staff paths; staff write policy uses can('requests','edit') AND in_division(division_id). Task authorization must not inherit customer visibility.
- division_members write policy requires can('staff','edit') AND mfa_fresh().
- branches and legal_entities directory visibility is not authorization to execute tasks.

## Decisions proposed (not deployed)

Keep division and customer organization identifiers distinct from operational department, branch and legal entity. Require an explicit verified branch/entity mapping before enabling any staff task read or mutation. No fallback to default legal entity, profile office/team, or blanket admin/finance/support division bypass. Reuse existing permissions with a dedicated operations permission area after verifying canonical role seeding conventions. Derive actor from verified session; require active staff profile and appropriate MFA, permission and scope; validate assignee independently. Until scope is established, fail closed.

## Required implementation and tests

1. Locate authoritative RFQ creation, accepted quote and existing outbox consumer code; trace exact event names and commit boundaries.
2. Establish staff-to-branch/entity grants and domain-reference scope mapping; document ownership and migration conventions.
3. Implement additive task, dependency, idempotency and append-only history persistence with explicit RLS and grants. No generic task payload with supplier costs or payment secrets.
4. Atomically compare expected version, verify domain outcome and dependencies, mutate task and append history. No browser-supplied verification flags. No task transition may execute domain approvals or financial actions.
5. Verify cross-department, cross-branch and cross-entity denial, inactive/missing profiles, stale sessions, concurrent transitions, replay and rollback in staging.

PR #51's pure lifecycle helper remains isolated. Its CI run 511 succeeded on head 6dbdd1d657c8baa4fd6d9d8c625c24069ec324d5; this does not verify the database or the new commit. Do not merge to main as a completed engine.

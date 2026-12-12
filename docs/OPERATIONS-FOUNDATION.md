# Operations foundation — P0 design proposal
Status: proposed; no runtime or database changes. This supplements the existing master spec; reconcile before implementation.

## Deployment boundaries
Retain mother, customer and Shopify adapter repositories. Create a private operations monorepo with apps/catalog, apps/logistics, apps/sales, apps/finance and versioned shared UI, auth, API client, types and config packages. Each app gets an independent deployment. Reuse the mother database and central migration ownership; staging is isolated. Do not duplicate business logic or deploy a second departmental database.

## Ownership
Catalog owns item metadata, supplier offers, publishing and procurement execution. Logistics owns inventory movements, reservations, shipping, warehouse execution and carrier quotes. Sales owns RFQs, quotations and projects. Finance owns controlled payment, settlement and ledger operations. Core owns identity, authorisation, workflow coordination, configuration, audit and integration contracts. Domain functions remain authoritative; tasks are work coordination, not substitutes for orders, approvals or ledger entries.

## Workflow contract (proposed)
Task: immutable ID, human reference, source and destination department, legal entity/branch scope, reference type and ID, task kind, assignee (optional), priority, due timestamp, status, dependencies, approval reference (optional), idempotency key, correlation/trace ID, created/updated timestamps and audit history.
States: pending, ready, in_progress, blocked, completed, cancelled. Define explicit allowed transitions; terminal tasks cannot silently reopen. Dependencies must be complete before readiness. Assignment must validate department and scope. Completion of a task cannot itself clear payment, approve an invoice or publish a product; it must verify the authoritative domain outcome. Retry duplicate events without creating duplicate tasks. Use transactional event creation, deduplicated consumers and retry/dead-letter observability. Store minimal metadata; no confidential supplier costs or payment credentials in generic payloads.

## API contract (proposed)
Versioned internal operations endpoints: list tasks (scoped, paginated), get task, assign, transition, and history. Each mutation requires authenticated actor, action-specific permission, entity/branch scope, idempotency key and expected version for concurrent writes. Server derives actor and scope from verified identity, never accepts a trusted role from browser input. Validate references against allowed domain types. Return stable error codes for forbidden, conflict, invalid transition and missing dependency. Separate worker-only event ingestion from staff endpoints. Reuse existing notification, approval and outbox infrastructure after reviewing their bodies, grants and callers. Do not expose service-role keys to satellites.

## First vertical slice
RFQ received -> sales review -> catalog sourcing -> logistics freight quote -> sales quote -> customer acceptance -> finance clearance -> procurement -> warehouse fulfilment -> financial closure. Each arrow is a candidate event, not a claim that this sequence currently exists. Map actual domain events and existing status transitions before enabling. Preserve accepted quote snapshots and independently authorised approvals.

## Implementation gates
1. Inventory existing route handlers, server actions, SQL migrations, permissions and event consumers. Record exact source paths and signatures.
2. Review privileged RPC bodies, execute grants, row policies and tenant/branch scope. Establish contract tests for cross-scope access and stale sessions.
3. Select existing event mechanism and task persistence after overlap analysis; no duplicate generic engines.
4. Implement additive migrations and API in a feature branch; run against staging only. Confirm replay safety, race conditions, invalid transitions, denial cases and audit history.
5. Extract Catalog first using shared contracts; retain old routes until parity and regression tests pass.
6. Roll out each satellite separately with feature flags, monitoring and rollback. No production migration or main merge until verified.

## Verification
Run repository typecheck, lint, unit, DB, integration and end-to-end suites as applicable. Record actual outputs. Verify existing product identities, stock reconciliation and ledger balance remain unchanged. Test unauthorised cross-department reads/writes, duplicate delivery, concurrent updates, approval bypass, and rollback. A design document alone is not implementation or a passing test.

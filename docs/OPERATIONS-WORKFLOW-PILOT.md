# Departmental workflow pilot

The mother repository owns the database migration and the internal API. The pilot implements one handoff from RFQ submission to a Sales review task. It uses the existing outbox, the staff role model, and the append-only audit log.

## Integration inventory

| Existing entry point | Use in the pilot |
| --- | --- |
| `app/api/v1/rfqs/route.ts` → `api_submit_rfq` → `core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date)` | The domain creates the RFQ and emits `rfq.submitted` atomically via `emit_event(text, text, uuid, jsonb)`. |
| `public.rfqs` → `trg_rfq_reviewed` → `rfq_reviewed_event()` | The existing domain trigger emits `rfq.reviewed` when submitted moves to assigned or quoting. The pilot's separate RFQ command records this review and writes status history. Only this evidence plus the current RFQ status can satisfy task completion. |
| `app/api/cron/outbox/route.ts` → `lib/api/outbox.ts` → `claim_outbox_events(integer, integer)` | The existing worker invokes the service-role-only consumer in staging and retains its retry, job run and dead-letter behavior. `retry_outbox(uuid)` supports failed or dead events for integrations staff. |
| `is_staff()`, `has_permission(uuid, text, text)`, `in_division(uuid, text[])`, `mfa_fresh(integer)` | Authorize verified cookie sessions using active staff, RFQ permissions, division access, exact department and branch membership, and MFA freshness on writes. The database also checks the session is still present and unexpired. |
| `audit_log`, `staff_approvals`, `_require_staff_approval(text, text, text, bigint, text)` | Workflow history reuses the append-only audit log. Existing approvals remain authoritative in their domains. This pilot has no approval-backed task kind. |

RFQs identify the customer organization and division. Legal entity and branch are operational concepts and need an explicit route in `ops_workflow.rfq_routes` for each participating organization and division. Core provisions exact staff scope rows in `ops_workflow.staff_scope`. A scoped staff member needs `requests.view`. Assign and transition additionally require `requests.edit`, fresh MFA, and the corresponding scope grant. An assignee must be active and eligible to transition in the same scope.

## Internal HTTP API

Base path `/api/internal/operations/v1/tasks`. Responses use `data` and list responses include `next_cursor`. Send the cursor unchanged to fetch the next page. Page size is 1–100 and defaults to 25.

| Method and path suffix | Input |
| --- | --- |
| GET base path | Optional `limit` and `cursor`. |
| GET `/{id}` | Task UUID. |
| GET `/{id}/history` | Optional `limit` and `cursor`. |
| POST `/{id}/assign` | `Idempotency-Key` header and JSON `expectedVersion` and `assigneeId`. Send a null assignee to unassign. |
| POST `/{id}/transition` | `Idempotency-Key` header and JSON `expectedVersion` and `status`. |

`POST /api/internal/operations/v1/rfqs/{id}/review` records the RFQ review in the domain. The Sales task must be in progress with all predecessors completed for a new review and the caller needs its transition grant. The RFQ moves from submitted to assigned and emits its existing review event. Repeating a review returns the current reviewed RFQ status.

Staff calls use the mother application's verified session. A mutation replay is keyed by task, actor, and idempotency key and returns the original response. Reusing a key with different input or writing with a stale version returns a conflict. Out-of-scope task IDs return 404. Task assignment and transitions never write to the RFQ or financial records.

Tasks start ready because the pilot has no predecessor. Pending may move to ready, blocked or cancelled. Ready may move to in progress, blocked or cancelled. In progress may move to completed, blocked or cancelled. Blocked may move to ready or cancelled. Completed and cancelled are terminal. Readiness, starting work and completion require completed predecessors if any are configured.

## Staging operation

The staging worker runs only when `APP_ENVIRONMENT=staging`. The private `operations_workflow_enabled` setting defaults to false. Turn it on only after configuring pilot routes and user access in staging. A submission with no route is logged as unrouted and recorded as skipped by the consumer. Core can replay a specific existing event through `ops_v1_ingest_rfq(uuid)` after configuring a route. There is no automatic backfill. Turning the setting off pauses workflow reads and writes and leaves task history intact.

Run `supabase/tests/departmental_workflow.sql` against the isolated staging project. The script checks the staging marker and rolls back its test fixtures. Verify distinct concurrent submissions and assignments against a staging preview before rollout. The staging contract covers the workflow through closure using temporary records. See [sourcing launch checks](SOURCING-LAUNCH.md) for the remaining operational checks.

## Optional Catalog and Logistics handoffs

Migration 371 adds a per-route opt-in, `ops_workflow.rfq_routes.handoffs_enabled`, default false. Keep it off until the branch has staff scopes for all three departments. Existing tasks are not backfilled. Only an assigned or quoting RFQ on a matching route advances from completed Sales review to Catalog sourcing. Each successor inherits the scope, priority, source event and trace, with a dependency and creation audit entry in the same transaction.

Catalog staff start the task with the normal transition endpoint. To finish sourcing, POST to `/api/internal/operations/v1/tasks/{id}/nominate` with an Idempotency-Key and JSON containing `expectedVersion` and `supplierId`. The supplier must be verified, active, in the RFQ division, identity OK and eligible for RFQ replies. The nomination stays private. Reuse the original key and body for retry. Changing the supplier on replay conflicts.

A successful nomination creates a ready Logistics freight task. It never calls public.send_quote, which sends a customer quote immediately. Logistics completes the task through a verified freight calculation. A generic task transition cannot substitute for that calculation.

Disable the route flag to stop new handoffs. Existing work remains visible and Catalog nominations pause. The global workflow switch pauses all workflow requests. Run supabase/tests/departmental_workflow.sql on staging. Test fixtures roll back.

## Phase 3 from freight to Finance

The managed flow covers single-item sourcing RFQs. Migrations 377–381 establish pricing, quote review and bank clearance. Later migrations add warehouse-specific rates and staff permissions.

| Step | Required evidence | Outcome |
| --- | --- | --- |
| Logistics | Submit the measured parcel and an eligible SRC rate through `ops_v1_submit_intake`. The server calculates freight. | A private calculation with an expiry opens Sales preparation. |
| Sales | One authorized administrator drafts the price through `ops_v1_sales_quote`. Another sends the current revision before freight expires. | The customer receives a quote with the verified shipping charge. Expired freight blocks sending. |
| Customer | The buyer approves the current offer through `approve_quote`. | The accepted revision is frozen. An order, proforma and Finance task are created. |
| Finance | One authorized reviewer submits the bank match through `ops_v1_finance`. A different reviewer checks it against the statement and approves it. | Approval records payment and a receipt. Procurement opens only after the required amount clears. |

Run `supabase/checks/sourcing_launch.sql` separately from the fixture tests. Synthetic rates, accounts and staff in a rolled-back test do not establish operational readiness. Confirm the selected origin, launch lanes, receiving account, staff access and carrier rehearsal before rollout.

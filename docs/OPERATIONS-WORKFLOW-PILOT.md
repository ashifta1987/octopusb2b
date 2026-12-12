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

Run `supabase/tests/departmental_workflow.sql` against the isolated staging project. The script checks the staging marker and rolls back its test fixtures. Verify distinct concurrent submissions and assignments against a staging preview before rollout. Catalog, freight, sales quotation, acceptance, Finance, procurement, fulfilment and closure need their own authoritative event and permission mapping before linking them to this pilot.

-- 321 · Phase 0A regression fix: restore EXECUTE for `authenticated` on three helpers that are used as COLUMN DEFAULTS.
--
-- Migration 311 closed next_dropship_import_job_code(), next_store_order_number() and current_legal_entity_id(timestamptz) to
-- service_role only. A column default is evaluated with the INSERTING role's privileges, so any insert made directly as a
-- signed-in user into tables that use them as a default failed with "permission denied for function …"
-- (seen: Dropship CSV import → dropship_import_jobs.job_code; also store_orders.order_number and legal_entity_id on
-- company_bank_accounts, document_payments, documents, escrow_holds, payment_checkouts, payment_provider_settings,
-- payments, proforma_invoices).
-- Missed by the 311 review because it only checked policies, views, invoker functions and app .rpc() calls, not column
-- defaults / CHECK / index expressions. This migration restores authenticated EXECUTE only (anon stays closed). Residual
-- risk: a signed-in user can call next_*() directly and burn a number (a gap), nothing else — they only return a code / id.
grant execute on function public.next_dropship_import_job_code() to authenticated;
grant execute on function public.next_store_order_number() to authenticated;
grant execute on function public.current_legal_entity_id(timestamp with time zone) to authenticated;

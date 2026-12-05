-- 310 · Phase 0A containment · FIN-006 (also WH-004): close two internal finance helpers to signed-in users.
--
-- issue_pay_later_shipment_invoice(uuid) and post_document_receivable(uuid) are SECURITY DEFINER helpers with no caller
-- check. They were left executable by `authenticated` (208 granted it explicitly; 181 revoked only public/anon, and the
-- schema's default privileges re-grant `authenticated`). Reproduced on staging: a signed-in customer of another company
-- could issue a commercial invoice + receivable journal on any company's pay-later order before it shipped.
--
-- Every legitimate caller is SECURITY DEFINER owned by postgres (trg_orders_pay_later_lifecycle, issue_service_proforma,
-- tk_issue_fee_proforma, tk_issue_project_proforma, wh_invoice_issue), so they keep working: a definer function runs with
-- its owner's rights. No app code calls either function directly (grep app/ lib/ components/).
--
-- Grants only. No function body, table, RLS policy or data changes.
revoke all on function public.issue_pay_later_shipment_invoice(uuid) from public, anon, authenticated;
revoke all on function public.post_document_receivable(uuid) from public, anon, authenticated;
grant execute on function public.issue_pay_later_shipment_invoice(uuid) to service_role;
grant execute on function public.post_document_receivable(uuid) to service_role;

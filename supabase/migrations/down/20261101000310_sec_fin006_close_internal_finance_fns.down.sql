-- down 310 · restores the previous grants (WARNING: this re-opens FIN-006 — only for an emergency rollback).
grant execute on function public.issue_pay_later_shipment_invoice(uuid) to authenticated, service_role;
grant execute on function public.post_document_receivable(uuid) to authenticated, service_role;

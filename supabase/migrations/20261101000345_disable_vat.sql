-- Business decision (9 Dec 2026): Octopus does not charge VAT. Billing is issued by the Hong Kong entity
-- (Sanford China Co., Limited), which has no VAT or GST, and no UAE VAT is to be applied or displayed again.
--
-- This is done by making is_uae_vat_entity() always false rather than by dropping anything, because the five
-- VAT functions are called by about 45 database functions covering the whole order-to-cash path — among them
-- core_approve_quote, transition_order, create_payment_checkout, checkout_pay_later,
-- confirm_aggregator_webhook, create_dropship_store_order, ds_order_charge_core, ds_billing_charge,
-- wh_invoice_issue, post_document_receivable, issue_payment_refund, ds10_credit_note, settle_pool,
-- subscribe_saas_plan and tk_issue_project_proforma. Dropping them would break checkout, invoicing, refunds
-- and ledger posting. Every one of those callers keeps working unchanged and simply gets zero.
--
-- What follows from this single change, verified against the current function bodies:
--   * compute_uae_vat() takes its non-UAE branch for every entity: applies=false, vat_rate_bp=0, vat_cents=0,
--     vat_label=null.
--   * uae_vat_json() emits vat_trn only "when p_label is not null", so with a null label no tax registration
--     number is ever written into document data; jsonb_strip_nulls then drops the empty keys.
--   * split_vat_inclusive() with vat=0 returns the whole gross as subtotal_part and 0 as vat_part.
--   * vat_output_account() is called only inside "if vat_cents > 0" branches (checked in
--     post_document_receivable, core_approve_quote and ds_order_charge_core), so the ledger account literally
--     named 'UAE VAT payable' is never created. There are no VAT ledger accounts or entries today.
--
-- No data is affected: documents, orders, proforma_invoices, store_orders and payment_checkouts all hold zero
-- rows, and none has ever carried a VAT amount or label.
--
-- The vat_cents / vat_label / vat_rate_bp columns on those five tables are deliberately left in place so this
-- migration stays additive, per CLAUDE.md. They will simply always be 0 / null.
--
-- To charge VAT again, restore this function's previous body (see the down migration) — nothing else needs
-- rebuilding. legal_entities.tax_id is left untouched for the records of the UAE entity, which no longer issues.

create or replace function public.is_uae_vat_entity(p_entity uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- Octopus charges no VAT. Billing is issued by the Hong Kong entity; see migration 345.
  select false;
$$;

comment on function public.is_uae_vat_entity(uuid) is
  'Always false: Octopus charges no VAT (billing issued by the Hong Kong entity). Kept rather than dropped '
  'because ~45 functions on the order-to-cash path call the VAT helpers; they all now receive zero. Migration 345.';

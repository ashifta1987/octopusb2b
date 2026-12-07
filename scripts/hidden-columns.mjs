// Columns that customers and the public key must never read (migration 195). Single source of truth for:
//  · the migration's column grants (generated SQL is checked against this list by the test),
//  · scripts/check-column-reads.mjs (no app code may read them with a session/public client),
//  · supabase/tests/customer-columns.test.mjs and tests/api/customer-columns.api.test.mjs.
// Rule (19 Nov 2026): internal by default — if unsure, hide it from customers and list it.
export const HIDDEN_COLUMNS = {
  // catalogue (public)
  products: ['supplier_id', 'rejection_reason', 'created_by', 'is_seed', 'external_id', 'factory_model', 'specification_raw',
    'selling_points_raw', 'size_notes', 'import_notes', 'markup_pct', 'sell_price_mode', 'sku_norm', 'listing_status',
    'moderation_hold', 'moderation_hold_reason', 'hs_code_source', 'hs_code_confidence', 'hs_code_status', 'hs_product_type_id',
    'hs_classify_pending', 'hs_code_note', 'archived_by_supplier_from', 'item_id', 'sku'],
  product_media: ['storage_path', 'source_file_name', 'sha256'],
  certificates: ['supplier_id', 'number', 'storage_path'],
  pools: ['supplier_id', 'starter_user_id', 'starter_org_id', 'po_document_id', 'trace_id', 'is_seed', 'pool_markup_bp', 'pool_margin_bp'],
  pool_events: ['title', 'body', 'trace_id'],   // raw texts carry buyer Customer IDs; public reads pool_public_events
  turnkey_equipment: ['supplier_id', 'supplier_hint', 'notes'],
  turnkey_projects: ['is_seed'],
  turnkey_leads: ['assigned_to', 'assigned_at', 'floor_plan_storage_path', 'is_seed'],
  turnkey_packages: ['starting_budget_notes'],
  ad_campaigns: ['is_seed'],
  ad_clicks: ['trace_id'],
  home_banners: ['updated_by'],
  site_media: ['updated_by'],
  pages: ['updated_by'],
  content_blocks: ['updated_by'],
  company_bank_accounts: ['updated_by'],
  company_services: ['updated_by'],
  categories: ['is_seed'],
  tags: ['is_seed'],
  fx_rates: ['set_by', 'note', 'source'],
  service_prices: ['created_by'],
  terms_versions: ['created_by', 'reviewed_by'],
  site_settings: ['updated_by'],
  // customer-own rows
  orders: ['supplier_id', 'trace_id', 'is_seed', 'supplier_cost_minor', 'markup_bp', 'margin_bp'],
  order_inspection_defects: ['raised_by', 'resolved_by'],
  quotes: ['supplier_id', 'created_by', 'trace_id', 'is_seed', 'supplier_cost_minor', 'markup_bp', 'margin_bp'],
  documents: ['supplier_id', 'emailed_at', 'trace_id', 'is_seed'],
  rfqs: ['assigned_to', 'billable_event_id', 'trace_id', 'is_seed', 'idempotency_key'],
  service_requests: ['assigned_to', 'trace_id', 'is_seed', 'idempotency_key'],
  tickets: ['assigned_to', 'trace_id', 'is_seed'],
  ticket_messages: ['trace_id'],
  escalations: ['reason', 'confidence', 'excerpt', 'assigned_to', 'taken_by_staff_id', 'outcome', 'trace_id'],
  assistant_messages: ['confidence', 'tools_called', 'tokens', 'latency_ms', 'trace_id', 'is_seed'],
  assistant_sessions: ['is_seed'],
  account_managers: ['reason', 'assigned_by', 'trace_id'],
  kyc_submissions: ['reviewer_id', 'internal_note', 'trace_id'],
  wallet_topups: ['confirmed_by', 'received_note', 'trace_id', 'is_seed'],
  wallet_credit_limits: ['note', 'set_by'],
  shipments: ['carrier_code', 'rate_cents', 'trace_id', 'is_seed', 'bl_released_by'],
  tracking_events: ['provider_event_id', 'trace_id'],
  order_events: ['created_by', 'trace_id'],
  payments: ['matched_by', 'provider_event_id', 'trace_id', 'is_seed'],
  proforma_invoices: ['trace_id', 'is_seed'],
  pool_pledges: ['trace_id', 'is_seed'],
  brand_projects: ['admin_emailed_at'],
  notifications: ['trace_id', 'dedupe_key'],
  ledger_entries: ['trace_id', 'is_seed'],
  journals: ['created_by', 'trace_id', 'is_seed'],
  webhook_deliveries: ['trace_id'],
  document_payments: ['idempotency_key', 'created_by'],
  wallet_holds: ['billable_event_id', 'created_by'],
  organizations: ['is_seed'],
  profiles: ['invited_by'],
  // migration 196: dropship seller brand / return address — the staff review note and reviewer stay internal
  dropship_seller_profiles: ['review_note', 'reviewed_by'],
  // migration 204: dropship selling countries — who updated/locked the countries stays internal
  dropship_markets: ['updated_by'],
  // migration 206 & 207: multi-company, payment option settings, checkouts, payment protection & credit terms
  payment_option_settings: ['updated_by'],
  payment_provider_settings: ['updated_by'],
  payment_checkouts: ['created_by', 'provider_fee_cents'],
  payment_reconciliation_alerts: ['resolved_by', 'resolved_note'],
  escrow_holds: ['created_by', 'dispute_opened_by', 'dispute_resolved_by'],
  escrow_hold_events: ['actor_id'],
  customer_credit_terms: ['approved_by', 'note', 'proposed_at', 'proposed_by'],
  credit_reservations: ['created_by', 'idempotency_key'],
  saas_plans: ['is_test'],
  saas_subscriptions: ['created_by', 'idempotency_key'],
  subscriptions: ['created_by', 'idempotency_key'],
  brand_quote_lines: ['cost_minor'],
  tk_project_expenses: ['cost_minor'],
  // migration 212: dropship store_orders & store_order_items — internal stage, rate/fee version FKs (308: duty version FK dropped), item_id, trace/test flags stay internal
  store_orders: ['actual_pack_weight_g', 'created_by', 'fee_version_id', 'hold_reason', 'is_test', 'shipping_rate_card_id', 'staff_stage', 'trace_id'],
  store_order_items: ['item_id'],
  // migration 215: saas_billing_settings — internal maker-checker proposal/approval columns stay hidden
  saas_billing_settings: ['approved_at', 'approved_by', 'pending_enabled', 'pending_scheduled_start', 'proposal_reason', 'proposed_at', 'proposed_by'],
  // migration 216: batch 1 — cost/supplier/SKU/carrier columns revoked from anon & authenticated (and support)
  dropship_products: ['unit_cost_cents', 'supplier_id', 'supplier_sku', 'octopus_sku', 'legacy_sku'],
  dropship_variants: ['cost_cents', 'supplier_product_id', 'octopus_sku', 'legacy_sku'],
  dropship_routes: ['carrier'],
  dropship_handoffs: ['supplier_product_id'],
  dropship_rates: ['ship_base_cents', 'ship_per_100g_cents'],
  shipping_rate_cards: ['carrier_code', 'carrier_service_code'],
};

// ── Run directly (node scripts/hidden-columns.mjs) to compare this list with the STAGING database grants. ──
// Importing this file does nothing else; running it goes through the staging guard like every other staging script
// and refuses unless the Supabase URL and the database are the staging project.
import { fileURLToPath } from 'node:url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { loadStagingEnvOrExit, assertStagingDatabase } = await import('./lib-staging-guard.mjs');
  loadStagingEnvOrExit();
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  let drift = 0;
  for (const [t, cols] of Object.entries(HIDDEN_COLUMNS)) {
    const hidden = (await db.query(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1
      and not has_column_privilege('authenticated', format('public.%I', $1::text), column_name, 'SELECT') order by 1`, [t])).rows.map((r) => r.c);
    const want = [...cols].sort();
    if (JSON.stringify(hidden) !== JSON.stringify(want)) { drift++; console.log(`✘ ${t}: database hides [${hidden}] — list says [${want}]`); }
  }
  await db.end();
  console.log(drift ? `${drift} table(s) differ from the staging database` : `✔ all ${Object.keys(HIDDEN_COLUMNS).length} tables match the staging database`);
  process.exitCode = drift ? 1 : 0;
}

#!/usr/bin/env node
/**
 * One-off deterministic generator for migration 325 (Pricing v2 Readiness Registry).
 * Reads docs/pricing-v2/coverage-before.csv (219 rows), extracts strictly metadata-only
 * fields (ID, Sub-ID, Department, CurrentStatus, RequiredFix, TestID), derives gap booleans
 * and per-source live-query mappings, scans for any commercial-value leaks, and outputs:
 *   - docs/pricing-v2/wip/20261101000325_pv2_readiness_registry.sql
 *   - docs/pricing-v2/wip/20261101000325_pv2_readiness_registry.down.sql
 */
import fs from 'node:fs';
import path from 'node:path';

const CSV_PATH = path.resolve('docs/pricing-v2/coverage-before.csv');
const OUT_UP = path.resolve('docs/pricing-v2/wip/20261101000325_pv2_readiness_registry.sql');
const OUT_DOWN = path.resolve('docs/pricing-v2/wip/20261101000325_pv2_readiness_registry.down.sql');

function parseCSV(s) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        q = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') q = true;
      else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r') {
        // skip CR
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function sqlLit(val) {
  if (val === null || val === undefined) return 'null';
  const s = String(val);
  return `'${s.replace(/'/g, "''")}'`;
}

function assertNoCommercialLeak(text, label) {
  const checks = [
    { re: /[$€£¥]\s*\d/, msg: 'currency symbol followed by digit' },
    { re: /\b\d+(?:\.\d+)?\s*(?:usd|cny|aed|eur|gbp|kwd|bhd|omr|sar|jpy)\b/i, msg: 'digit with currency code' },
    { re: /\b\d+(?:\.\d+)?%/, msg: 'numeric percentage literal' },
    { re: /\b\d+\s*(?:cents?|minor|fils|bps?|basis points?)\b/i, msg: 'digit with money unit' },
  ];
  for (const { re, msg } of checks) {
    const m = text.match(re);
    if (m) {
      throw new Error(`REDACTION_LEAK (${msg}) in ${label}: matched "${m[0]}"`);
    }
  }
}

function normalizeDepartment(src, id, subId, deptRaw) {
  const d = (deptRaw || '').toLowerCase();
  if (src === 'B1-sourcing') {
    if (subId === '04c-dropship-sample-order') return 'DS';
    if (subId === '09a-visit-china-base-and-extras' || subId === '06b-audit-vs-turnkey-inspection-overlap') return 'TK';
    return 'SRC';
  }
  if (src === 'B2-brand') {
    if (subId === '10e') return 'SRC';
    if (['12b', '12c', '13a', '13b'].includes(subId)) return 'DS';
    if (subId === '13d') return '3PL';
    return 'MMB';
  }
  if (src === 'B3-pools') return 'POOL';
  if (src === 'B4-turnkey') return subId.startsWith('06.') ? 'SRC' : 'TK';
  if (src === 'B5-warehouse') return '3PL';
  if (src === 'B6-logistics') return 'SHIP';
  if (src === 'B7-dropship') return id === '47' ? 'SAAS' : 'DS';
  if (src === 'B8-finance') {
    if (id === '52') return 'ADS';
    if (id === '53') return 'SAAS';
    if (id === '57') return 'DS';
    return 'WALLET';
  }
  if (src === 'B9-wallet') return 'WALLET';
  if (src === 'B10-architecture') {
    const map = {
      service_prices: 'SRC',
      fee_versions: 'DS',
      wh_rate_versions: '3PL',
      wh_materials: '3PL',
      shipping_rate_cards: 'SHIP',
      dropship_rates: 'DS',
      dropship_price_tiers: 'DS',
      dropship_pricing_rules: 'DS',
      price_tiers: 'SRC',
      saas_plans: 'SAAS',
      dropship_plans: 'SAAS',
      dropship_partner_rules: 'DS',
      internal_charge_rules: 'WALLET',
      payment_option_settings: 'WALLET',
      payment_provider_settings: 'WALLET',
      customer_credit_terms: 'WALLET',
      wallet_credit_limits: 'WALLET',
      ad_placements: 'ADS',
      tk_services: 'TK',
      fx_rates: 'WALLET',
      customer_limits_and_manager_limits: 'SRC',
      calc_dropship_order_quote: 'DS',
      calc_dropship_rate_estimate: 'DS',
      calc_test_rate_card_quote: 'SHIP',
      calc_wh_invoice_and_client_quote: '3PL',
      calc_client_previews_other: 'SRC',
      navigation: 'SRC',
      permissions: 'WALLET',
      maker_checker: 'WALLET',
    };
    if (map[id]) return map[id];
    if (subId === 'dropship_markup_and_margins') return 'DS';
    if (subId === 'deposits_and_validity') return 'SRC';
    if (subId === 'approval_thresholds') return 'WALLET';
    if (subId === 'windows_and_pool_rules') return 'DS';
    if (subId === 'ignored_commercial_keys') return 'WALLET';
  }
  if (d.includes('3pl') || d.includes('warehouse')) return '3PL';
  if (d.includes('turnkey')) return 'TK';
  if (d.includes('ship')) return 'SHIP';
  if (d.includes('dropship')) return 'DS';
  if (d.includes('pool')) return 'POOL';
  if (d.includes('mmb') || d.includes('brand')) return 'MMB';
  if (d.includes('advert')) return 'ADS';
  if (d.includes('saas')) return 'SAAS';
  if (d.includes('wallet') || d.includes('finance')) return 'WALLET';
  return 'SRC';
}

function mapCalcCode(id, subId) {
  const s = `${id}|${subId}`.toLowerCase();
  if (/^(02|03)|price_tiers|customer_limits/.test(s)) return 'A';
  if (/^(01|04a|04b|05|06|07|08|50)|service_prices/.test(s)) return 'B';
  if (/^(10|11|12a|13c|13e)/.test(s)) return 'C';
  if (/^(14[a-g]|15)/.test(s)) return 'D';
  if (/^(14-pp|45)/.test(s)) return 'E';
  if (/^(16|17|18|19|20|21)/.test(s)) return 'F';
  if (/^(09)/.test(s)) return 'G';
  if (/^(22|23|24|25|26|27|28|29|30|31|32|33|34|35|36)|wh_rate|wh_material|calc_wh/.test(s)) return 'H';
  if (/^(37|38|39|40|41)|shipping_rate|calc_test_rate/.test(s)) return 'I';
  if (/^(04c|12b|12c|13a|13b|42|43|44|46|48|49|51)|fee_versions|dropship_p|calc_dropship/.test(s)) return 'J';
  if (/dropship_pricing_rules/.test(s)) return 'K';
  if (/^(47|52|53|54|55|56|57)|saas|ad_place|payment_|fx_rate|credit_terms/.test(s)) return 'L';
  return null;
}

function deriveOverlap(id, subId, status) {
  const isDup = status === 'duplicate' || status === 'conflicting' || /overlap/i.test(subId);
  let grp = null;
  if (/^(01|50)/.test(subId) && /overlap|50|dropship_request/i.test(subId)) grp = '01/50';
  else if (/^(05|18|19|29)/.test(id) && (isDup || ['05c-qc-vs-turnkey-and-counting-overlap', '06.1-factory-audit-sourcing-overlap', '06b-audit-vs-turnkey-inspection-overlap'].includes(subId))) grp = '05/06/18/19';
  else if (['12b', '12c', '13a', '13b', '13d', '34'].includes(subId)) grp = '12/13/34';
  else if (['24a', '24b', '32', '45.1', '14-PP4'].includes(subId)) grp = '24/32/45';
  else if (['25', '42.1'].includes(subId)) grp = '25/42';
  else if (['26', '43.1'].includes(subId)) grp = '26/43';
  else if (['47.1', '47.2', '53.1'].includes(subId) || id === 'saas_plans' || id === 'dropship_plans') grp = '47/53';
  return { isOverlapDuplicate: isDup, overlapGroup: grp };
}

function deriveGaps(r, idx) {
  const status = (r[idx.CurrentStatus] || '').trim().toLowerCase();
  const tbl = r[idx['ExistingTableColumn(type)']] || '';
  const calc = r[idx.CalculationFunction] || '';
  const inv = r[idx.InvoiceLine] || '';
  const jrn = r[idx.JournalMapping] || '';
  const req = r[idx.RequiredFix] || '';
  const ev = r[idx.FinalEvidence] || '';
  const src = r[idx.Source] || '';
  const combined = `${tbl} ${calc} ${inv} ${jrn} ${req} ${ev}`;

  const missingDbField =
    status === 'missing' ||
    /^(?:missing|none\b|no fee column|none in tk)/i.test(tbl.trim()) ||
    /\b(?:no column|missing on|no .* column|missing across)\b/i.test(tbl);

  const missingCalculator =
    /^(?:missing|none\b)/i.test(calc.trim()) ||
    /\bclient-only\b|\bno .* calc|\bmissing calculator\b/i.test(`${calc} ${req}`);

  const missingBillingIntegration =
    /^(?:missing|none\b)/i.test(inv.trim()) ||
    /^(?:missing|none\b)/i.test(jrn.trim()) ||
    /\bno proforma|\bno invoice|\buninvoiced|\bno journal|\bmissing: no (?:proforma|invoice|oct-)/i.test(`${inv} ${jrn} ${req}`);

  const missingWalletIntegration =
    (src === 'B9-wallet' && status !== 'existing verified') ||
    /\bwallet_enabled\b|\bwallet_charge\b|\bwallet_available\b|\bwallet_holds\b|\bwallet_withdrawals\b|\bwallet checkout\b|\bwallet debit\b|\bsilent skip\b/i.test(
      `${jrn} ${req} ${ev}`,
    );

  const hardcodedPricing =
    /\bhardcoded\b|<PCT>|<DAYS>|<QTY_CAP>|<MULTIPLIER>|<FREE_ALLOWANCE>|<FX_FALLBACK>|EXAMPLE_QUOTE/i.test(combined);

  const ignoredSetting =
    /\bignored\b|\bunused\b|\bnever read\b|\bnever query\b|\bdead setting\b|\bpayments\.late_fee|\bturnkey\.interest_threshold|\bdropship\.handling_days|\bremote_area_fee_cents\b/i.test(
      combined,
    );

  const launchBlocker =
    ['missing', 'conflicting', 'blocked'].includes(status) ||
    missingDbField ||
    hardcodedPricing ||
    ignoredSetting ||
    missingBillingIntegration ||
    /\b(?:0 active|0 rows|no active|bypass|silently)\b/i.test(req);

  return {
    missingDbField,
    missingCalculator,
    missingBillingIntegration,
    missingWalletIntegration,
    hardcodedPricing,
    ignoredSetting,
    launchBlocker,
  };
}

function deriveSources(src, id, subId) {
  const s = [];
  const add = (table, valueCol, statusCol = null, enabledCol = null, versionCol = null, scopeCol = null, scopeVal = null, notes = null) => {
    s.push({ table, valueCol, statusCol, enabledCol, versionCol, scopeCol, scopeVal, notes });
  };

  if (subId === '01a-rfq-fee') add('service_prices', 'amount_minor', null, null, null, 'service_code', 'rfq', 'RFQ flat fee');
  else if (subId === '01f-rfq-vs-50-dropship-overlap' || subId === '50.1')
    add('service_prices', 'amount_minor', null, null, null, 'service_code', 'dropship_request', 'Dropship request fee');
  else if (subId === '02-purchasing-commission') add('commercial_rule_versions', 'sourcing_commission_bp', 'status', null, 'version', null, null, 'Purchasing commission bp');
  else if (subId === '03a-catalog-resale-markup' || id === 'price_tiers') {
    add('price_tiers', 'unit_price_cents', null, null, null, null, null, 'Catalog bulk tiers');
    add('commercial_rule_versions', 'default_catalog_markup_bp', 'status', null, 'version', null, null, 'Default catalog markup');
  } else if (subId === '04a-sample-service-request') add('service_prices', 'amount_minor', null, null, null, 'service_code', 'sample', 'Sample request fee');
  else if (subId === '05a-qc-service-request') add('service_prices', 'amount_minor', null, null, null, 'service_code', 'qc', 'QC request fee');
  else if (subId === '05c-qc-vs-turnkey-and-counting-overlap' || subId === '19.2-pre-shipment-inspection')
    add('tk_services', 'from_cents', null, 'active', null, 'code', 'pre_shipment_inspection', 'Turnkey PSI');
  else if (subId === '06a-factory-audit-service' || subId === '06.1-factory-audit-sourcing-overlap')
    add('service_prices', 'amount_minor', null, null, null, 'service_code', 'factory_audit', 'Sourcing factory audit');
  else if (subId === '06b-audit-vs-turnkey-inspection-overlap' || subId === '19.1-factory-audit-tk')
    add('tk_services', 'from_cents', null, 'active', null, 'code', 'factory_audit', 'Turnkey factory audit');
  else if (subId === '07a-certification-check-service')
    add('service_prices', 'amount_minor', null, null, null, 'service_code', 'certification', 'Certification check fee');
  else if (subId === '08-media-service') add('service_prices', 'amount_minor', null, null, null, 'service_code', 'media', 'Media service fee');
  else if (subId === '09a-visit-china-base-and-extras' || subId === '09.1-visit-china-trip-and-extra-traveller')
    add('tk_services', 'from_cents', null, 'active', null, 'code', 'visit_china', 'Visit China base rate');
  else if (subId === '09.2-visit-china-visa-letter') add('tk_services', 'from_cents', null, 'active', null, 'code', 'visa_letter', 'Visa letter');
  else if (subId === '09.3-visit-china-car-driver') add('tk_services', 'from_cents', null, 'active', null, 'code', 'car_driver', 'Car & driver');
  else if (subId === '09.4-visit-china-airport-pickup') add('tk_services', 'from_cents', null, 'active', null, 'code', 'airport_pickup', 'Airport pickup');
  else if (subId === '09.5-visit-china-hotel-help') add('tk_services', 'from_cents', null, 'active', null, 'code', 'hotel_help', 'Hotel help');
  else if (subId === '13a' || subId === '43.3') add('fee_versions', 'branded_packaging_cents', 'status', null, 'version', null, null, 'Branded packaging');
  else if (subId === '13b' || subId === '43.2') add('fee_versions', 'packaging_cents', 'status', null, 'version', null, null, 'Standard packaging');
  else if (subId === '13d' || subId === '34' || id === 'wh_materials') add('wh_materials', 'charge_per_unit_cents', null, 'active', null, null, null, '3PL packing materials');
  else if (subId === '14f') add('commercial_rule_versions', 'pool_pledge_expiry_minutes', 'status', null, 'version', null, null, 'Pool pledge expiry');
  else if (subId === '14-PP4' || subId === '45.1' || subId === '24b')
    add('fee_versions', 'storage_per_cbm_day_cents', 'status', null, 'version', null, null, 'Private storage per cbm day');
  else if (subId === '15a') add('commercial_rule_versions', 'pool_markup_bp', 'status', null, 'version', null, null, 'Pool resale markup');
  else if (subId === '16.2-consultation') add('tk_services', 'from_cents', null, 'active', null, 'code', 'consultation', 'Turnkey consultation');
  else if (subId === '17.1-design-phase-fee') add('tk_services', 'from_cents', null, 'active', null, 'code', 'layout_drawing', 'Turnkey layout drawing');
  else if (subId === '20.1-account-manager-fee') add('tk_services', 'from_cents', null, 'active', null, 'code', 'account_manager', 'Turnkey account manager');
  else if (subId === '20.2-am-waiver-threshold') add('commercial_rule_versions', 'tk_am_waiver_threshold_minor', 'status', null, 'version', null, null, 'TK AM waiver threshold');
  else if (subId === '21.1-sourcing-quotes-fee') add('tk_services', 'from_cents', null, 'active', null, 'code', 'sourcing_quotes', 'TK sourcing quotes');
  else if (subId === '21.3-quote-deposit') add('commercial_rule_versions', 'tk_deposit_bp', 'status', null, 'version', null, null, 'TK quote deposit bp');
  else if (subId === '22a' || id === 'wh_rate_versions') add('wh_rate_versions', 'receiving_per_carton_cents', 'status', null, 'version', null, null, '3PL receiving per carton');
  else if (subId === '23') add('wh_rate_versions', 'storage_per_pallet_month_cents', 'status', null, 'version', null, null, '3PL pallet storage');
  else if (subId === '24a') add('wh_rate_versions', 'storage_per_cbm_month_cents', 'status', null, 'version', null, null, '3PL CBM storage');
  else if (subId === '25') add('wh_rate_versions', 'pick_pack_first_cents', 'status', null, 'version', null, null, '3PL pick/pack first');
  else if (subId === '26') add('wh_rate_versions', 'pick_pack_extra_cents', 'status', null, 'version', null, null, '3PL pick/pack extra');
  else if (subId === '27') add('wh_rate_versions', 'returns_per_item_cents', 'status', null, 'version', null, null, '3PL returns');
  else if (subId === '28') add('wh_rate_versions', 'min_monthly_cents', 'status', null, 'version', null, null, '3PL min monthly');
  else if (subId === '37.1 Dropship shipping markup') add('commercial_rule_versions', 'ds_shipping_markup_bp', 'status', null, 'version', null, null, 'DS shipping markup');
  else if (subId === '37.2 B2B/Turnkey/3PL freight markup') add('commercial_rule_versions', 'shipping_b2b_markup_bp', 'status', null, 'version', null, null, 'B2B freight markup');
  else if (subId === '37.3 Shipping rate cards (shipping_rate_cards)' || id === 'shipping_rate_cards' || subId === '42.3')
    add('shipping_rate_cards', 'base_cents', null, 'active', 'version', null, null, 'Carrier rate card base');
  else if (subId === '38.1 Carrier fuel surcharge') add('shipping_rate_cards', 'fuel_surcharge_bp', null, 'active', 'version', null, null, 'Carrier fuel surcharge');
  else if (subId === '38.2 Remote-area surcharge') add('shipping_rate_cards', 'remote_area_fee_cents', null, 'active', 'version', null, null, 'Carrier remote-area surcharge');
  else if (subId === '41.1 Dropship shipping insurance' || subId === '44.2') add('fee_versions', 'insurance_bp', 'status', null, 'version', null, null, 'Dropship insurance bp');
  else if (subId === '42.1' || subId === '42.2' || id === 'fee_versions') add('fee_versions', 'pick_pack_first_cents', 'status', null, 'version', null, null, 'DS pick/pack first');
  else if (subId === '43.1') add('fee_versions', 'pick_pack_extra_cents', 'status', null, 'version', null, null, 'DS pick/pack extra');
  else if (subId === '43.4') add('fee_versions', 'return_handling_cents', 'status', null, 'version', null, null, 'DS return handling');
  else if (subId === '44.1' || id === 'payment_option_settings') add('payment_option_settings', 'min_amount_cents', null, 'enabled', null, null, null, 'Payment option settings');
  else if (subId === '46.1') add('dropship_products', 'product_price_cents', null, null, null, null, null, 'DS product base price');
  else if (subId === '46.2' || id === 'dropship_price_tiers') add('dropship_price_tiers', 'unit_price_cents', null, null, null, null, null, 'DS wholesale price tiers');
  else if (subId === '47.1' || id === 'dropship_plans') add('dropship_plans', 'price_cents', null, 'active', null, null, null, 'Dropship subscription plans');
  else if (subId === '47.2' || subId === '53.1' || id === 'saas_plans') add('saas_plans', 'price_cents', null, 'active', null, null, null, 'SaaS subscription plans');
  else if (subId === '52.1' || id === 'ad_placements') add('ad_placements', 'min_cpc_cents', null, null, null, null, null, 'Ad placement min CPC');
  else if (subId === '54.1' || subId === '54.2' || id === 'payment_provider_settings')
    add('payment_provider_settings', 'fee_bp', null, 'enabled', null, null, null, 'Payment provider fee bp');
  else if (subId === '54.6') add('commercial_rule_versions', 'fx_spread_bp', 'status', null, 'version', null, null, 'FX spread bp');
  else if (subId === '56.1' || id === 'customer_credit_terms') add('customer_credit_terms', 'credit_limit_cents', 'status', null, null, null, null, 'Customer credit terms');
  else if (subId === '56.4') add('commercial_rule_versions', 'late_fee_bp', 'status', 'late_fee_enabled', 'version', null, null, 'Late fee bp');
  else if (subId === '57.1' || id === 'dropship_partner_rules') add('dropship_partner_rules', 'rate_bps', null, null, null, null, null, 'Partner commission rate');
  else if (id === 'service_prices') add('service_prices', 'amount_minor', null, null, null, null, null, 'Per-request service prices');
  else if (id === 'tk_services') add('tk_services', 'from_cents', null, 'active', null, null, null, 'Turnkey service prices');
  else if (subId === 'dropship_markup_and_margins') add('commercial_rule_versions', 'ds_markup_bp', 'status', null, 'version', null, null, 'Dropship default markup');
  else if (subId === 'approval_thresholds') add('commercial_rule_versions', 'approval_threshold_minor', 'status', null, 'version', null, null, 'Unified approval threshold');
  else if (subId === 'ignored_commercial_keys') add('commercial_rule_versions', 'ds_handling_days', 'status', null, 'version', null, null, 'Migrated ignored commercial keys');

  return s;
}

const csvText = fs.readFileSync(CSV_PATH, 'utf8');
const parsed = parseCSV(csvText);
const hdr = parsed[0];
const idx = Object.fromEntries(hdr.map((h, i) => [h, i]));
const data = parsed.slice(1).filter((r) => r.length > 1);

if (data.length !== 219) {
  throw new Error(`Expected 219 rows in coverage-before.csv, got ${data.length}`);
}

const seedStatements = [];

data.forEach((r, i) => {
  const rowSeq = i + 1;
  const sourceSheet = r[idx.Source].trim();
  const coverageId = r[idx.ID].trim();
  const subId = r[idx['Sub-ID']].trim();
  const deptRaw = r[idx.Department].trim();
  const dept = normalizeDepartment(sourceSheet, coverageId, subId, deptRaw);
  const currentStatus = r[idx.CurrentStatus].trim();
  const requiredFix = (r[idx.RequiredFix] || '').trim() || null;
  const testId = (r[idx.TestID] || '').trim() || null;
  const evidenceRef = `coverage-before:${sourceSheet}:${coverageId}:${subId}`;
  const calcCode = mapCalcCode(coverageId, subId);
  const { isOverlapDuplicate, overlapGroup } = deriveOverlap(coverageId, subId, currentStatus);
  const gaps = deriveGaps(r, idx);
  const sources = deriveSources(sourceSheet, coverageId, subId);

  // Verify zero commercial leaks in seeded text columns
  assertNoCommercialLeak(`${coverageId} | ${subId} | ${deptRaw} | ${currentStatus} | ${requiredFix ?? ''} | ${testId ?? ''}`, `row ${rowSeq}`);

  seedStatements.push(`with ins as (
  insert into public.pricing_registry (
    row_seq, source_sheet, coverage_id, sub_id, department, department_raw,
    current_status, required_fix, test_id, evidence_ref, calc_code,
    is_overlap_duplicate, overlap_group
  ) values (
    ${rowSeq}, ${sqlLit(sourceSheet)}, ${sqlLit(coverageId)}, ${sqlLit(subId)}, ${sqlLit(dept)}, ${sqlLit(deptRaw)},
    ${sqlLit(currentStatus)}, ${sqlLit(requiredFix)}, ${sqlLit(testId)}, ${sqlLit(evidenceRef)}, ${sqlLit(calcCode)},
    ${isOverlapDuplicate}, ${sqlLit(overlapGroup)}
  ) returning id
), gap as (
  insert into public.pricing_registry_gaps (
    registry_id, missing_db_field, missing_calculator, missing_billing_integration,
    missing_wallet_integration, hardcoded_pricing, ignored_setting, launch_blocker, evidence_ref
  )
  select id, ${gaps.missingDbField}, ${gaps.missingCalculator}, ${gaps.missingBillingIntegration},
         ${gaps.missingWalletIntegration}, ${gaps.hardcodedPricing}, ${gaps.ignoredSetting}, ${gaps.launchBlocker}, ${sqlLit(evidenceRef)}
    from ins
)
${sources.length ? `insert into public.pricing_registry_sources (registry_id, source_table, value_column, status_column, enabled_column, version_column, scope_filter_col, scope_filter_val, notes)
${sources.map((s) => `select id, ${sqlLit(s.table)}, ${sqlLit(s.valueCol)}, ${sqlLit(s.statusCol)}, ${sqlLit(s.enabledCol)}, ${sqlLit(s.versionCol)}, ${sqlLit(s.scopeCol)}, ${sqlLit(s.scopeVal)}, ${sqlLit(s.notes)} from ins`).join('\nunion all\n')};` : 'select 1 from ins;'}`);
});

const upSql = `-- 325 · Pricing v2 (W1 PV2-Core): Metadata-only Readiness Registry (219 rows from coverage-before.csv),
-- pricing_registry_gaps, per-source live mapping table pricing_registry_sources, and live-computed readiness RPCs.
--
-- Generated by scripts/generate-pricing-registry-seed.mjs (zero commercial values; counts computed live only).
-- Reversible: docs/pricing-v2/wip/20261101000325_pv2_readiness_registry.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278: explicit REVOKE/GRANT on every function.

-- ───────────────────────── 1. Metadata Tables (ZERO Commercial Values) ─────────────────────────
create table public.pricing_registry (
  id uuid primary key default gen_random_uuid(),
  row_seq integer not null unique,
  source_sheet text not null,
  coverage_id text not null,
  sub_id text not null,
  department text not null check (department in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  department_raw text not null,
  current_status text not null,
  required_fix text null,
  test_id text null,
  evidence_ref text not null,
  calc_code text null,
  is_overlap_duplicate boolean not null default false,
  overlap_group text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pricing_registry_source_id_sub_uniq unique (source_sheet, coverage_id, sub_id)
);

create index pricing_registry_dept_idx on public.pricing_registry (department);

alter table public.pricing_registry enable row level security;
revoke all on table public.pricing_registry from public, anon;
grant select on table public.pricing_registry to authenticated;
create policy pricing_registry_staff_read
  on public.pricing_registry
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

create table public.pricing_registry_gaps (
  registry_id uuid primary key references public.pricing_registry(id) on delete cascade,
  missing_db_field boolean not null default false,
  missing_calculator boolean not null default false,
  missing_billing_integration boolean not null default false,
  missing_wallet_integration boolean not null default false,
  hardcoded_pricing boolean not null default false,
  ignored_setting boolean not null default false,
  launch_blocker boolean not null default false,
  evidence_ref text null,
  updated_at timestamptz not null default now()
);

alter table public.pricing_registry_gaps enable row level security;
revoke all on table public.pricing_registry_gaps from public, anon;
grant select on table public.pricing_registry_gaps to authenticated;
create policy pricing_registry_gaps_staff_read
  on public.pricing_registry_gaps
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

create table public.pricing_registry_sources (
  id uuid primary key default gen_random_uuid(),
  registry_id uuid not null references public.pricing_registry(id) on delete cascade,
  source_table text not null,
  value_column text null,
  status_column text null,
  enabled_column text null,
  version_column text null,
  scope_filter_col text null,
  scope_filter_val text null,
  notes text null,
  created_at timestamptz not null default now()
);

create unique index pricing_registry_sources_uniq_idx
  on public.pricing_registry_sources (
    registry_id,
    source_table,
    coalesce(value_column, ''),
    coalesce(scope_filter_col, ''),
    coalesce(scope_filter_val, '')
  );

alter table public.pricing_registry_sources enable row level security;
revoke all on table public.pricing_registry_sources from public, anon;
grant select on table public.pricing_registry_sources to authenticated;
create policy pricing_registry_sources_staff_read
  on public.pricing_registry_sources
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

-- ───────────────────────── 2. Seeded Registry Rows (219 rows from coverage-before.csv) ─────────────────────────
${seedStatements.join('\n\n')}

-- ───────────────────────── 3. Live State Evaluator (Safe Whitelist Dynamic SQL, Counts Only) ─────────────────────────
create or replace function public._pricing_eval_source_row(
  p_source_table text,
  p_value_column text,
  p_status_column text,
  p_enabled_column text,
  p_version_column text,
  p_scope_col text,
  p_scope_val text
)
returns table (
  live_state text,
  pending_count integer,
  active_version_count integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed_tables text[] := array[
    'commercial_rule_versions',
    'service_prices',
    'fee_versions',
    'wh_rate_versions',
    'shipping_rate_cards',
    'tk_services',
    'wh_materials',
    'ad_placements',
    'dropship_partner_rules',
    'payment_provider_settings',
    'payment_option_settings',
    'saas_plans',
    'dropship_plans',
    'dropship_products',
    'dropship_price_tiers',
    'price_tiers',
    'customer_credit_terms',
    'fx_rates',
    'dropship_fx_rates',
    'internal_charge_rules',
    'tk_stage_fee_rules',
    'dropship_pricing_rules',
    'wh_rate_plans',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'brand_method_rates',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions',
    'customer_contract_rates',
    'promotion_rules',
    'operating_expenses'
  ];
  v_has_val boolean := false;
  v_has_status boolean := false;
  v_status_udt text;
  v_has_enabled boolean := false;
  v_has_rate_status boolean := false;
  v_has_effective boolean := false;
  v_has_created boolean := false;
  v_has_id boolean := false;
  v_has_scope boolean := false;
  v_where text := 'true';
  v_active_where text;
  v_order text := '';
  v_pending integer := 0;
  v_active_vers integer := 0;
  v_cnt_total integer := 0;
  v_cnt_enabled integer := 0;
  v_cnt_disabled integer := 0;
  v_cnt_quote_req integer := 0;
  v_cnt_unset integer := 0;
  v_cnt_free integer := 0;
  v_cnt_pos integer := 0;
  v_state text := 'unconfigured';
  v_sql text;
  v_latest_state text;
begin
  if p_source_table is null or not (p_source_table = any(v_allowed_tables)) then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  if to_regclass(format('public.%I', p_source_table)) is null then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  -- Validate every mapped column against information_schema.columns (never trust raw identifiers).
  if p_value_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_value_column
    ) into v_has_val;
    if not v_has_val then
      live_state := 'unconfigured'; pending_count := 0; active_version_count := 0; return next; return;
    end if;
  end if;

  if p_status_column is not null then
    select c.udt_name into v_status_udt
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_source_table and c.column_name = p_status_column;
    v_has_status := (v_status_udt is not null);
  end if;

  if p_enabled_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_enabled_column and udt_name = 'bool'
    ) into v_has_enabled;
  end if;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'rate_status' and udt_name = 'pricing_rate_status'
  ) into v_has_rate_status;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'effective_from'
  ) into v_has_effective;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'created_at'
  ) into v_has_created;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'id'
  ) into v_has_id;

  if p_scope_col is not null and p_scope_val is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_scope_col
    ) into v_has_scope;
    if v_has_scope then
      v_where := format('%I::text = $1', p_scope_col);
    end if;
  end if;

  -- Pending approval count
  if v_has_status then
    if v_has_scope then
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending using p_scope_val;
    else
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending;
    end if;
  end if;

  -- Active version count (if versioned)
  if p_version_column is not null then
    if v_has_status then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers;
      end if;
    elsif v_has_enabled then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers;
      end if;
    end if;
  end if;

  -- Active row filter for rate-state evaluation
  v_active_where := v_where;
  if v_has_status then
    v_active_where := v_active_where || format(' and %I::text = ''active''', p_status_column);
  end if;
  if v_has_effective then
    v_active_where := v_active_where || ' and (effective_from is null or effective_from <= now())';
  end if;

  -- Special handling for time-effective unversioned price tables like service_prices when scoped to a service_code.
  if p_source_table = 'service_prices' and v_has_val and v_has_effective and v_has_scope then
    if v_has_scope and exists (select 1 from public.services sv where sv.code = p_scope_val and sv.active = false) then
      live_state := 'disabled';
      pending_count := v_pending;
      active_version_count := v_active_vers;
      return next;
      return;
    end if;
    v_order := 'order by effective_from desc' || case when v_has_created then ', created_at desc' else '' end || case when v_has_id then ', id desc' else '' end;
    v_sql := format(
      'select case when %I is null then ''unconfigured'' when %I = 0 then ''explicitly_free'' else ''configured'' end from public.%I where %s %s limit 1',
      p_value_column, p_value_column, p_source_table, v_active_where, v_order
    );
    if v_has_scope then
      execute v_sql into v_latest_state using p_scope_val;
    else
      execute v_sql into v_latest_state;
    end if;
    v_state := coalesce(v_latest_state, 'unconfigured');
    live_state := v_state;
    pending_count := v_pending;
    active_version_count := v_active_vers;
    return next;
    return;
  end if;

  -- Aggregate counts ONLY (zero commercial values retrieved)
  v_sql := format(
    'select '
    'count(*)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int '
    'from public.%I where %s',
    case when v_has_enabled then format('%I = true', p_enabled_column) else 'true' end,
    case
      when v_has_rate_status and v_has_enabled then format('(rate_status = ''DISABLED'' or %I = false)', p_enabled_column)
      when v_has_rate_status then 'rate_status = ''DISABLED'''
      when v_has_enabled then format('%I = false', p_enabled_column)
      else 'false'
    end,
    case when v_has_rate_status then 'rate_status = ''QUOTE_REQUIRED''' else 'false' end,
    case
      when v_has_val and v_has_rate_status then format('(%I is null and rate_status = ''UNSET'') or (%I is null and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'',''INCLUDED'',''TIERED'',''PASS_THROUGH''))', p_value_column, p_value_column)
      when v_has_val then format('%I is null', p_value_column)
      else 'true'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I = 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I = 0', p_value_column)
      else 'false'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I > 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I > 0', p_value_column)
      when v_has_rate_status then 'rate_status in (''INCLUDED'',''TIERED'',''PASS_THROUGH'')'
      else 'false'
    end,
    p_source_table,
    v_active_where
  );

  if v_has_scope then
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos
      using p_scope_val;
  else
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos;
  end if;

  if v_cnt_total = 0 then
    v_state := 'unconfigured';
  elsif v_cnt_pos > 0 then
    v_state := 'configured';
  elsif v_cnt_free > 0 then
    v_state := 'explicitly_free';
  elsif v_cnt_quote_req > 0 then
    v_state := 'quote_required';
  elsif v_cnt_disabled > 0 and v_cnt_enabled = 0 then
    v_state := 'disabled';
  else
    v_state := 'unconfigured';
  end if;

  live_state := v_state;
  pending_count := v_pending;
  active_version_count := v_active_vers;
  return next;
end $$;

revoke all on function public._pricing_eval_source_row(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public._pricing_eval_source_row(text, text, text, text, text, text, text) to service_role;

create or replace function public._pricing_live_registry_rows(p_department text default null)
returns table (
  registry_id uuid,
  row_seq integer,
  source_sheet text,
  coverage_id text,
  sub_id text,
  department text,
  department_raw text,
  current_status text,
  live_state text,
  has_pending_approval boolean,
  has_active_version boolean,
  missing_db_field boolean,
  missing_calculator boolean,
  missing_billing_integration boolean,
  missing_wallet_integration boolean,
  hardcoded_pricing boolean,
  ignored_setting boolean,
  launch_blocker boolean,
  evidence_ref text,
  required_fix text,
  test_id text,
  calc_code text,
  source_tables text[]
)
language sql
stable
security definer
set search_path = public
as $$
  with src_eval as (
    select
      s.registry_id,
      s.source_table,
      e.live_state,
      e.pending_count,
      e.active_version_count
    from public.pricing_registry_sources s
    cross join lateral public._pricing_eval_source_row(
      s.source_table,
      s.value_column,
      s.status_column,
      s.enabled_column,
      s.version_column,
      s.scope_filter_col,
      s.scope_filter_val
    ) e
  ),
  per_reg as (
    select
      r.id as registry_id,
      case
        when count(se.registry_id) = 0 then
          case when r.current_status = 'quote only' then 'quote_required' else 'unconfigured' end
        when bool_or(se.live_state = 'configured') then 'configured'
        when bool_or(se.live_state = 'explicitly_free') then 'explicitly_free'
        when bool_or(se.live_state = 'quote_required') or r.current_status = 'quote only' then 'quote_required'
        when bool_or(se.live_state = 'disabled') and not bool_or(se.live_state in ('configured', 'explicitly_free')) then 'disabled'
        else 'unconfigured'
      end as live_state,
      coalesce(bool_or(se.pending_count > 0), false) as has_pending_approval,
      coalesce(bool_or(se.active_version_count > 0), false) as has_active_version,
      coalesce(array_agg(distinct se.source_table order by se.source_table) filter (where se.source_table is not null), '{}') as source_tables
    from public.pricing_registry r
    left join src_eval se on se.registry_id = r.id
    group by r.id, r.current_status
  )
  select
    r.id,
    r.row_seq,
    r.source_sheet,
    r.coverage_id,
    r.sub_id,
    r.department,
    r.department_raw,
    r.current_status,
    pr.live_state,
    pr.has_pending_approval,
    pr.has_active_version,
    g.missing_db_field,
    g.missing_calculator,
    g.missing_billing_integration,
    g.missing_wallet_integration,
    g.hardcoded_pricing,
    g.ignored_setting,
    g.launch_blocker,
    r.evidence_ref,
    r.required_fix,
    r.test_id,
    r.calc_code,
    pr.source_tables
  from public.pricing_registry r
  join public.pricing_registry_gaps g on g.registry_id = r.id
  join per_reg pr on pr.registry_id = r.id
  where p_department is null or r.department = upper(btrim(p_department))
  order by r.row_seq;
$$;

revoke all on function public._pricing_live_registry_rows(text) from public, anon, authenticated;
grant execute on function public._pricing_live_registry_rows(text) to service_role;

-- ───────────────────────── 4. Staff Readiness RPCs (14 Live Counts + Filtered Drill-down) ─────────────────────────
create or replace function public.pricing_readiness_counts(p_department text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept text := nullif(upper(btrim(coalesce(p_department, ''))), '');
  v_mapped_tables text[];
  v_pending_total integer := 0;
  v_active_total integer := 0;
  v_tbl text;
  v_cnt integer;
  v_res jsonb;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  if v_dept is not null and v_dept not in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET') then
    raise exception 'INVALID_DEPARTMENT: %', v_dept;
  end if;

  select coalesce(array_agg(distinct s.source_table), '{}')
    into v_mapped_tables
    from public.pricing_registry_sources s
    join public.pricing_registry r on r.id = s.registry_id
   where v_dept is null or r.department = v_dept;

  -- Live counts of pending approvals & active versions across real versioned tables (never stored)
  if v_dept is null or 'commercial_rule_versions' = any(v_mapped_tables) then
    select count(*)::int into v_cnt from public.commercial_rule_versions where status in ('draft','submitted','approved','scheduled');
    v_pending_total := v_pending_total + v_cnt;
    select count(*)::int into v_cnt from public.commercial_rule_versions where status = 'active';
    v_active_total := v_active_total + v_cnt;
  end if;

  if v_dept is null or 'fee_versions' = any(v_mapped_tables) then
    select count(*)::int into v_cnt from public.fee_versions where status = 'pending_approval';
    v_pending_total := v_pending_total + v_cnt;
    select count(*)::int into v_cnt from public.fee_versions where status = 'active';
    v_active_total := v_active_total + v_cnt;
  end if;

  if v_dept is null or 'wh_rate_versions' = any(v_mapped_tables) then
    select count(*)::int into v_cnt from public.wh_rate_versions where status = 'pending_approval';
    v_pending_total := v_pending_total + v_cnt;
    select count(*)::int into v_cnt from public.wh_rate_versions where status = 'active';
    v_active_total := v_active_total + v_cnt;
  end if;

  if v_dept is null or 'shipping_rate_cards' = any(v_mapped_tables) then
    select count(*)::int into v_cnt from public.rate_card_imports where status in ('pending','pending_approval');
    v_pending_total := v_pending_total + v_cnt;
    select count(*)::int into v_cnt from public.shipping_rate_cards where active = true;
    v_active_total := v_active_total + v_cnt;
  end if;

  if v_dept is null or 'customer_credit_terms' = any(v_mapped_tables) then
    select count(*)::int into v_cnt from public.customer_credit_terms where status in ('pending','pending_approval');
    v_pending_total := v_pending_total + v_cnt;
    select count(*)::int into v_cnt from public.customer_credit_terms where status = 'active';
    v_active_total := v_active_total + v_cnt;
  end if;

  if v_dept is null or v_dept in ('DS','WALLET') then
    select count(*)::int into v_cnt from public.dropship_setting_changes where status = 'pending';
    v_pending_total := v_pending_total + v_cnt;
  end if;

  -- Include any future W2 governed tables deployed in pricing_governed_tables
  for v_tbl in
    select gt.table_name
      from public.pricing_governed_tables gt
     where gt.table_name <> 'commercial_rule_versions'
       and (v_dept is null or gt.table_name = any(v_mapped_tables))
  loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('select count(*)::int from public.%I where status in (''draft'',''submitted'',''approved'',''scheduled'')', v_tbl) into v_cnt;
      v_pending_total := v_pending_total + v_cnt;
      execute format('select count(*)::int from public.%I where status = ''active''', v_tbl) into v_cnt;
      v_active_total := v_active_total + v_cnt;
    end if;
  end loop;

  select jsonb_build_object(
    'department', coalesce(v_dept, 'ALL'),
    'total_items', count(*)::int,
    'configured', count(*) filter (where live_state = 'configured')::int,
    'unconfigured', count(*) filter (where live_state = 'unconfigured')::int,
    'explicitly_free', count(*) filter (where live_state = 'explicitly_free')::int,
    'quote_required', count(*) filter (where live_state = 'quote_required')::int,
    'disabled', count(*) filter (where live_state = 'disabled')::int,
    'pending_approval', v_pending_total,
    'active_versions', v_active_total,
    'missing_db_fields', count(*) filter (where missing_db_field)::int,
    'missing_calculators', count(*) filter (where missing_calculator)::int,
    'missing_billing_integrations', count(*) filter (where missing_billing_integration)::int,
    'missing_wallet_integrations', count(*) filter (where missing_wallet_integration)::int,
    'hardcoded_pricing', count(*) filter (where hardcoded_pricing)::int,
    'ignored_settings', count(*) filter (where ignored_setting)::int,
    'commercial_launch_blockers', count(*) filter (where launch_blocker)::int
  )
  into v_res
  from public._pricing_live_registry_rows(v_dept);

  return v_res;
end $$;

revoke all on function public.pricing_readiness_counts(text) from public, anon;
grant execute on function public.pricing_readiness_counts(text) to authenticated, service_role;

create or replace function public.pricing_readiness_list(
  p_filter text default 'all',
  p_department text default null,
  p_limit integer default 250,
  p_offset integer default 0
)
returns table (
  registry_id uuid,
  row_seq integer,
  source_sheet text,
  coverage_id text,
  sub_id text,
  department text,
  department_raw text,
  current_status text,
  live_state text,
  has_pending_approval boolean,
  has_active_version boolean,
  missing_db_field boolean,
  missing_calculator boolean,
  missing_billing_integration boolean,
  missing_wallet_integration boolean,
  hardcoded_pricing boolean,
  ignored_setting boolean,
  launch_blocker boolean,
  evidence_ref text,
  required_fix text,
  test_id text,
  calc_code text,
  source_tables text[]
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_filter text := lower(btrim(coalesce(nullif(p_filter, ''), 'all')));
  v_dept text := nullif(upper(btrim(coalesce(p_department, ''))), '');
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  if v_filter not in (
    'all',
    'configured', 'unconfigured', 'explicitly_free', 'quote_required', 'disabled',
    'pending_approval', 'active_versions',
    'missing_db_fields', 'missing_calculators', 'missing_billing_integrations',
    'missing_wallet_integrations', 'hardcoded_pricing', 'ignored_settings',
    'commercial_launch_blockers'
  ) then
    raise exception 'INVALID_FILTER: unknown readiness filter %', v_filter;
  end if;

  if v_dept is not null and v_dept not in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET') then
    raise exception 'INVALID_DEPARTMENT: %', v_dept;
  end if;

  return query
    select l.*
      from public._pricing_live_registry_rows(v_dept) l
     where case v_filter
       when 'all' then true
       when 'configured' then l.live_state = 'configured'
       when 'unconfigured' then l.live_state = 'unconfigured'
       when 'explicitly_free' then l.live_state = 'explicitly_free'
       when 'quote_required' then l.live_state = 'quote_required'
       when 'disabled' then l.live_state = 'disabled'
       when 'pending_approval' then l.has_pending_approval
       when 'active_versions' then l.has_active_version
       when 'missing_db_fields' then l.missing_db_field
       when 'missing_calculators' then l.missing_calculator
       when 'missing_billing_integrations' then l.missing_billing_integration
       when 'missing_wallet_integrations' then l.missing_wallet_integration
       when 'hardcoded_pricing' then l.hardcoded_pricing
       when 'ignored_settings' then l.ignored_setting
       when 'commercial_launch_blockers' then l.launch_blocker
     end
     order by l.row_seq
     limit greatest(1, least(coalesce(p_limit, 250), 500))
     offset greatest(0, coalesce(p_offset, 0));
end $$;

revoke all on function public.pricing_readiness_list(text, text, integer, integer) from public, anon;
grant execute on function public.pricing_readiness_list(text, text, integer, integer) to authenticated, service_role;

create or replace function public.pricing_readiness_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_overall jsonb;
  v_by_dept jsonb := '{}'::jsonb;
  v_d text;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  v_overall := public.pricing_readiness_counts(null);
  foreach v_d in array array['SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET'] loop
    v_by_dept := v_by_dept || jsonb_build_object(v_d, public.pricing_readiness_counts(v_d));
  end loop;

  return jsonb_build_object('overall', v_overall, 'by_department', v_by_dept);
end $$;

revoke all on function public.pricing_readiness_summary() from public, anon;
grant execute on function public.pricing_readiness_summary() to authenticated, service_role;
`;

const downSql = `-- 325.down · Revert Pricing v2 Readiness Registry & Live Readiness RPCs.

drop function if exists public.pricing_readiness_summary();
drop function if exists public.pricing_readiness_list(text, text, integer, integer);
drop function if exists public.pricing_readiness_counts(text);
drop function if exists public._pricing_live_registry_rows(text);
drop function if exists public._pricing_eval_source_row(text, text, text, text, text, text, text);

drop table if exists public.pricing_registry_sources;
drop table if exists public.pricing_registry_gaps;
drop table if exists public.pricing_registry;
`;

fs.writeFileSync(OUT_UP, upSql, 'utf8');
fs.writeFileSync(OUT_DOWN, downSql, 'utf8');
console.log(`✔ Generated ${OUT_UP} (${data.length} registry rows) and ${OUT_DOWN}`);

/**
 * Customer-safe payload & HTML/RSC/download leak scanner (Pricing v2 §5).
 * Pure module safe for Vitest, Playwright E2E, and runtime defense-in-depth checks.
 * Zero commercial values anywhere.
 */

export const FORBIDDEN_CUSTOMER_PRICING_KEYS = [
  'staff_only_details',
  'staff_only_calc',
  'internal_lines',
  'internal_cost',
  'internal_cost_minor',
  'internal_cost_only_note',
  'supplier_cost_minor',
  'supplier_unit_cost_minor',
  'goods_cost_minor',
  'goods_cost_cents',
  'carrier_cost_minor',
  'shipping_cost_cents',
  'shipping_cost_minor',
  'factory_cost_minor',
  'cost_minor',
  'unit_cost_minor',
  'octopus_cost_minor',
  'direct_variable_costs_minor',
  'fixed_opex_minor',
  'markup_bp',
  'shipping_markup_pct',
  'shipping_markup_bp',
  'ds_markup_bp',
  'pool_markup_bp',
  'markup_fixed_minor',
  'margin_bp',
  'min_margin_bp',
  'below_min_margin',
  'pool_margin_bp',
  'octopus_margin_minor',
  'octopus_margin_bp',
  'gross_profit_minor',
  'contribution_minor',
  'operating_profit_minor',
  'provider_fee_minor',
  'provider_cost_minor',
  'provider_rate_bp',
  'fx_spread_minor',
  'fx_spread_bp',
  'partner_commission_minor',
  'partner_payout_minor',
  'carrier_code',
  'carrier_service_code',
  'rate_card_id',
  'approval_multiplier',
  'override_reason',
  'approved_by',
  'proposed_by',
] as const;

const FORBIDDEN_KEY_SET = new Set<string>(FORBIDDEN_CUSTOMER_PRICING_KEYS);

const FORBIDDEN_KEY_FRAGMENT_RE =
  /(?:margin|markup|internal_cost|staff_only|supplier_cost|supplier_unit_cost|carrier_cost|carrier_code|carrier_service|factory_cost|approval_multiplier|fixed_opex|provider_cost|provider_fee|fx_spread|partner_payout)/i;

export const FORBIDDEN_CARRIER_NAMES = [
  'yunexpress',
  '4px',
  'yanwen',
  'cainiao',
  'dhl',
  'fedex',
  'ups',
  'aramex',
  'sf express',
  'sf-express',
] as const;

const CARRIER_NAME_RE = /\b(?:yunexpress|4px|yanwen|cainiao|dhl|fedex|ups|aramex|sf\s*express|sf-express)\b/i;

function isNonEmptyStaffDetails(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false;
  if (Array.isArray(val)) return val.length > 0;
  return Object.keys(val as Record<string, unknown>).length > 0;
}

/**
 * Recursively inspects any JSON DTO (RPC response, Server Action payload, downloaded quote JSON)
 * for staff-only fields, INTERNAL_COST lines, or carrier identifiers.
 */
export function scanJsonForCustomerLeaks(val: unknown, path = 'root', leaks: string[] = []): string[] {
  if (val === null || val === undefined) return leaks;

  if (typeof val === 'string') {
    if (/\bINTERNAL_COST\b/i.test(val)) {
      leaks.push(`${path}=INTERNAL_COST`);
    }
    const carrierMatch = val.match(CARRIER_NAME_RE);
    if (carrierMatch) {
      leaks.push(`${path} contains carrier name "${carrierMatch[0]}"`);
    }
    return leaks;
  }

  if (typeof val !== 'object') return leaks;

  if (Array.isArray(val)) {
    val.forEach((item, idx) => scanJsonForCustomerLeaks(item, `${path}[${idx}]`, leaks));
    return leaks;
  }

  const record = val as Record<string, unknown>;
  if (String(record.rate_status ?? '').toUpperCase() === 'INTERNAL_COST') {
    leaks.push(`${path}.rate_status=INTERNAL_COST`);
  }
  if (String(record.display_state ?? '').toUpperCase() === 'INTERNAL_COST') {
    leaks.push(`${path}.display_state=INTERNAL_COST`);
  }
  if (record.staff_only_calc === true) {
    leaks.push(`${path}.staff_only_calc=true`);
  }

  for (const [k, v] of Object.entries(record)) {
    if (k === 'staff_only_details') {
      if (isNonEmptyStaffDetails(v)) {
        leaks.push(`${path}.${k}`);
      }
      continue;
    }
    if (FORBIDDEN_KEY_SET.has(k) || FORBIDDEN_KEY_FRAGMENT_RE.test(k)) {
      leaks.push(`${path}.${k}`);
    }
    scanJsonForCustomerLeaks(v, `${path}.${k}`, leaks);
  }
  return leaks;
}

/**
 * Scans rendered HTML, Next.js RSC flight payloads (`__next_f`), error text, or printable quote HTML
 * for leaked staff-only keys, INTERNAL_COST markers, or carrier codes.
 */
export function scanRenderedHtmlForCustomerLeaks(
  htmlOrText: string,
  opts: {
    checkVisibleText?: string;
    expectGatedText?: string;
    calculatorSectionHtml?: string;
  } = {},
): string[] {
  const leaks: string[] = [];
  const raw = htmlOrText ?? '';

  // 1. Check serialized JSON/RSC keys in full HTML + __next_f payload
  for (const key of FORBIDDEN_CUSTOMER_PRICING_KEYS) {
    if (key === 'staff_only_details') {
      // Allow empty placeholder if ever serialized as {} or omitted, forbid any non-empty staff_only_details object
      if (/"staff_only_details"\s*:\s*\{[^}]+\}/.test(raw) || /\\"staff_only_details\\"\s*:\s*\{[^}]+\}/.test(raw)) {
        leaks.push('serialized non-empty staff_only_details');
      }
      continue;
    }
    if (key === 'staff_only_calc') {
      if (/"staff_only_calc"\s*:\s*true/.test(raw) || /\\"staff_only_calc\\"\s*:\s*true/.test(raw)) {
        leaks.push('serialized staff_only_calc=true');
      }
      continue;
    }
    const keyRe = new RegExp(`(?:\\\\?"|\\b)${key}(?:\\\\?"|\\s*:)`);
    if (keyRe.test(raw)) {
      leaks.push(`serialized forbidden key "${key}"`);
    }
  }

  // 2. INTERNAL_COST token must never appear in customer HTML, RSC, or downloads
  if (/\bINTERNAL_COST\b/.test(raw)) {
    leaks.push('INTERNAL_COST present in customer output');
  }

  // 3. Check JSON-key pattern for any custom margin/markup/cost/internal/supplier/carrier fields in RSC/HTML
  const rscKeyRe = /"([a-z0-9_]*(?:margin|markup|internal_cost|supplier_cost|carrier_cost|factory_cost|approval_multiplier)[a-z0-9_]*)"\s*:/gi;
  for (const m of raw.matchAll(rscKeyRe)) {
    leaks.push(`serialized key "${m[1]}"`);
  }

  // 4. Optional visible/calculator section checks
  const target = opts.calculatorSectionHtml ?? opts.checkVisibleText;
  if (target) {
    const carrierMatch = target.match(CARRIER_NAME_RE);
    if (carrierMatch) {
      leaks.push(`carrier name "${carrierMatch[0]}" visible in customer calculator output`);
    }
    if (/\b(supplier cost|carrier cost|octopus margin|markup|internal cost|factory cost|margin floor)\b/i.test(target)) {
      leaks.push('staff-only terminology visible in customer calculator output');
    }
  }

  // 5. Gated check: while department launch switch is OFF, must display exact launch gate and zero breakdown amounts
  if (opts.expectGatedText && opts.calculatorSectionHtml) {
    if (!opts.calculatorSectionHtml.includes(opts.expectGatedText)) {
      leaks.push(`missing expected gate text "${opts.expectGatedText}"`);
    }
    if (/\b(?:US\u0024|CN¥|AED|EUR|GBP)\s*\d/.test(opts.calculatorSectionHtml)) {
      leaks.push('numeric currency breakdown visible while department switch is OFF');
    }
  }

  return [...new Set(leaks)];
}

/**
 * Defense-in-depth runtime assertion: throws if a customer-bound payload contains any staff-only key.
 */
export function assertCustomerSafePayload<T>(payload: T, label = 'customer payload'): T {
  const leaks = scanJsonForCustomerLeaks(payload, label);
  if (leaks.length > 0) {
    throw new Error(`CUSTOMER_LEAK_BLOCKED: ${leaks.slice(0, 5).join(', ')}`);
  }
  return payload;
}

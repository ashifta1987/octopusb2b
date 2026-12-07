import type {
  PricingBaseRequest,
  PricingCalculationResult,
  PricingCalculatorCode,
  PricingCalculatorMeta,
  PricingFreezeActionResult,
} from './types';

/**
 * Thin typed TypeScript facade for the PostgreSQL Pricing v2 Engine (migrations 330–332).
 *
 * SECURITY & ARCHITECTURE INVARIANTS:
 * - Zero pricing, margin, markup, rounding, or currency math lives in TypeScript.
 * - Audience ('staff' vs 'customer') is NEVER sent from TS; Postgres determines it strictly
 *   server-side from the authenticated caller's session/role/permissions.
 * - Zero commercial values anywhere in this module.
 */

export interface PricingRpcClient {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
}

const STRIP_PRIVILEGE_KEYS = ['audience', 'is_staff', 'include_costs'] as const;

export const PRICING_CALCULATOR_REGISTRY: Record<PricingCalculatorCode, PricingCalculatorMeta> = {
  A: {
    code: 'A',
    rpcName: 'pricing_calc_membership',
    title: 'Membership & Plan Comparison',
    visibility: 'customer_and_staff',
    legacyFallbacks: ['dropship_plans', 'saas_plans'],
  },
  B: {
    code: 'B',
    rpcName: 'pricing_calc_rfq_sample',
    title: 'RFQ & Sample Fee',
    visibility: 'customer_and_staff',
    legacyFallbacks: ['current_service_price'],
  },
  C: {
    code: 'C',
    rpcName: 'pricing_calc_sourcing',
    title: 'Sourcing Commission & Resale',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['price_tiers', 'product_costs'],
  },
  D: {
    code: 'D',
    rpcName: 'pricing_calc_branding',
    title: 'Branding (Package vs Standalone)',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: [],
  },
  E: {
    code: 'E',
    rpcName: 'pricing_calc_turnkey',
    title: 'Turnkey & China Visits',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['tk_trip_estimate', 'tk_deposit_pct', 'tk_deposit_pct_custom'],
  },
  F: {
    code: 'F',
    rpcName: 'pricing_calc_moq_pool',
    title: 'MOQ Pool Allocation & Settlement',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['pool_unit_price'],
  },
  G: {
    code: 'G',
    rpcName: 'pricing_calc_dropship',
    title: 'Dropship Landed, Fulfilment & Merchant Profit',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['get_dropship_order_quote', 'ds_self_ship_quote', 'dropship_rate_estimate', 'ds_price_compute', 'ds_profit_bp'],
  },
  H: {
    code: 'H',
    rpcName: 'pricing_calc_warehouse',
    title: 'Warehouse (3PL) Monthly & Lot Occupancy',
    visibility: 'customer_and_staff',
    legacyFallbacks: ['wh_invoice_compute', 'wh_rate_at'],
  },
  I: {
    code: 'I',
    rpcName: 'pricing_calc_shipping',
    title: 'Shipping & Freight Quote',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['shipping_rate_cards', 'quote_carrier_rates'],
  },
  J: {
    code: 'J',
    rpcName: 'pricing_calc_ads_finance',
    title: 'Advertising & Shared Finance',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: ['convert_amount', 'payment_provider_settings', 'dropship_partner_rules'],
  },
  K: {
    code: 'K',
    rpcName: 'pricing_calc_profitability',
    title: 'Internal Profitability & Break-Even',
    visibility: 'staff_only',
    legacyFallbacks: ['cc_report', 'division_report'],
  },
  L: {
    code: 'L',
    rpcName: 'pricing_calc_consolidated_quote',
    title: 'Consolidated Quote Builder',
    visibility: 'customer_safe_staff_extended',
    legacyFallbacks: [],
  },
};

function sanitizeEnginePayload(request: PricingBaseRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(request ?? {})) {
    if ((STRIP_PRIVILEGE_KEYS as readonly string[]).includes(k)) continue;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function callEngineRpc<T>(
  client: PricingRpcClient,
  fnName: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await client.rpc(fnName, args);
  if (error) {
    throw new Error(error.message || `Pricing RPC ${fnName} failed`);
  }
  return data as T;
}

/** Authoritative engine calculation (server chooses staff vs customer projection from caller). */
export async function pricingCalculate(
  client: PricingRpcClient,
  request: PricingBaseRequest,
): Promise<PricingCalculationResult> {
  return callEngineRpc<PricingCalculationResult>(client, 'pricing_calculate', {
    p_request: sanitizeEnginePayload(request),
  });
}

/** Explicit customer-safe quote projection (always strips INTERNAL_COST and margins). */
export async function pricingCustomerQuote(
  client: PricingRpcClient,
  request: PricingBaseRequest,
): Promise<PricingCalculationResult> {
  return callEngineRpc<PricingCalculationResult>(client, 'pricing_customer_quote', {
    p_request: sanitizeEnginePayload(request),
  });
}

/** Explicit staff-only quote projection (requires AAL2 staff caller). */
export async function pricingStaffQuote(
  client: PricingRpcClient,
  request: PricingBaseRequest,
): Promise<PricingCalculationResult> {
  return callEngineRpc<PricingCalculationResult>(client, 'pricing_staff_quote', {
    p_request: sanitizeEnginePayload(request),
  });
}

/** Freeze an existing calculation into pricing_quote_freezes. */
export async function pricingFreezeFromCalculation(
  client: PricingRpcClient,
  calculationId: string,
  targetType: string,
  targetId: string,
): Promise<PricingFreezeActionResult> {
  return callEngineRpc<PricingFreezeActionResult>(client, 'pricing_freeze_from_calculation', {
    p_calculation_id: calculationId,
    p_target_type: targetType,
    p_target_id: targetId,
  });
}

/** Re-accept a frozen quote after scope changed (records immutable revision). */
export async function pricingReacceptQuoteFreeze(
  client: PricingRpcClient,
  targetType: string,
  targetId: string,
  calculationId: string,
): Promise<PricingFreezeActionResult> {
  return callEngineRpc<PricingFreezeActionResult>(client, 'pricing_reaccept_quote_freeze', {
    p_target_type: targetType,
    p_target_id: targetId,
    p_calculation_id: calculationId,
  });
}

/** Named Calculator A–L facade wrappers (all delegate straight to PostgreSQL). */
export async function runCalculator(
  client: PricingRpcClient,
  code: PricingCalculatorCode,
  request: Omit<PricingBaseRequest, 'calc_type'>,
): Promise<PricingCalculationResult> {
  const meta = PRICING_CALCULATOR_REGISTRY[code];
  return callEngineRpc<PricingCalculationResult>(client, meta.rpcName, {
    p_request: sanitizeEnginePayload(request),
  });
}

export const calcMembershipComparison = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'A', request);

export const calcRfqSample = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'B', request);

export const calcSourcing = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'C', request);

export const calcBranding = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'D', request);

export const calcTurnkey = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'E', request);

export const calcMoqPool = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'F', request);

export const calcDropship = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'G', request);

export const calcWarehouse = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'H', request);

export const calcShipping = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'I', request);

export const calcAdsFinance = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'J', request);

export const calcProfitability = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'K', request);

export const calcConsolidatedQuote = (client: PricingRpcClient, request: Omit<PricingBaseRequest, 'calc_type'>) =>
  runCalculator(client, 'L', request);

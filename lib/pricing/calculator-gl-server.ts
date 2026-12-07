import 'server-only';
import { pricingCustomerQuote, pricingStaffQuote, type PricingRpcClient } from './engine';
import type {
  AdBudgetSummary,
  ConsolidatedLineMeta,
  ConsolidatedMetaSummary,
  MerchantProfitBreakdown,
} from './calculators-g-l';
import type { SavedCalculationSummary } from './calculators';
import type { PricingCalculationResult, PricingCalculatorCode, PricingEngineLine } from './types';

function nonNegInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function buildMerchantProfitBreakdown(
  inputs: Record<string, unknown>,
  result: Pick<PricingCalculationResult, 'requires_quote'> & Record<string, unknown>,
): MerchantProfitBreakdown | null {
  const retail = result.merchant_retail_minor != null ? Number(result.merchant_retail_minor) : null;
  if (retail == null || !Number.isFinite(retail)) return null;

  const landed =
    result.landed_minor != null && Number.isFinite(Number(result.landed_minor))
      ? Number(result.landed_minor)
      : null;
  const gross =
    result.requires_quote || landed == null
      ? null
      : result.merchant_profit_minor != null
        ? Number(result.merchant_profit_minor)
        : retail - landed;

  const ad = nonNegInt(inputs.merchant_ad_spend_minor);
  const plat = nonNegInt(inputs.merchant_platform_fee_minor);
  const ret = nonNegInt(inputs.merchant_returns_allowance_minor);
  const oth = nonNegInt(inputs.merchant_other_expense_minor);
  const totalExp = ad + plat + ret + oth;

  return {
    retail_price_minor: retail,
    landed_minor: landed,
    gross_merchant_profit_minor: gross,
    merchant_ad_spend_minor: ad,
    merchant_platform_fee_minor: plat,
    merchant_returns_allowance_minor: ret,
    merchant_other_expense_minor: oth,
    total_merchant_expenses_minor: totalExp,
    net_merchant_profit_minor: gross != null ? gross - totalExp : null,
    gross_merchant_profit_bp:
      result.merchant_profit_bp != null && Number.isFinite(Number(result.merchant_profit_bp))
        ? Number(result.merchant_profit_bp)
        : null,
  };
}

function buildAdBudgetSummary(
  inputs: Record<string, unknown>,
  lines: PricingEngineLine[],
): AdBudgetSummary | null {
  if (inputs.daily_budget_minor == null || inputs.daily_budget_minor === '') return null;
  const cap = nonNegInt(inputs.daily_budget_minor);
  const spent = nonNegInt(inputs.spent_today_minor);
  const adLine = lines.find((l) => l.code === 'ad_clicks');
  const charge = adLine?.amount_minor != null ? Math.max(0, Number(adLine.amount_minor)) : 0;
  return {
    daily_budget_minor: cap,
    spent_today_minor: spent,
    valid_clicks_charge_minor: charge,
    remaining_budget_minor: Math.max(0, cap - spent - charge),
  };
}

function buildConsolidatedMeta(inputs: Record<string, unknown>): ConsolidatedMetaSummary | null {
  const items = Array.isArray(inputs.items) ? (inputs.items as Array<Record<string, unknown>>) : [];
  if (items.length === 0) return null;

  const counts: Record<'product' | 'service' | 'expense' | 'credit', number> = {
    product: 0,
    service: 0,
    expense: 0,
    credit: 0,
  };
  const modes = new Set<string>();
  const itemMeta: ConsolidatedLineMeta[] = items.map((it, index) => {
    const rawKind = String(it.line_kind ?? 'service').toLowerCase();
    const kind: 'product' | 'service' | 'expense' | 'credit' =
      rawKind === 'product' || rawKind === 'expense' || rawKind === 'credit' ? rawKind : 'service';
    counts[kind]++;
    const fm = it.fulfilment_mode ? String(it.fulfilment_mode) : undefined;
    if (fm) modes.add(fm);
    return {
      index,
      line_kind: kind,
      fulfilment_mode: fm,
      division_code: it.division_code ? String(it.division_code) : undefined,
      ref_id: it.ref_id ? String(it.ref_id) : undefined,
      service_code: it.service_code ? String(it.service_code) : undefined,
    };
  });

  return {
    split_fulfilment: modes.size > 1,
    fulfilment_modes: [...modes],
    line_kind_counts: counts,
    item_meta: itemMeta,
  };
}

/**
 * Server-side result enrichment for Calculators G, I, J, L.
 * Calls authoritative PostgreSQL RPCs for billable shipping documents (I)
 * and computes strictly merchant-input/display summaries server-side.
 */
export async function enrichCalculatorResultServerSide(args: {
  client: PricingRpcClient;
  audience: 'customer' | 'staff';
  calcCode: PricingCalculatorCode;
  payload: Record<string, unknown>;
  result: PricingCalculationResult;
}): Promise<PricingCalculationResult> {
  const { client, audience, calcCode, payload, result } = args;
  let enriched: PricingCalculationResult = result;

  // G: Merchant retail profit breakdown after merchant-entered expenses (no Octopus margin)
  if (calcCode === 'G') {
    const breakdown = buildMerchantProfitBreakdown(payload, enriched);
    if (breakdown) {
      enriched = { ...enriched, merchant_profit_breakdown: breakdown };
    }
  }

  // I: Shipping documents line evaluated strictly via PostgreSQL charge event
  if (calcCode === 'I' && payload.doc_service_code) {
    const docCode = String(payload.doc_service_code).trim();
    if (docCode === 'ops_included') {
      const docLine: PricingEngineLine = {
        code: 'shipping_ops_docs',
        label: 'Standard ops shipping docs (packing list / commercial invoice)',
        rate_status: 'INCLUDED',
        display_state: 'INCLUDED',
        qty: 1,
        unit: 'per_shipment',
        amount_minor: 0,
      };
      enriched = { ...enriched, lines: [...(enriched.lines ?? []), docLine] };
    } else if (/^doc_(?:coo|legalization|export_decl|bl_amendment)$/.test(docCode)) {
      const quoteFn = audience === 'staff' ? pricingStaffQuote : pricingCustomerQuote;
      const docRes = await quoteFn(client, {
        calc_type: 'event',
        service_code: docCode,
        currency: enriched.currency || String(payload.currency || 'USD'),
        persist: false,
      });
      const docLines = Array.isArray(docRes.lines) ? docRes.lines : [];
      const docAmt = docRes.total_minor != null ? Number(docRes.total_minor) : null;
      const docRequiresQuote = Boolean(docRes.requires_quote);
      const nextTotal =
        !enriched.requires_quote && !docRequiresQuote && enriched.total_minor != null && docAmt != null
          ? Number(enriched.total_minor) + docAmt
          : docRequiresQuote
            ? null
            : enriched.total_minor;
      enriched = {
        ...enriched,
        lines: [...(enriched.lines ?? []), ...docLines],
        requires_quote: Boolean(enriched.requires_quote || docRequiresQuote),
        total_minor: nextTotal,
        total_due_now_minor:
          !docRequiresQuote && enriched.total_due_now_minor != null && docAmt != null
            ? Number(enriched.total_due_now_minor) + docAmt
            : docRequiresQuote
              ? null
              : enriched.total_due_now_minor,
      };
    }
  }

  // J: Remaining daily ad budget summary
  if (calcCode === 'J') {
    const adSummary = buildAdBudgetSummary(payload, enriched.lines ?? []);
    if (adSummary) {
      enriched = { ...enriched, ad_budget_summary: adSummary };
    }
  }

  // L: Line categories & split fulfilment metadata
  if (calcCode === 'L') {
    const meta = buildConsolidatedMeta(payload);
    if (meta) {
      enriched = { ...enriched, consolidated_meta: meta };
    }
  }

  return enriched;
}

/** Rehydrates server-side G/J/L metadata when reopening a saved calculation. */
export function enrichSavedCalculationSummary(
  saved: SavedCalculationSummary,
): SavedCalculationSummary & Record<string, unknown> {
  const code = String(saved.calc_code ?? '').toUpperCase();
  const out: SavedCalculationSummary & Record<string, unknown> = { ...saved };

  if (code === 'G') {
    const inputs = saved.inputs ?? {};
    const mode = String(inputs.quote_mode ?? 'order');
    const retail = inputs.retail_price_minor != null
      ? Number(inputs.retail_price_minor)
      : mode === 'retail' && saved.total_minor != null
        ? Number(saved.total_minor)
        : null;
    if (retail != null && Number.isFinite(retail)) {
      const landed =
        mode === 'retail'
          ? inputs.landed_minor != null
            ? Number(inputs.landed_minor)
            : null
          : !saved.requires_quote && saved.total_minor != null
            ? Number(saved.total_minor)
            : null;
      const breakdown = buildMerchantProfitBreakdown(inputs, {
        requires_quote: saved.requires_quote,
        merchant_retail_minor: retail,
        landed_minor: landed,
      });
      if (breakdown) out.merchant_profit_breakdown = breakdown;
    }
  } else if (code === 'J') {
    const adSummary = buildAdBudgetSummary(saved.inputs ?? {}, saved.lines ?? []);
    if (adSummary) out.ad_budget_summary = adSummary;
  } else if (code === 'L') {
    const meta = buildConsolidatedMeta(saved.inputs ?? {});
    if (meta) out.consolidated_meta = meta;
  }

  return out;
}

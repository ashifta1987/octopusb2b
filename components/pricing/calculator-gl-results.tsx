'use client';

import Link from 'next/link';
import { cn } from '@/lib/cn';
import { formatMoneyMinor } from '@/lib/pricing/calculators';
import {
  formatRouteRejectionMessage,
  UNKNOWN_COST_LABEL,
  type AdBudgetSummary,
  type ConsolidatedMetaSummary,
  type MerchantProfitBreakdown,
} from '@/lib/pricing/calculators-g-l';
import type { PricingCalculationResult, PricingCalculatorCode } from '@/lib/pricing/types';

export interface CalculatorGLResultsProps {
  code: PricingCalculatorCode;
  isStaff: boolean;
  currency: string;
  result: PricingCalculationResult;
  values: Record<string, unknown>;
}

/**
 * Specialized result views for Calculators G–L rendered inside CalculatorShell.
 * Strictly respects customer/staff isolation and fail-closed unknown/unset semantics.
 */
export function CalculatorGLResults({
  code,
  isStaff,
  currency,
  result,
  values,
}: CalculatorGLResultsProps) {
  const rec = result as Record<string, unknown>;
  const routeRejectMsg = formatRouteRejectionMessage(result);

  if (code === 'G') {
    const breakdown = (rec.merchant_profit_breakdown as MerchantProfitBreakdown | undefined) ?? null;
    const hasRetailInput =
      breakdown != null || (values.retail_price_minor != null && String(values.retail_price_minor).trim() !== '');
    const billedWeightG = rec.billed_weight_g != null ? Number(rec.billed_weight_g) : null;
    const unitCbm = rec.unit_cbm != null ? String(rec.unit_cbm) : null;

    return (
      <div className="flex flex-col gap-3">
        {routeRejectMsg && (
          <div
            role="alert"
            data-testid="calc-g-route-rejected"
            className="rounded-[12px] border border-bad/40 bg-bad-bg px-4 py-3 text-xs font-semibold text-bad"
          >
            {routeRejectMsg}
          </div>
        )}

        {(billedWeightG != null || unitCbm != null) && (
          <div className="rounded-[12px] border border-line bg-pearl px-4 py-3 text-xs flex flex-wrap gap-4">
            {billedWeightG != null && (
              <div>
                <span className="text-muted">Billed weight: </span>
                <strong className="mono text-ink">{billedWeightG} g</strong>
              </div>
            )}
            {unitCbm != null && (
              <div>
                <span className="text-muted">Unit volume: </span>
                <strong className="mono text-ink">{unitCbm} m³</strong>
              </div>
            )}
            <div>
              <span className="text-muted">Duty: </span>
              <strong className="text-ink">INFORMATIONAL (Octopus never charges duty)</strong>
            </div>
          </div>
        )}

        {hasRetailInput && (
          <div
            data-testid="calc-g-merchant-profit"
            className="rounded-[14px] border border-line bg-white p-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="m-0 text-sm font-bold text-ink">Merchant retail profit view</h3>
              {breakdown?.gross_merchant_profit_bp != null && (
                <span className="rounded-full bg-tint px-2.5 py-0.5 text-[11px] font-bold text-coral-text mono">
                  Gross profit: {(breakdown.gross_merchant_profit_bp / 100).toFixed(2)}%
                </span>
              )}
            </div>
            {!breakdown || breakdown.landed_minor == null ? (
              <p className="m-0 text-muted">
                Awaiting landed fulfilment cost quote before merchant retail profit can be evaluated.
              </p>
            ) : (
              <dl className="m-0 grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <dt className="text-muted">Retail selling price</dt>
                  <dd className="m-0 mt-0.5 font-bold mono text-ink">
                    {formatMoneyMinor(breakdown.retail_price_minor, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Fulfilment / landed cost</dt>
                  <dd className="m-0 mt-0.5 font-bold mono text-ink">
                    {formatMoneyMinor(breakdown.landed_minor, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Gross profit (before store expenses)</dt>
                  <dd className="m-0 mt-0.5 font-bold mono text-ink">
                    {formatMoneyMinor(breakdown.gross_merchant_profit_minor, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Merchant expenses (ads + platform + returns + other)</dt>
                  <dd className="m-0 mt-0.5 font-bold mono text-ink">
                    {formatMoneyMinor(breakdown.total_merchant_expenses_minor, currency)}
                  </dd>
                </div>
                <div className="col-span-2 sm:col-span-2">
                  <dt className="text-muted">Net merchant profit after expenses</dt>
                  <dd
                    data-testid="calc-g-net-profit"
                    className={cn(
                      'm-0 mt-0.5 font-extrabold text-sm mono',
                      (breakdown.net_merchant_profit_minor ?? 0) < 0 ? 'text-bad' : 'text-ok',
                    )}
                  >
                    {breakdown.net_merchant_profit_minor != null && breakdown.net_merchant_profit_minor < 0 ? '-' : ''}
                    {breakdown.net_merchant_profit_minor != null
                      ? formatMoneyMinor(Math.abs(breakdown.net_merchant_profit_minor), currency)
                      : '—'}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}
      </div>
    );
  }

  if (code === 'H') {
    const modeLabel =
      String(rec.mode ?? 'estimate') === 'invoice_preview'
        ? 'Monthly invoice preview'
        : 'Estimated monthly cost (prospect / pre-application)';
    const daysFactor = rec.days_in_month_factor != null ? Number(rec.days_in_month_factor) : null;
    const topup = rec.topup_minor != null ? Number(rec.topup_minor) : 0;

    return (
      <div
        data-testid="calc-h-summary"
        className="rounded-[14px] border border-line bg-pearl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-full bg-ink px-2.5 py-0.5 text-[11px] font-bold text-white">
            {modeLabel}
          </span>
          {daysFactor != null && (
            <span className="text-muted">
              Month factor: <strong className="mono text-ink">{daysFactor} days</strong>
            </span>
          )}
        </div>
        {topup > 0 && (
          <span className="mono font-bold text-warn">
            Monthly minimum top-up included: {formatMoneyMinor(topup, currency)}
          </span>
        )}
      </div>
    );
  }

  if (code === 'I') {
    const actualG = rec.actual_weight_g != null ? Number(rec.actual_weight_g) : null;
    const volG = rec.volumetric_weight_g != null ? Number(rec.volumetric_weight_g) : null;
    const billedG = rec.billed_weight_g != null ? Number(rec.billed_weight_g) : null;
    const divisor = rec.volumetric_divisor != null ? Number(rec.volumetric_divisor) : null;
    const stepG = rec.step_g != null ? Number(rec.step_g) : null;
    const parcelCount = rec.parcel_count != null ? Number(rec.parcel_count) : null;
    const incoterm = rec.incoterm ? String(rec.incoterm) : null;

    return (
      <div className="flex flex-col gap-3">
        {routeRejectMsg && (
          <div
            role="alert"
            data-testid="calc-i-route-rejected"
            className="rounded-[12px] border border-bad/40 bg-bad-bg px-4 py-3 text-xs font-semibold text-bad"
          >
            {routeRejectMsg}
          </div>
        )}

        <div
          data-testid="calc-i-shipping-summary"
          className="rounded-[14px] border border-line bg-white p-4 text-xs flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-bold text-ink">Weight, rounding &amp; duty responsibility</h3>
            <span
              data-testid="calc-i-duty-info"
              className="rounded-full border border-line-strong bg-pearl px-2.5 py-0.5 text-[11px] font-bold text-ink"
            >
              Duty: INFORMATIONAL (Octopus never charges duty)
            </span>
          </div>
          <dl className="m-0 grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <dt className="text-muted">Actual weight</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">{actualG != null ? `${actualG} g` : '—'}</dd>
            </div>
            <div>
              <dt className="text-muted">Volumetric weight</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">
                {volG != null ? `${volG} g` : '—'}
                {divisor != null ? ` (div ${divisor})` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Chargeable weight</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">
                {billedG != null ? `${billedG} g` : '—'}
                {stepG != null ? ` (step ${stepG} g)` : ''}
              </dd>
            </div>
            {parcelCount != null && (
              <div>
                <dt className="text-muted">Parcels</dt>
                <dd className="m-0 mt-0.5 font-bold mono text-ink">{parcelCount}</dd>
              </div>
            )}
            {incoterm && (
              <div>
                <dt className="text-muted">Terms</dt>
                <dd className="m-0 mt-0.5 font-bold mono text-ink">{incoterm}</dd>
              </div>
            )}
          </dl>
        </div>
      </div>
    );
  }

  if (code === 'J') {
    const adBudget = (rec.ad_budget_summary as AdBudgetSummary | undefined) ?? null;
    const fxConv = rec.fx_converted_minor != null ? Number(rec.fx_converted_minor) : null;
    const refundable = rec.refundable_balance_minor != null ? Number(rec.refundable_balance_minor) : null;
    const toCur = String(values.to_currency ?? currency).toUpperCase();

    return (
      <div
        data-testid="calc-j-summary"
        className="rounded-[14px] border border-line bg-white p-4 text-xs flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-sm font-bold text-ink">
            {isStaff ? 'Advertising budget, FX & settlement' : 'Advertising budget & refundable balance'}
          </h3>
          {!isStaff && (
            <span className="rounded-full bg-pearl border border-line px-2.5 py-0.5 text-[11px] font-semibold text-muted">
              Customer budget view
            </span>
          )}
        </div>
        <dl className="m-0 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {adBudget && (
            <>
              <div>
                <dt className="text-muted">Daily budget cap</dt>
                <dd className="m-0 mt-0.5 font-bold mono text-ink">
                  {formatMoneyMinor(adBudget.daily_budget_minor, currency)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Remaining funds</dt>
                <dd data-testid="calc-j-remaining-budget" className="m-0 mt-0.5 font-bold mono text-ok">
                  {formatMoneyMinor(adBudget.remaining_budget_minor, currency)}
                </dd>
              </div>
            </>
          )}
          {fxConv != null && (
            <div>
              <dt className="text-muted">FX converted</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">{formatMoneyMinor(fxConv, toCur)}</dd>
            </div>
          )}
          {refundable != null && (
            <div>
              <dt className="text-muted">Refundable balance</dt>
              <dd data-testid="calc-j-refundable" className="m-0 mt-0.5 font-bold mono text-ink">
                {formatMoneyMinor(refundable, currency)}
              </dd>
            </div>
          )}
        </dl>
      </div>
    );
  }

  if (code === 'K' && isStaff) {
    const status = String(rec.profit_status ?? 'unknown');
    const isUnknown = status === 'unknown';
    const unknownReasons = Array.isArray(rec.unknown_reasons) ? rec.unknown_reasons.map(String) : [];
    const gross = rec.gross_profit_minor != null ? Number(rec.gross_profit_minor) : null;
    const varCosts = rec.direct_variable_costs_minor != null ? Number(rec.direct_variable_costs_minor) : null;
    const contrib = rec.contribution_minor != null ? Number(rec.contribution_minor) : null;
    const contribBp = rec.contribution_margin_bp != null ? Number(rec.contribution_margin_bp) : null;
    const opProfit = rec.operating_profit_minor != null ? Number(rec.operating_profit_minor) : null;
    const breakEven = rec.break_even_sales_minor != null ? Number(rec.break_even_sales_minor) : null;
    const isLossMaking =
      !isUnknown &&
      ((gross != null && gross < 0) || (contrib != null && contrib < 0) || (opProfit != null && opProfit < 0));

    const fmtSigned = (v: number | null) => {
      if (isUnknown || v == null) return UNKNOWN_COST_LABEL;
      return `${v < 0 ? '-' : ''}${formatMoneyMinor(Math.abs(v), currency)}`;
    };

    return (
      <div className="flex flex-col gap-3" data-testid="calc-k-profitability">
        {isLossMaking && (
          <div
            role="alert"
            data-testid="calc-k-loss-flag"
            className="rounded-[12px] border border-bad/40 bg-bad-bg px-4 py-3 text-xs font-bold text-bad"
          >
            LOSS-MAKING — Negative contribution or profit detected. Review pricing and approval policy before proceeding.
          </div>
        )}

        {isUnknown && (
          <div
            role="status"
            data-testid="calc-k-unknown-banner"
            className="rounded-[12px] border border-warn-line bg-warn-bg px-4 py-3 text-xs text-ink"
          >
            <div className="font-bold text-warn">{UNKNOWN_COST_LABEL}</div>
            <p className="m-0 mt-1 text-black">
              Missing or incomplete cost inputs are never treated as zero or profit.
              {unknownReasons.length > 0 ? ` Reasons: ${unknownReasons.join(', ')}` : ''}
            </p>
          </div>
        )}

        <div className="rounded-[14px] border border-line bg-white p-4 text-xs flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="m-0 text-sm font-bold text-ink">Internal profitability ({String(rec.mode ?? 'estimated')})</h3>
              <span
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase',
                  isLossMaking
                    ? 'bg-bad-bg text-bad border-bad/40'
                    : isUnknown
                      ? 'bg-warn-bg text-warn border-warn-line'
                      : 'bg-ok-bg text-ok border-ok-line',
                )}
              >
                {status}
              </span>
            </div>
            <Link href="/admin/pricing/profitability" className="text-xs font-semibold text-coral-text underline">
              Open Profitability &amp; OpEx →
            </Link>
          </div>

          <dl className="m-0 grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <dt className="text-muted">Gross profit</dt>
              <dd data-testid="calc-k-gross" className="m-0 mt-0.5 font-bold mono text-ink">
                {fmtSigned(gross)}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Direct variable costs</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">
                {isUnknown || varCosts == null ? UNKNOWN_COST_LABEL : formatMoneyMinor(varCosts, currency)}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Contribution</dt>
              <dd data-testid="calc-k-contribution" className="m-0 mt-0.5 font-bold mono text-ink">
                {fmtSigned(contrib)}
                {!isUnknown && contribBp != null ? ` (${(contribBp / 100).toFixed(2)}%)` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Operating profit</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">{fmtSigned(opProfit)}</dd>
            </div>
            <div>
              <dt className="text-muted">Break-even sales</dt>
              <dd className="m-0 mt-0.5 font-bold mono text-ink">
                {isUnknown || breakEven == null ? UNKNOWN_COST_LABEL : formatMoneyMinor(breakEven, currency)}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    );
  }

  if (code === 'L') {
    const quoteRef = String(rec.quote_ref ?? values.quote_ref ?? 'CONSOL');
    const assignedDiv = rec.assigned_division_code ? String(rec.assigned_division_code) : 'SRC';
    const sourceDivs = Array.isArray(rec.source_divisions) ? rec.source_divisions.map(String) : [];
    const depositsPaid = Number(rec.deposits_paid_minor ?? 0);
    const excessRefund = Number(rec.excess_deposit_refund_minor ?? 0);
    const overlapFlags = Array.isArray(rec.overlap_flags)
      ? (rec.overlap_flags as Array<Record<string, unknown>>)
      : [];
    const meta = (rec.consolidated_meta as ConsolidatedMetaSummary | undefined) ?? null;

    return (
      <div data-testid="calc-l-summary" className="rounded-[14px] border border-line bg-white p-4 text-xs flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-sm font-bold text-ink">Consolidated Quote · {quoteRef}</h3>
          <span className="rounded-full bg-ok-bg border border-ok-line px-2.5 py-0.5 text-[11px] font-bold text-ok">
            Calculator fee: Free (0)
          </span>
        </div>

        <dl className="m-0 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <dt className="text-muted">Assigned division</dt>
            <dd data-testid="calc-l-division" className="m-0 mt-0.5 font-bold mono text-ink">
              {assignedDiv}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Source divisions</dt>
            <dd className="m-0 mt-0.5 font-semibold mono text-ink">
              {sourceDivs.length > 0 ? sourceDivs.join(', ') : assignedDiv}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Deposits reconciled</dt>
            <dd data-testid="calc-l-deposits" className="m-0 mt-0.5 font-bold mono text-ink">
              {formatMoneyMinor(depositsPaid, currency)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Excess deposit refund</dt>
            <dd className="m-0 mt-0.5 font-bold mono text-ink">
              {formatMoneyMinor(excessRefund, currency)}
            </dd>
          </div>
        </dl>

        {meta && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line">
            <span className="text-muted">Lines:</span>
            <span className="rounded bg-pearl border border-line px-2 py-0.5 mono">
              Product: {meta.line_kind_counts.product}
            </span>
            <span className="rounded bg-pearl border border-line px-2 py-0.5 mono">
              Service: {meta.line_kind_counts.service}
            </span>
            <span className="rounded bg-pearl border border-line px-2 py-0.5 mono">
              Expense: {meta.line_kind_counts.expense}
            </span>
            <span className="rounded bg-pearl border border-line px-2 py-0.5 mono">
              Credit: {meta.line_kind_counts.credit}
            </span>
            {meta.split_fulfilment && (
              <span
                data-testid="calc-l-split-fulfilment"
                className="rounded-full bg-tint px-2.5 py-0.5 text-[11px] font-bold text-coral-text"
              >
                Split fulfilment ({meta.fulfilment_modes.join(' + ')})
              </span>
            )}
          </div>
        )}

        {overlapFlags.length > 0 && (
          <div
            role="status"
            data-testid="calc-l-overlaps"
            className="rounded-[10px] border border-warn-line bg-warn-bg p-3 text-xs"
          >
            <div className="font-bold text-warn">§8 Overlap flags detected (duplicates suppressed):</div>
            <ul className="m-0 mt-1 pl-4">
              {overlapFlags.map((ov, i) => (
                <li key={i} className="mono">
                  {String(ov.overlap_key ?? '')} · service={String(ov.service_code ?? '')} →{' '}
                  {String(ov.resolution ?? 'suppressed_duplicate')}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  return null;
}

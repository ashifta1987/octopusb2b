'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  formatMinorToMajorString,
  formatMoneyMinor,
  getDefaultInputs,
  parseMajorToMinor,
  type CalculatorFieldSpec,
  type CalculatorSpec,
  type SavedCalculationSummary,
} from '@/lib/pricing/calculators';
import type { PricingCalculationResult, PricingEngineLine } from '@/lib/pricing/types';
import { CalculatorGLResults } from './calculator-gl-results';

export interface CalculatorActionResponse {
  ok: boolean;
  gated?: boolean;
  gateMessage?: string;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  result?: PricingCalculationResult | null;
}

export interface CalculatorShellProps {
  spec: CalculatorSpec;
  audience: 'customer' | 'staff';
  /** True when customer launch switch is ON (or staff view, which is always unlocked). */
  switchOpen: boolean;
  /** Whether the current viewer can invoke server simulation (false for signed-out visitors). */
  canSimulate?: boolean;
  /** Whether the viewer can save calculations into pricing_calculations. */
  canSave?: boolean;
  /** Pre-filled contextual inputs (e.g. product_id, pool_id, qty, country). */
  initialInputs?: Record<string, unknown>;
  /** Initial saved calculations list (empty while gated). */
  initialSaved?: SavedCalculationSummary[];
  /** Compact spacing for embedded Estimate drawers. */
  compact?: boolean;
  /** Callback executing authoritative PostgreSQL calculation (never client arithmetic). */
  onCalculate: (args: {
    calcCode: CalculatorSpec['code'];
    inputs: Record<string, unknown>;
    mode: 'simulate' | 'save';
    simulateScheduled?: boolean;
    orgId?: string | null;
  }) => Promise<CalculatorActionResponse>;
  onListSaved?: (calcCode: CalculatorSpec['code']) => Promise<{ ok: boolean; items: SavedCalculationSummary[] }>;
  onReopen?: (calculationId: string) => Promise<{ ok: boolean; error?: string; calculation?: SavedCalculationSummary }>;
  onFreeze?: (args: {
    calculationId: string;
    targetType: string;
    targetId: string;
  }) => Promise<{
    ok: boolean;
    error?: string;
    data?: { freeze_id: string; already_frozen?: boolean; requires_reacceptance?: boolean; revision_no?: number };
  }>;
  onReaccept?: (args: {
    calculationId: string;
    targetType: string;
    targetId: string;
  }) => Promise<{ ok: boolean; error?: string; data?: { freeze_id: string; revision_no?: number } }>;
  loginHref?: string;
}

type LineChipTone = 'ok' | 'warn' | 'blue' | 'neutral' | 'bad' | 'navy';

function getLineStatusChip(line: PricingEngineLine): { label: string; tone: LineChipTone } {
  const ds = String(line.display_state ?? '').toUpperCase();
  const rs = String(line.rate_status ?? '').toUpperCase();

  if (rs === 'INTERNAL_COST' || ds === 'INTERNAL_COST') {
    return { label: 'INTERNAL_COST', tone: 'bad' };
  }
  if (ds === 'DISABLED' || rs === 'DISABLED') {
    return { label: 'DISABLED', tone: 'neutral' };
  }
  if (ds === 'QUOTE_REQUIRED' || rs === 'UNSET' || rs === 'QUOTE_REQUIRED' || line.amount_minor === null) {
    return { label: 'QUOTE REQUIRED', tone: 'warn' };
  }
  if (ds === 'INCLUDED' || rs === 'INCLUDED') {
    return { label: 'INCLUDED', tone: 'blue' };
  }
  if (rs === 'PASS_THROUGH') {
    return { label: 'PASS-THROUGH', tone: 'blue' };
  }
  if (ds === 'FREE' || ((rs === 'FIXED' || rs === 'USAGE') && line.amount_minor === 0)) {
    return { label: 'FREE', tone: 'ok' };
  }
  return { label: rs || ds || 'CHARGEABLE', tone: 'navy' };
}

const CHIP_CLASSES: Record<LineChipTone, string> = {
  ok: 'bg-ok-bg text-ok border-ok-line',
  warn: 'bg-warn-bg text-warn border-warn-line',
  blue: 'bg-tint text-coral-text border-coral/30',
  neutral: 'bg-fill text-black border-line-strong',
  bad: 'bg-bad-bg text-bad border-bad/40',
  navy: 'bg-ink text-white border-ink',
};

function savedSummaryToResult(row: SavedCalculationSummary, audience: 'customer' | 'staff'): PricingCalculationResult {
  const extra = row as SavedCalculationSummary & Record<string, unknown>;
  const inputs = row.inputs ?? {};
  return {
    ok: !row.requires_quote && (row.blocked_reasons?.length ?? 0) === 0,
    calc_code: row.calc_code,
    calculation_version: 1,
    calculation_id: row.id,
    audience,
    currency: row.currency,
    lines: row.lines ?? [],
    inclusions: row.inclusions ?? [],
    exclusions: row.exclusions ?? [],
    assumptions: row.assumptions ?? [],
    formula_summary: row.formula_summary,
    subtotal_minor: row.subtotal_minor,
    discount_minor: row.discount_minor ?? 0,
    surcharge_minor: row.surcharge_minor ?? 0,
    tax_minor: row.tax_minor ?? 0,
    total_due_now_minor: row.total_due_now_minor,
    total_due_later_minor: row.total_due_later_minor,
    total_minor: row.total_minor,
    requires_quote: row.requires_quote,
    blocked_reasons: row.blocked_reasons ?? [],
    valid_until: row.valid_until,
    ...(extra.merchant_profit_breakdown ? { merchant_profit_breakdown: extra.merchant_profit_breakdown } : {}),
    ...(extra.ad_budget_summary ? { ad_budget_summary: extra.ad_budget_summary } : {}),
    ...(extra.consolidated_meta ? { consolidated_meta: extra.consolidated_meta } : {}),
    ...(inputs.quote_ref ? { quote_ref: inputs.quote_ref } : {}),
    ...(inputs.primary_division_code ? { assigned_division_code: inputs.primary_division_code } : {}),
  };
}

function hydrateInputsFromSaved(
  spec: CalculatorSpec,
  savedInputs: Record<string, unknown>,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...defaults };
  const flatSource: Record<string, unknown> = { ...(savedInputs ?? {}) };
  if (savedInputs?.actual_usage && typeof savedInputs.actual_usage === 'object') {
    Object.assign(flatSource, savedInputs.actual_usage as Record<string, unknown>);
  }
  if (spec.code === 'G') {
    if (Array.isArray(savedInputs?.lines) && savedInputs.lines.length > 0) {
      const l0 = savedInputs.lines[0] as Record<string, unknown>;
      if (l0.qty != null) flatSource.qty = l0.qty;
      if (l0.variant_id != null) flatSource.variant_id = l0.variant_id;
      if (l0.unit_sell_minor != null) flatSource.unit_sell_minor = l0.unit_sell_minor;
      if (l0.unit_cost_minor != null) flatSource.unit_cost_minor = l0.unit_cost_minor;
    }
    if (savedInputs?.box_l_cm != null) flatSource.length = savedInputs.box_l_cm;
    if (savedInputs?.box_w_cm != null) flatSource.width = savedInputs.box_w_cm;
    if (savedInputs?.box_h_cm != null) flatSource.height = savedInputs.box_h_cm;
  }
  if (spec.code === 'L' && Array.isArray(savedInputs?.items)) {
    flatSource.items = (savedInputs.items as Array<Record<string, unknown>>).map((it) => {
      const sub = (it.inputs && typeof it.inputs === 'object' ? (it.inputs as Record<string, unknown>) : {}) ?? {};
      const rowAmt =
        sub.order_value_minor ??
        (Array.isArray(sub.lines) && sub.lines[0] ? (sub.lines[0] as Record<string, unknown>).unit_sell_minor : undefined) ??
        (Array.isArray(sub.quote_lines) && sub.quote_lines[0] ? (sub.quote_lines[0] as Record<string, unknown>).unit_sell_minor : undefined) ??
        (Array.isArray(sub.expenses) && sub.expenses[0] ? (sub.expenses[0] as Record<string, unknown>).rebill_minor : undefined);
      return {
        calc_type: it.calc_type ?? 'event',
        line_kind: it.line_kind ?? 'service',
        service_code: it.service_code ?? '',
        division_code: it.division_code ?? 'SRC',
        ref_id: it.ref_id ?? '',
        fulfilment_mode: it.fulfilment_mode ?? '',
        qty: sub.qty ?? 1,
        country: sub.country ?? '',
        ...(rowAmt != null ? { amount_minor: rowAmt } : {}),
        deposit_paid_minor: it.deposit_paid_minor ?? 0,
      };
    });
  }
  for (const f of spec.fields) {
    if (f.name in flatSource && flatSource[f.name] !== undefined && flatSource[f.name] !== null) {
      next[f.name] = flatSource[f.name];
    }
    if (f.unitField) {
      if (f.type === 'money_minor') {
        next[f.unitField] = 'minor';
      } else if (f.unitField in flatSource && flatSource[f.unitField] !== undefined && flatSource[f.unitField] !== null) {
        next[f.unitField] = flatSource[f.unitField];
      }
    }
  }
  return next;
}

/**
 * Shared accessible Pricing v2 calculator framework (Calculators A–L).
 * - Server-authoritative RPC preview with 350 ms debounce + explicit submit.
 * - Department switch gate: customer sees exact 'Preview / Available at launch' while OFF.
 * - Status chips: FREE / QUOTE REQUIRED / INCLUDED / PASS-THROUGH / DISABLED.
 * - Save & Reopen (pricing_calculations), printable quote view, working next actions.
 */
export function CalculatorShell({
  spec,
  audience,
  switchOpen,
  canSimulate = true,
  canSave = true,
  initialInputs,
  initialSaved = [],
  compact = false,
  onCalculate,
  onListSaved,
  onReopen,
  onFreeze,
  onReaccept,
  loginHref = '/login',
}: CalculatorShellProps) {
  const headingId = useId();
  const baseDefaults = useMemo(() => getDefaultInputs(spec, initialInputs), [spec, initialInputs]);

  const [values, setValues] = useState<Record<string, unknown>>(() => baseDefaults);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<PricingCalculationResult | null>(null);
  const [gatedMsg, setGatedMsg] = useState<string | null>(
    audience === 'customer' && !switchOpen ? 'Preview / Available at launch' : null,
  );
  const [savedList, setSavedList] = useState<SavedCalculationSummary[]>(initialSaved);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);

  // Staff-only options
  const [simulateScheduled, setSimulateScheduled] = useState(false);
  const [staffOrgId, setStaffOrgId] = useState('');
  const [freezeTargetType, setFreezeTargetType] = useState('quote');
  const [freezeTargetId, setFreezeTargetId] = useState('');
  const [freezeMsg, setFreezeMsg] = useState<string | null>(null);
  const [canReacceptFreeze, setCanReacceptFreeze] = useState(false);

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(false);

  const isStaff = audience === 'staff';
  const isCustomerGated = !isStaff && (!switchOpen || Boolean(gatedMsg));

  const visibleFields = useMemo(
    () =>
      spec.fields.filter((f) => {
        if (f.staffOnly && !isStaff) return false;
        if (f.visibleWhen && !f.visibleWhen(values)) return false;
        return true;
      }),
    [spec.fields, isStaff, values],
  );

  const executeCalculation = useCallback(
    async (nextValues: Record<string, unknown>, mode: 'simulate' | 'save') => {
      if (!isStaff && (!switchOpen || !canSimulate)) return;
      const check = spec.validateInputs(nextValues, { isStaff });
      if (!check.ok) {
        setFieldErrors(check.fieldErrors);
        setFormError(check.formError ?? 'Please fix highlighted inputs.');
        return;
      }

      setFieldErrors({});
      setFormError(null);
      setSavedNotice(null);
      const seq = ++reqSeqRef.current;
      setPending(true);

      try {
        const res = await onCalculate({
          calcCode: spec.code,
          inputs: nextValues,
          mode,
          ...(isStaff ? { simulateScheduled, orgId: staffOrgId.trim() || null } : {}),
        });
        if (seq !== reqSeqRef.current) return;

        if (res.gated) {
          setGatedMsg(res.gateMessage || 'Preview / Available at launch');
          setResult(null);
          return;
        }
        if (!res.ok) {
          setFieldErrors(res.fieldErrors ?? {});
          setFormError(res.error ?? 'Could not calculate estimate.');
          return;
        }

        setGatedMsg(null);
        setResult(res.result ?? null);

        if (mode === 'save' && res.result?.calculation_id) {
          setSavedNotice(`Saved calculation ${res.result.calculation_id}`);
          if (onListSaved) {
            const listRes = await onListSaved(spec.code);
            if (listRes.ok) setSavedList(listRes.items);
          }
        }
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setFormError(err instanceof Error ? err.message : 'Calculation failed.');
      } finally {
        if (seq === reqSeqRef.current) setPending(false);
      }
    },
    [canSimulate, isStaff, onCalculate, onListSaved, simulateScheduled, spec, staffOrgId, switchOpen],
  );

  // Initial calculation preview when unlocked & permitted
  useEffect(() => {
    if (isCustomerGated || !canSimulate) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      void executeCalculation(values, 'simulate');
    }
  }, [canSimulate, executeCalculation, isCustomerGated, values]);

  // Debounced auto-preview on input changes
  useEffect(() => {
    if (!mountedRef.current || isCustomerGated || !canSimulate) return;
    const t = setTimeout(() => {
      void executeCalculation(values, 'simulate');
    }, 350);
    return () => clearTimeout(t);
  }, [values, simulateScheduled, staffOrgId, isCustomerGated, canSimulate, executeCalculation]);

  const updateField = (name: string, nextVal: unknown) => {
    setValues((prev) => ({ ...prev, [name]: nextVal }));
  };

  const handleMoneyUnitToggle = (field: CalculatorFieldSpec, nextUnit: string) => {
    if (!field.unitField) return;
    const prevUnit = values[field.unitField] === 'major' ? 'major' : 'minor';
    if (prevUnit === nextUnit) return;
    const cur = String(values.currency ?? 'USD').toUpperCase();
    const rawVal = String(values[field.name] ?? '').trim();
    let convertedVal = rawVal;
    if (rawVal !== '') {
      if (nextUnit === 'major' && /^\d+$/.test(rawVal)) {
        convertedVal = formatMinorToMajorString(Number(rawVal), cur);
      } else if (nextUnit === 'minor') {
        const minor = parseMajorToMinor(rawVal, cur);
        if (minor !== null) convertedVal = String(minor);
      }
    }
    setValues((prev) => ({
      ...prev,
      [field.unitField!]: nextUnit,
      [field.name]: convertedVal,
    }));
  };

  const handleReset = () => {
    setValues(baseDefaults);
    setFieldErrors({});
    setFormError(null);
    setSavedNotice(null);
    setFreezeMsg(null);
    if (!isCustomerGated && canSimulate) {
      void executeCalculation(baseDefaults, 'simulate');
    }
  };

  const handleReopen = async (calcId: string) => {
    if (!onReopen) return;
    setFormError(null);
    setPending(true);
    try {
      const res = await onReopen(calcId);
      if (!res.ok || !res.calculation) {
        setFormError(res.error ?? 'Could not reopen calculation.');
        return;
      }
      const nextVals = hydrateInputsFromSaved(spec, res.calculation.inputs, baseDefaults);
      setValues(nextVals);
      setResult(savedSummaryToResult(res.calculation, audience));
      setSavedNotice(`Reopened calculation ${res.calculation.id}`);
    } finally {
      setPending(false);
    }
  };

  const handleDownloadQuote = () => {
    if (!result) return;
    // Customer download strictly excludes any staff-only properties
    const safePayload =
      isStaff
        ? result
        : {
            calc_code: result.calc_code,
            calculation_id: result.calculation_id ?? null,
            currency: result.currency,
            lines: result.lines,
            inclusions: result.inclusions,
            exclusions: result.exclusions,
            assumptions: result.assumptions,
            subtotal_minor: result.subtotal_minor,
            discount_minor: result.discount_minor,
            surcharge_minor: result.surcharge_minor,
            tax_minor: result.tax_minor,
            total_due_now_minor: result.total_due_now_minor,
            total_due_later_minor: result.total_due_later_minor,
            total_minor: result.total_minor,
            requires_quote: result.requires_quote,
            valid_until: result.valid_until ?? null,
            ...(result.billed_weight_g != null ? { billed_weight_g: result.billed_weight_g } : {}),
            ...(result.merchant_profit_breakdown ? { merchant_profit_breakdown: result.merchant_profit_breakdown } : {}),
            ...(result.ad_budget_summary ? { ad_budget_summary: result.ad_budget_summary } : {}),
            ...(result.refundable_balance_minor != null ? { refundable_balance_minor: result.refundable_balance_minor } : {}),
            ...(result.fx_converted_minor != null ? { fx_converted_minor: result.fx_converted_minor } : {}),
            ...(result.consolidated_meta ? { consolidated_meta: result.consolidated_meta } : {}),
            ...(result.quote_ref ? { quote_ref: result.quote_ref } : {}),
            ...(result.assigned_division_code ? { assigned_division_code: result.assigned_division_code } : {}),
            ...(Array.isArray(result.overlap_flags) ? { overlap_flags: result.overlap_flags } : {}),
            ...(result.deposits_paid_minor != null ? { deposits_paid_minor: result.deposits_paid_minor } : {}),
            ...(result.calculator_fee_minor != null ? { calculator_fee_minor: result.calculator_fee_minor } : {}),
          };
    const blob = new Blob([JSON.stringify(safePayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `octopus-quote-${spec.code.toLowerCase()}-${result.calculation_id ?? 'preview'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Gated customer launch view: zero numbers, zero breakdown, exact text
  if (isCustomerGated) {
    const quoteAction =
      spec.nextActions.find((a) => a.audience !== 'staff' && a.whenRequiresQuote) ??
      spec.nextActions.find((a) => a.audience !== 'staff');
    return (
      <section
        aria-labelledby={headingId}
        data-testid={`calculator-gated-${spec.code}`}
        className="rounded-[16px] border border-line bg-white p-5 sm:p-6 text-ink"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="mono text-xs font-bold uppercase tracking-wider text-coral-text">
              Calculator {spec.code}
            </span>
            <h3 id={headingId} className="m-0 mt-1 text-lg font-bold text-ink">
              {spec.title}
            </h3>
          </div>
          <span
            data-testid={`calculator-gate-badge-${spec.code}`}
            className="inline-flex items-center rounded-full border border-line-strong bg-pearl px-3 py-1 text-xs font-bold text-ink"
          >
            Preview / Available at launch
          </span>
        </div>
        <p className="mt-3 text-sm text-muted leading-relaxed">
          Preview / Available at launch. Pricing for this department is not published yet — submit your details to
          receive a tailored quote from our team.
        </p>
        {quoteAction && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href={quoteAction.buildHref(values, null)}
              data-testid={`calculator-gated-cta-${spec.code}`}
              className="btn btn-primary btn-sm"
            >
              Request a quote
            </Link>
          </div>
        )}
      </section>
    );
  }

  // Signed-out visitor when launch switch is ON
  if (!isStaff && !canSimulate) {
    const quoteAction = spec.nextActions.find((a) => a.audience !== 'staff');
    return (
      <section
        aria-labelledby={headingId}
        data-testid={`calculator-signin-${spec.code}`}
        className="rounded-[16px] border border-line bg-white p-5 sm:p-6 text-ink"
      >
        <span className="mono text-xs font-bold uppercase tracking-wider text-coral-text">Calculator {spec.code}</span>
        <h3 id={headingId} className="m-0 mt-1 text-lg font-bold text-ink">
          {spec.title}
        </h3>
        <p className="mt-2 text-sm text-muted">
          Sign in with your company account to run live estimates and save quotes.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href={loginHref} className="btn btn-primary btn-sm">
            Sign in to estimate
          </Link>
          {quoteAction && (
            <Link href={quoteAction.buildHref(values, null)} className="btn btn-ghost btn-sm">
              Request a quote
            </Link>
          )}
        </div>
      </section>
    );
  }

  const currency = String(result?.currency ?? values.currency ?? 'USD').toUpperCase();
  const lines = result?.lines ?? [];
  const hasUnsetOrQuoteLine = lines.some(
    (l) =>
      String(l.rate_status ?? '').toUpperCase() === 'UNSET' ||
      String(l.rate_status ?? '').toUpperCase() === 'QUOTE_REQUIRED' ||
      String(l.display_state ?? '').toUpperCase() === 'QUOTE_REQUIRED' ||
      l.amount_minor === null,
  );
  const effectiveRequiresQuote = Boolean(result?.requires_quote) || (hasUnsetOrQuoteLine && (result?.total_minor ?? 0) === 0);
  const planRows = Array.isArray((result as Record<string, unknown> | null)?.plans)
    ? ((result as Record<string, unknown>).plans as Array<Record<string, unknown>>)
    : null;
  const staffDetails =
    isStaff && result?.staff_only_details && Object.keys(result.staff_only_details).length > 0
      ? result.staff_only_details
      : null;

  const filteredActions = spec.nextActions.filter((a) => {
    if (a.audience === 'staff' && !isStaff) return false;
    if (a.audience === 'customer' && isStaff) return false;
    if (a.whenRequiresQuote && !(effectiveRequiresQuote || hasUnsetOrQuoteLine)) return false;
    return true;
  });

  return (
    <section
      aria-labelledby={headingId}
      data-testid={`calculator-shell-${spec.code}`}
      className={cn(
        'rounded-[16px] border border-line bg-white text-ink',
        compact ? 'p-4 sm:p-5' : 'p-5 sm:p-6',
      )}
    >
      <style>{`
        @media print {
          body header, body nav, body aside, .pricing-no-print { display: none !important; }
          body main { padding: 0 !important; }
          .calculator-print-sheet { border: none !important; box-shadow: none !important; padding: 0 !important; }
        }
      `}</style>

      {/* Header */}
      <div className="pricing-no-print flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-line">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono rounded bg-ink px-2 py-0.5 text-xs font-bold text-white">
              {spec.code}
            </span>
            <span className="mono rounded bg-pearl border border-line px-2 py-0.5 text-xs font-semibold text-ink">
              {spec.department}
            </span>
            {isStaff && (
              <span className="rounded-full bg-tint px-2.5 py-0.5 text-xs font-bold text-coral-text">
                Staff simulation view
              </span>
            )}
            {spec.buildStatus === 'pending' && (
              <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-bold text-warn">
                G–L pending
              </span>
            )}
          </div>
          <h2 id={headingId} className="m-0 mt-2 text-xl font-extrabold text-ink">
            {spec.title}
          </h2>
          <p className="m-0 mt-1 text-sm text-muted">{spec.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPrintOpen((v) => !v)}
            disabled={!result}
            data-testid={`calc-print-toggle-${spec.code}`}
            className="btn btn-ghost btn-sm"
          >
            {printOpen ? 'Hide print view' : 'Printable quote'}
          </button>
          <button
            type="button"
            onClick={handleDownloadQuote}
            disabled={!result}
            data-testid={`calc-download-${spec.code}`}
            className="btn btn-ghost btn-sm"
          >
            Download JSON
          </button>
        </div>
      </div>

      {/* Main grid: Inputs + Results */}
      <div className="pricing-no-print mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-start">
        {/* Editable Inputs Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeCalculation(values, 'simulate');
          }}
          noValidate
          className="rounded-[14px] border border-line bg-pearl/50 p-4 sm:p-5 flex flex-col gap-4"
          data-testid={`calc-form-${spec.code}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-base font-bold text-ink">Inputs &amp; units</h3>
            <button
              type="button"
              onClick={handleReset}
              data-testid={`calc-reset-${spec.code}`}
              className="btn btn-ghost btn-sm"
            >
              Reset
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {visibleFields.map((field) => {
              const inputId = `${headingId}-${field.name}`;
              const errMsg = fieldErrors[field.name];

              if (field.type === 'repeater') {
                const rows = Array.isArray(values[field.name])
                  ? (values[field.name] as Array<Record<string, unknown>>)
                  : [];
                const cols = (field.columns ?? []).filter((c) => !c.staffOnly || isStaff);

                return (
                  <div key={field.name} className="sm:col-span-2 rounded-[12px] border border-line bg-white p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <span className="text-sm font-semibold text-ink">{field.label}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const newRow: Record<string, unknown> = {};
                          for (const c of cols) {
                            newRow[c.name] = c.defaultValue ?? '';
                          }
                          updateField(field.name, [...rows, newRow]);
                        }}
                        data-testid={`calc-add-row-${field.name}`}
                        className="btn btn-ghost btn-sm"
                      >
                        + Add {field.itemLabel ?? 'row'}
                      </button>
                    </div>
                    {rows.length === 0 ? (
                      <p className="m-0 text-xs text-muted">No {field.label.toLowerCase()} added yet.</p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {rows.map((rowObj, rowIdx) => (
                          <div
                            key={rowIdx}
                            className="rounded-[10px] border border-line bg-pearl p-3 grid gap-2 sm:grid-cols-2 items-end"
                          >
                            {cols.map((col) => {
                              const colId = `${inputId}-${rowIdx}-${col.name}`;
                              const colErr = fieldErrors[`${field.name}.${rowIdx}.${col.name}`];
                              const colVal = rowObj[col.name] ?? '';
                              return (
                                <div key={col.name}>
                                  <label htmlFor={colId} className="block text-xs font-semibold text-ink mb-1">
                                    {col.label}
                                    {col.unit ? <span className="ml-1 text-muted font-normal">({col.unit})</span> : null}
                                  </label>
                                  {col.type === 'boolean' ? (
                                    <div className="flex items-center gap-2 min-h-[38px]">
                                      <input
                                        id={colId}
                                        type="checkbox"
                                        checked={Boolean(colVal)}
                                        className="h-4 w-4 rounded border-line-strong"
                                        onChange={(e) => {
                                          const nextRows = rows.map((r, i) =>
                                            i === rowIdx ? { ...r, [col.name]: e.target.checked } : r,
                                          );
                                          updateField(field.name, nextRows);
                                        }}
                                      />
                                      <span className="text-xs text-muted">{Boolean(colVal) ? 'Yes' : 'No'}</span>
                                    </div>
                                  ) : col.type === 'select' ? (
                                    <select
                                      id={colId}
                                      className="input"
                                      value={String(colVal)}
                                      onChange={(e) => {
                                        const nextRows = rows.map((r, i) =>
                                          i === rowIdx ? { ...r, [col.name]: e.target.value } : r,
                                        );
                                        updateField(field.name, nextRows);
                                      }}
                                    >
                                      {(col.options ?? [])
                                        .filter((opt) => !opt.staffOnly || isStaff)
                                        .map((opt) => (
                                          <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                          </option>
                                        ))}
                                    </select>
                                  ) : (
                                    <input
                                      id={colId}
                                      type={col.type === 'integer' || col.type === 'number' ? 'number' : 'text'}
                                      min={col.min}
                                      max={col.max}
                                      step={col.step ?? (col.type === 'number' ? 'any' : undefined)}
                                      placeholder={col.placeholder}
                                      value={String(colVal)}
                                      aria-invalid={colErr ? 'true' : undefined}
                                      className="input"
                                      onChange={(e) => {
                                        const nextRows = rows.map((r, i) =>
                                          i === rowIdx ? { ...r, [col.name]: e.target.value } : r,
                                        );
                                        updateField(field.name, nextRows);
                                      }}
                                    />
                                  )}
                                  {colErr && (
                                    <p role="alert" className="mt-1 text-xs text-bad">
                                      {colErr}
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                            <div>
                              <button
                                type="button"
                                onClick={() =>
                                  updateField(
                                    field.name,
                                    rows.filter((_, i) => i !== rowIdx),
                                  )
                                }
                                className="btn btn-ghost btn-sm text-bad"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }

              if (field.type === 'boolean') {
                return (
                  <div key={field.name} className="sm:col-span-2 flex items-start gap-2.5 pt-1">
                    <input
                      id={inputId}
                      type="checkbox"
                      checked={Boolean(values[field.name])}
                      onChange={(e) => updateField(field.name, e.target.checked)}
                      data-testid={`calc-input-${field.name}`}
                      className="mt-1 h-4 w-4 rounded border-line-strong"
                    />
                    <label htmlFor={inputId} className="text-sm font-semibold text-ink cursor-pointer">
                      {field.label}
                      {field.helpText && <span className="block text-xs font-normal text-muted">{field.helpText}</span>}
                    </label>
                  </div>
                );
              }

              return (
                <div key={field.name} className={field.unitOptions ? 'sm:col-span-2' : undefined}>
                  <div className="flex items-baseline justify-between gap-2 mb-1.5">
                    <label htmlFor={inputId} className="text-sm font-semibold text-ink">
                      {field.label}
                    </label>
                    {field.unit && !field.unitOptions && (
                      <span className="mono text-[11px] font-semibold text-muted">{field.unit}</span>
                    )}
                  </div>

                  {field.type === 'select' ? (
                    <select
                      id={inputId}
                      value={String(values[field.name] ?? '')}
                      onChange={(e) => updateField(field.name, e.target.value)}
                      data-testid={`calc-input-${field.name}`}
                      aria-invalid={errMsg ? 'true' : undefined}
                      className="input"
                    >
                      {(field.options ?? [])
                        .filter((opt) => !opt.staffOnly || isStaff)
                        .map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                    </select>
                  ) : field.unitOptions && field.unitField ? (
                    <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                      <input
                        id={inputId}
                        type={field.type === 'number' ? 'number' : 'text'}
                        inputMode="decimal"
                        min={field.type === 'number' ? field.min : undefined}
                        max={field.type === 'number' ? field.max : undefined}
                        step={field.type === 'number' ? (field.step ?? 'any') : undefined}
                        value={String(values[field.name] ?? '')}
                        placeholder={field.placeholder ?? (field.type === 'money_minor' ? 'Empty = UNSET' : undefined)}
                        onChange={(e) => updateField(field.name, e.target.value)}
                        data-testid={`calc-input-${field.name}`}
                        aria-invalid={errMsg ? 'true' : undefined}
                        className="input mono"
                      />
                      <div>
                        <label htmlFor={`${inputId}-unit`} className="sr-only">
                          {field.label} unit
                        </label>
                        <select
                          id={`${inputId}-unit`}
                          value={String(values[field.unitField] ?? field.defaultUnit ?? (field.type === 'money_minor' ? 'minor' : ''))}
                          onChange={(e) =>
                            field.type === 'money_minor'
                              ? handleMoneyUnitToggle(field, e.target.value)
                              : updateField(field.unitField!, e.target.value)
                          }
                          data-testid={`calc-unit-${field.name}`}
                          className="input text-xs"
                        >
                          {field.unitOptions.map((u) => (
                            <option key={u.value} value={u.value}>
                              {u.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <input
                      id={inputId}
                      type={
                        field.type === 'date'
                          ? 'date'
                          : field.type === 'integer' || field.type === 'number'
                            ? 'number'
                            : 'text'
                      }
                      min={field.min}
                      max={field.max}
                      step={field.step ?? (field.type === 'number' ? 'any' : undefined)}
                      value={String(values[field.name] ?? '')}
                      placeholder={field.placeholder}
                      onChange={(e) => updateField(field.name, e.target.value)}
                      data-testid={`calc-input-${field.name}`}
                      aria-invalid={errMsg ? 'true' : undefined}
                      className={cn('input', (field.type === 'integer' || field.type === 'number' || field.type === 'uuid') && 'mono')}
                    />
                  )}

                  {field.helpText && <p className="mt-1 text-xs text-muted">{field.helpText}</p>}
                  {errMsg && (
                    <p role="alert" className="mt-1 text-xs font-semibold text-bad">
                      {errMsg}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {isStaff && (
            <div className="rounded-[12px] border border-line bg-white p-3.5 grid gap-3 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={simulateScheduled}
                  onChange={(e) => setSimulateScheduled(e.target.checked)}
                  data-testid={`calc-staff-sim-scheduled-${spec.code}`}
                />
                Simulate scheduled versions
              </label>
              <div>
                <label htmlFor={`${headingId}-staff-org`} className="block text-xs font-semibold text-ink mb-1">
                  Customer Org ID (optional)
                </label>
                <input
                  id={`${headingId}-staff-org`}
                  type="text"
                  value={staffOrgId}
                  onChange={(e) => setStaffOrgId(e.target.value)}
                  placeholder="Optional org UUID"
                  className="input mono text-xs"
                />
              </div>
            </div>
          )}

          {formError && (
            <div role="alert" data-testid={`calc-error-${spec.code}`} className="rounded-[10px] border border-bad/40 bg-bad-bg px-3.5 py-2.5 text-xs font-semibold text-bad">
              {formError}
            </div>
          )}

          <div className="flex flex-wrap gap-2.5 pt-1">
            <button
              type="submit"
              disabled={pending}
              data-testid={`calc-submit-${spec.code}`}
              className="btn btn-primary btn-sm"
            >
              {pending ? 'Calculating…' : 'Calculate estimate'}
            </button>
            {canSave && (
              <button
                type="button"
                disabled={pending}
                onClick={() => void executeCalculation(values, 'save')}
                data-testid={`calc-save-${spec.code}`}
                className="btn btn-dark btn-sm"
              >
                Save calculation
              </button>
            )}
          </div>

          {savedNotice && (
            <div role="status" data-testid={`calc-saved-notice-${spec.code}`} className="rounded-[10px] border border-ok-line bg-ok-bg px-3 py-2 text-xs font-semibold text-ok">
              {savedNotice}
            </div>
          )}
        </form>

        {/* Server Results & Breakdown */}
        <div
          aria-live="polite"
          aria-busy={pending}
          data-testid={`calc-results-${spec.code}`}
          className="flex flex-col gap-4 min-w-0"
        >
          {!result ? (
            <div className="rounded-[14px] border border-line bg-pearl p-6 text-sm text-muted">
              {pending ? 'Running server pricing engine…' : 'Adjust inputs or press Calculate estimate.'}
            </div>
          ) : (() => {
            const hasPartialQuoteLines = !effectiveRequiresQuote && hasUnsetOrQuoteLine;
            const totalDisplay = effectiveRequiresQuote
              ? 'Request a quote'
              : result.total_minor === 0
                ? 'Free'
                : formatMoneyMinor(result.total_minor, currency);

            return (
            <>
              {(effectiveRequiresQuote || hasPartialQuoteLines) && (
                <div
                  role="status"
                  data-testid={`calc-quote-required-${spec.code}`}
                  className="rounded-[14px] border border-warn-line bg-warn-bg p-4 text-sm text-ink"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-warn">
                      {effectiveRequiresQuote ? 'QUOTE REQUIRED — Request a quote' : 'PARTIAL QUOTE REQUIRED'}
                    </span>
                    <span className="mono text-xs font-semibold text-warn">UNSET / QUOTE_REQUIRED</span>
                  </div>
                  <p className="m-0 mt-1 text-xs text-black">
                    One or more commercial rate parameters are not set. Unset values are never treated as free — request
                    a custom quote below.
                  </p>
                </div>
              )}

              {/* Summary KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="rounded-[12px] border border-line bg-ink text-white p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-on-ink">Total</div>
                  <div className="mt-1 text-lg font-extrabold mono tabular-nums" data-testid={`calc-total-${spec.code}`}>
                    {totalDisplay}
                  </div>
                </div>
                <div className="rounded-[12px] border border-line bg-white p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-muted">Due now</div>
                  <div className="mt-1 text-base font-bold mono tabular-nums text-ink">
                    {effectiveRequiresQuote
                      ? '—'
                      : result.total_due_now_minor == null
                        ? '—'
                        : formatMoneyMinor(result.total_due_now_minor, currency)}
                  </div>
                </div>
                <div className="rounded-[12px] border border-line bg-white p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-muted">Due later</div>
                  <div className="mt-1 text-base font-bold mono tabular-nums text-ink">
                    {effectiveRequiresQuote
                      ? '—'
                      : result.total_due_later_minor == null
                        ? '—'
                        : formatMoneyMinor(result.total_due_later_minor, currency)}
                  </div>
                </div>
              </div>

              <CalculatorGLResults
                code={spec.code}
                isStaff={isStaff}
                currency={currency}
                result={result}
                values={values}
              />

              {/* Calculator A Plan Comparison Table (if present) */}
              {spec.code === 'A' && planRows && (
                <div className="rounded-[14px] border border-line bg-white p-4" data-testid="calc-a-plans">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h3 className="m-0 text-base font-bold text-ink">Eligible plan comparison</h3>
                    <span className="rounded-full bg-tint px-2.5 py-0.5 text-xs font-bold text-coral-text">
                      Auto-upgrade disabled ({String((result as Record<string, unknown>).auto_upgraded ?? false)})
                    </span>
                  </div>
                  {(result as Record<string, unknown>).recommended_plan_code ? (
                    <p className="m-0 mb-3 text-sm text-ink">
                      Lowest eligible total:{' '}
                      <strong className="mono">{String((result as Record<string, unknown>).recommended_plan_code)}</strong>{' '}
                      (explicit consent required before changing plans).
                    </p>
                  ) : (
                    <p className="m-0 mb-3 text-xs text-muted">No active published plans matched this scope/currency yet.</p>
                  )}
                  {planRows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr>
                            <th scope="col" className="th">Plan</th>
                            <th scope="col" className="th">Eligibility</th>
                            <th scope="col" className="th">Base</th>
                            <th scope="col" className="th">Overage</th>
                            <th scope="col" className="th">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {planRows.map((pl) => {
                            const code = String(pl.plan_code ?? '');
                            const isRec = code === String((result as Record<string, unknown>).recommended_plan_code ?? '');
                            const reasons = Array.isArray(pl.ineligible_reasons) ? pl.ineligible_reasons.map(String) : [];
                            return (
                              <tr key={code} className={isRec ? 'bg-ok-soft' : undefined}>
                                <td className="td font-semibold">
                                  {String(pl.plan_name ?? code)}
                                  {isRec && <span className="ml-1.5 rounded bg-ok-bg px-1.5 py-0.5 text-[10px] font-bold text-ok">Recommended</span>}
                                </td>
                                <td className="td">
                                  {pl.eligible ? (
                                    <span className="text-ok font-semibold">Eligible</span>
                                  ) : (
                                    <span className="text-warn font-semibold">{reasons.join(', ') || 'Ineligible'}</span>
                                  )}
                                </td>
                                <td className="td mono">{formatMoneyMinor(pl.base_minor as number | null, currency)}</td>
                                <td className="td mono">{formatMoneyMinor(pl.overage_minor as number | null, currency)}</td>
                                <td className="td mono font-bold">{formatMoneyMinor(pl.total_minor as number | null, currency)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Line-by-line Breakdown (desktop table + collapsed mobile cards) */}
              <div className="rounded-[14px] border border-line bg-white overflow-hidden" data-testid={`calc-breakdown-${spec.code}`}>
                <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-pearl">
                  <h3 className="m-0 text-sm font-bold text-ink">Line-by-line breakdown</h3>
                  {result.calculation_id && (
                    <span className="mono text-[11px] text-muted">ID: {result.calculation_id}</span>
                  )}
                </div>

                {lines.length === 0 ? (
                  <p className="p-4 m-0 text-xs text-muted">
                    {result.blocked_reasons?.length
                      ? `Status: ${result.blocked_reasons.join(', ')}`
                      : 'No lines returned for these inputs.'}
                  </p>
                ) : (
                  <>
                    {/* Desktop table */}
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr>
                            <th scope="col" className="th">Line item</th>
                            <th scope="col" className="th">Status</th>
                            <th scope="col" className="th">Qty / Unit</th>
                            <th scope="col" className="th text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {lines.map((line, idx) => {
                            const chip = getLineStatusChip(line);
                            return (
                              <tr key={`${line.code}-${idx}`}>
                                <td className="td">
                                  <div className="font-semibold text-ink">{line.label ?? line.code}</div>
                                  {line.formula && <div className="mono text-[11px] text-muted">{line.formula}</div>}
                                </td>
                                <td className="td">
                                  <span className={cn('inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap', CHIP_CLASSES[chip.tone])}>
                                    {chip.label}
                                  </span>
                                </td>
                                <td className="td mono">
                                  {line.qty ?? '—'} {line.unit ?? ''}
                                </td>
                                <td className="td mono font-bold text-right">
                                  {chip.label === 'FREE'
                                    ? 'Free'
                                    : chip.label === 'QUOTE REQUIRED'
                                      ? 'Request a quote'
                                      : formatMoneyMinor(line.amount_minor, currency)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile collapsed cards */}
                    <ul className="sm:hidden divide-y divide-line list-none m-0 p-0">
                      {lines.map((line, idx) => {
                        const chip = getLineStatusChip(line);
                        return (
                          <li key={`${line.code}-${idx}`} className="p-3.5 flex flex-col gap-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-sm text-ink">{line.label ?? line.code}</span>
                              <span className={cn('inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold shrink-0', CHIP_CLASSES[chip.tone])}>
                                {chip.label}
                              </span>
                            </div>
                            <div className="flex justify-between text-xs text-muted">
                              <span className="mono">{line.qty ?? '—'} {line.unit ?? ''}</span>
                              <span className="mono font-bold text-ink">
                                {chip.label === 'FREE'
                                  ? 'Free'
                                  : chip.label === 'QUOTE REQUIRED'
                                    ? 'Request a quote'
                                    : formatMoneyMinor(line.amount_minor, currency)}
                              </span>
                            </div>
                            {line.formula && <div className="mono text-[11px] text-muted">{line.formula}</div>}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>

              {/* Assumptions, Inclusions & Exclusions */}
              <div className="rounded-[14px] border border-line bg-pearl p-4 text-xs flex flex-col gap-2" data-testid={`calc-assumptions-${spec.code}`}>
                <div className="font-bold text-ink">Assumptions &amp; inclusions</div>
                {result.assumptions?.length ? (
                  <ul className="m-0 pl-4 space-y-1 text-muted">
                    {result.assumptions.map((a, idx) => (
                      <li key={idx}>{a}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-muted">Evaluated server-side from governed rules; unset items always require a quote.</p>
                )}
                {result.inclusions?.length > 0 && (
                  <div className="pt-1 border-t border-line">
                    <span className="font-semibold text-ok">Included: </span>
                    {result.inclusions.map((inc) => inc.reason ?? inc.code).join(' · ')}
                  </div>
                )}
                {result.exclusions?.length > 0 && (
                  <div>
                    <span className="font-semibold text-ink">Excluded: </span>
                    {result.exclusions.map((exc) => exc.reason ?? exc.code).join(' · ')}
                  </div>
                )}
              </div>

              {/* Staff-only internal cost/margin panel */}
              {staffDetails && (
                <div className="rounded-[14px] border border-coral/40 bg-tint-2 p-4 text-xs" data-testid={`calc-staff-details-${spec.code}`}>
                  <div className="font-bold text-ink mb-2">Staff-only pricing internals</div>
                  <dl className="m-0 grid grid-cols-2 gap-2">
                    {Object.entries(staffDetails).map(([k, v]) => (
                      <div key={k}>
                        <dt className="text-muted mono">{k}</dt>
                        <dd className="m-0 font-bold mono text-ink">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              {/* Freeze & Accept Quote Control (staff A–L + customer Consolidated Quote L) */}
              {(isStaff || spec.code === 'L') && result.calculation_id && onFreeze && (
                <div
                  data-testid={`calc-freeze-panel-${spec.code}`}
                  className="rounded-[14px] border border-line bg-white p-4 text-xs flex flex-col gap-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-ink">Freeze &amp; accept quote from calculation</div>
                    <button
                      type="button"
                      onClick={() => setFreezeTargetId(result.calculation_id ?? '')}
                      className="text-xs font-semibold text-coral-text underline bg-transparent border-0 p-0 cursor-pointer"
                    >
                      Use calc UUID
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[140px_1fr_auto] items-end">
                    <div>
                      <label htmlFor={`${headingId}-freeze-type`} className="block font-semibold mb-1">Target type</label>
                      <select
                        id={`${headingId}-freeze-type`}
                        value={freezeTargetType}
                        onChange={(e) => setFreezeTargetType(e.target.value)}
                        className="input mono text-xs"
                      >
                        <option value="quote">quote</option>
                        <option value="order">order</option>
                        <option value="store_order">store_order</option>
                        <option value="brand_quote">brand_quote</option>
                        <option value="tk_quote">tk_quote</option>
                        <option value="pool">pool</option>
                        <option value="proforma">proforma</option>
                        <option value="invoice">invoice</option>
                        <option value="service_request">service_request</option>
                        <option value="rfq">rfq</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${headingId}-freeze-id`} className="block font-semibold mb-1">Target UUID</label>
                      <input
                        id={`${headingId}-freeze-id`}
                        value={freezeTargetId}
                        onChange={(e) => setFreezeTargetId(e.target.value)}
                        placeholder="Quote / order UUID"
                        data-testid={`calc-freeze-target-id-${spec.code}`}
                        className="input mono text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={pending || !freezeTargetId.trim()}
                        data-testid={`calc-freeze-btn-${spec.code}`}
                        onClick={async () => {
                          if (!result.calculation_id) return;
                          const fr = await onFreeze({
                            calculationId: result.calculation_id,
                            targetType: freezeTargetType,
                            targetId: freezeTargetId,
                          });
                          if (fr.ok && fr.data) {
                            setCanReacceptFreeze(true);
                            setFreezeMsg(`Frozen (${fr.data.freeze_id}, rev ${fr.data.revision_no ?? 1})`);
                          } else {
                            setCanReacceptFreeze(Boolean(fr.data?.requires_reacceptance));
                            setFreezeMsg(fr.error ?? 'Freeze failed.');
                          }
                        }}
                        className="btn btn-dark btn-sm"
                      >
                        Freeze quote
                      </button>
                      {onReaccept && (canReacceptFreeze || spec.code === 'L') && (
                        <button
                          type="button"
                          disabled={pending || !freezeTargetId.trim()}
                          data-testid={`calc-reaccept-btn-${spec.code}`}
                          onClick={async () => {
                            if (!result.calculation_id) return;
                            const ra = await onReaccept({
                              calculationId: result.calculation_id,
                              targetType: freezeTargetType,
                              targetId: freezeTargetId,
                            });
                            setFreezeMsg(
                              ra.ok && ra.data
                                ? `Accepted / re-accepted (${ra.data.freeze_id}, rev ${ra.data.revision_no ?? 1})`
                                : ra.error ?? 'Re-accept failed.',
                            );
                          }}
                          className="btn btn-primary btn-sm"
                        >
                          Accept / Re-accept
                        </button>
                      )}
                    </div>
                  </div>
                  {freezeMsg && (
                    <p data-testid={`calc-freeze-msg-${spec.code}`} className="m-0 font-semibold text-ink">
                      {freezeMsg}
                    </p>
                  )}
                </div>
              )}

              {/* Working Next Action Buttons */}
              {filteredActions.length > 0 && (
                <div className="flex flex-wrap gap-2.5 pt-1" data-testid={`calc-actions-${spec.code}`}>
                  {filteredActions.map((act) => (
                    <Link
                      key={act.id}
                      href={act.buildHref(values, result)}
                      className={cn(
                        'btn btn-sm',
                        act.variant === 'primary'
                          ? 'btn-primary'
                          : act.variant === 'dark'
                            ? 'btn-dark'
                            : 'btn-ghost',
                      )}
                    >
                      {act.label}
                    </Link>
                  ))}
                </div>
              )}
            </>
            );
          })()}
        </div>
      </div>

      {/* Printable Quote View (zero internal fields for customer) */}
      {printOpen && result && (
        <div
          data-testid={`printable-quote-view-${spec.code}`}
          className="calculator-print-sheet mt-6 rounded-[14px] border-2 border-ink bg-white p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-line">
            <div>
              <div className="mono text-xs font-bold uppercase tracking-wider text-coral-text">
                Octopus B2B · Printable Quote Summary
              </div>
              <h3 className="m-0 mt-1 text-lg font-extrabold text-ink">
                Calculator {spec.code}: {spec.title}
              </h3>
              <p className="m-0 mt-1 text-xs text-muted">
                Calculation ID: <span className="mono">{result.calculation_id ?? 'Preview (unsaved)'}</span> · Currency:{' '}
                <span className="mono">{currency}</span>
                {result.valid_until ? ` · Valid until ${new Date(result.valid_until).toISOString().slice(0, 10)}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="pricing-no-print btn btn-primary btn-sm"
            >
              Print / Save PDF
            </button>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th scope="col" className="th">Item</th>
                  <th scope="col" className="th">Status</th>
                  <th scope="col" className="th">Qty / Unit</th>
                  <th scope="col" className="th text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => {
                  const chip = getLineStatusChip(line);
                  return (
                    <tr key={i}>
                      <td className="td font-semibold">{line.label ?? line.code}</td>
                      <td className="td">{chip.label}</td>
                      <td className="td mono">{line.qty ?? '—'} {line.unit ?? ''}</td>
                      <td className="td mono font-bold text-right">
                        {chip.label === 'FREE'
                          ? 'Free'
                          : chip.label === 'QUOTE REQUIRED'
                            ? 'Request a quote'
                            : formatMoneyMinor(line.amount_minor, currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap justify-between gap-4 border-t border-line pt-3 text-sm font-bold text-ink">
            <span>Total</span>
            <span className="mono">
              {effectiveRequiresQuote
                ? 'Request a quote'
                : result.total_minor === 0
                  ? 'Free'
                  : formatMoneyMinor(result.total_minor, currency)}
            </span>
          </div>
          {result.assumptions?.length > 0 && (
            <div className="mt-3 text-xs text-muted">
              <strong>Assumptions:</strong> {result.assumptions.join(' · ')}
            </div>
          )}
        </div>
      )}

      {/* Save & Reopen History */}
      {canSave && (
        <div
          className="pricing-no-print mt-6 rounded-[14px] border border-line bg-pearl/40 p-4"
          data-testid={`saved-calculations-panel-${spec.code}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="m-0 text-sm font-bold text-ink">Saved calculations</h3>
            {onListSaved && (
              <button
                type="button"
                onClick={async () => {
                  const res = await onListSaved(spec.code);
                  if (res.ok) setSavedList(res.items);
                }}
                className="btn btn-ghost btn-sm"
              >
                Refresh list
              </button>
            )}
          </div>
          {savedList.length === 0 ? (
            <p className="m-0 text-xs text-muted">No saved calculations yet for Calculator {spec.code}.</p>
          ) : (
            <ul className="m-0 p-0 list-none divide-y divide-line">
              {savedList.map((item) => (
                <li key={item.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="mono font-bold text-ink">{item.id}</span>
                    <span className="ml-2 text-muted">{new Date(item.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</span>
                    <div className="text-muted mt-0.5">
                      {item.requires_quote
                        ? 'Quote required'
                        : item.total_minor === 0
                          ? 'Free'
                          : formatMoneyMinor(item.total_minor, item.currency)}{' '}
                      · {item.formula_summary ?? 'Saved calculation'}
                    </div>
                  </div>
                  {onReopen && (
                    <button
                      type="button"
                      onClick={() => void handleReopen(item.id)}
                      data-testid={`calc-reopen-${item.id}`}
                      className="btn btn-ghost btn-sm"
                    >
                      Reopen
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

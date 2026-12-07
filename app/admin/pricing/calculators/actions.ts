'use server';

import { can } from '@/lib/auth';
import { requirePricingAction } from '@/lib/pricing/guard';
import { pricingFreezeFromCalculation, pricingReacceptQuoteFreeze, pricingStaffQuote } from '@/lib/pricing/engine';
import { CALCULATOR_SPECS } from '@/lib/pricing/calculators';
import { loadStaffSavedCalculations, type SavedCalculationSummary } from '@/lib/pricing/calculator-server';
import { enrichCalculatorResultServerSide, enrichSavedCalculationSummary } from '@/lib/pricing/calculator-gl-server';
import type { PricingCalculationResult, PricingCalculatorCode, PricingFreezeActionResult } from '@/lib/pricing/types';

export interface StaffCalculatorActionResult {
  ok: boolean;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  result?: PricingCalculationResult | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function runStaffCalculatorAction(input: {
  calcCode: PricingCalculatorCode;
  inputs: Record<string, unknown>;
  mode?: 'simulate' | 'save';
  simulateScheduled?: boolean;
  orgId?: string | null;
}): Promise<StaffCalculatorActionResult> {
  const auth = await requirePricingAction('view');
  if (!auth.ok) return { ok: false, code: 'FORBIDDEN', error: auth.error };

  const spec = CALCULATOR_SPECS[input.calcCode];
  if (!spec) {
    return { ok: false, code: 'UNKNOWN_CALCULATOR', error: 'Unknown calculator.' };
  }
  if (spec.code === 'K' && !auth.session.isAdmin && !can(auth.session, 'finance', 'view')) {
    return { ok: false, code: 'FORBIDDEN', error: 'FORBIDDEN: Finance or Admin permission required for Internal Profitability (K).' };
  }

  const validated = spec.validateInputs(input.inputs ?? {}, { isStaff: true });
  if (!validated.ok) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: validated.formError ?? 'Check highlighted input fields.',
      fieldErrors: validated.fieldErrors,
    };
  }

  const orgId = typeof input.orgId === 'string' && UUID_RE.test(input.orgId.trim()) ? input.orgId.trim() : null;
  const payload = spec.buildRpcPayload(validated.value, { isStaff: true });

  try {
    const rawResult = await pricingStaffQuote(auth.sb, {
      ...payload,
      calc_type: spec.code,
      ...(orgId ? { org_id: orgId } : {}),
      persist: input.mode === 'save',
      simulate_scheduled: Boolean(input.simulateScheduled),
    });
    const result = await enrichCalculatorResultServerSide({
      client: auth.sb,
      audience: 'staff',
      calcCode: spec.code,
      payload,
      result: rawResult,
    });
    return { ok: true, result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? 'Calculation failed.');
    return { ok: false, code: 'RPC_ERROR', error: msg };
  }
}

export async function listStaffCalculationsAction(calcCode?: PricingCalculatorCode): Promise<{
  ok: boolean;
  error?: string;
  items: SavedCalculationSummary[];
}> {
  const auth = await requirePricingAction('view');
  if (!auth.ok) return { ok: false, error: auth.error, items: [] };
  if (calcCode === 'K' && !auth.session.isAdmin && !can(auth.session, 'finance', 'view')) {
    return { ok: false, error: 'FORBIDDEN: Finance or Admin permission required.', items: [] };
  }
  const items = await loadStaffSavedCalculations(calcCode, 25);
  return { ok: true, items };
}

export async function reopenStaffCalculationAction(calculationId: string): Promise<{
  ok: boolean;
  code?: string;
  error?: string;
  calculation?: SavedCalculationSummary;
}> {
  if (!UUID_RE.test(calculationId)) {
    return { ok: false, code: 'INVALID_INPUT', error: 'Invalid calculation ID.' };
  }
  const auth = await requirePricingAction('view');
  if (!auth.ok) return { ok: false, code: 'FORBIDDEN', error: auth.error };

  const { data, error } = await auth.sb
    .from('pricing_calculations')
    .select(
      'id, calc_code, currency, subtotal_minor, discount_minor, surcharge_minor, tax_minor, total_due_now_minor, total_due_later_minor, total_minor, requires_quote, blocked_reasons, formula_summary, inputs, lines, inclusions, exclusions, assumptions, valid_until, created_at',
    )
    .eq('id', calculationId)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, code: 'NOT_FOUND', error: 'Saved calculation not found.' };
  }
  const row = data as SavedCalculationSummary;
  if (
    String(row.calc_code).toUpperCase() === 'K' &&
    !auth.session.isAdmin &&
    !can(auth.session, 'finance', 'view')
  ) {
    return { ok: false, code: 'FORBIDDEN', error: 'FORBIDDEN: Finance or Admin permission required.' };
  }
  return { ok: true, calculation: enrichSavedCalculationSummary(row) };
}

export async function freezeStaffCalculationAction(input: {
  calculationId: string;
  targetType: string;
  targetId: string;
}): Promise<{ ok: boolean; error?: string; data?: PricingFreezeActionResult }> {
  const auth = await requirePricingAction('propose');
  if (!auth.ok) return { ok: false, error: auth.error };
  if (!UUID_RE.test(input.calculationId) || !UUID_RE.test(input.targetId) || !input.targetType.trim()) {
    return { ok: false, error: 'Valid calculation ID, target type, and target UUID are required.' };
  }
  try {
    const data = await pricingFreezeFromCalculation(
      auth.sb,
      input.calculationId,
      input.targetType.trim(),
      input.targetId.trim(),
    );
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err ?? 'Freeze failed.') };
  }
}

export async function reacceptStaffCalculationAction(input: {
  calculationId: string;
  targetType: string;
  targetId: string;
}): Promise<{ ok: boolean; error?: string; data?: PricingFreezeActionResult }> {
  const auth = await requirePricingAction('propose');
  if (!auth.ok) return { ok: false, error: auth.error };
  if (!UUID_RE.test(input.calculationId) || !UUID_RE.test(input.targetId) || !input.targetType.trim()) {
    return { ok: false, error: 'Valid calculation ID, target type, and target UUID are required.' };
  }
  try {
    const data = await pricingReacceptQuoteFreeze(
      auth.sb,
      input.targetType.trim(),
      input.targetId.trim(),
      input.calculationId.trim(),
    );
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err ?? 'Re-accept failed.') };
  }
}

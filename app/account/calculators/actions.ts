'use server';

import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { pricingCustomerQuote, pricingFreezeFromCalculation, pricingReacceptQuoteFreeze } from '@/lib/pricing/engine';
import { CALCULATOR_SPECS } from '@/lib/pricing/calculators';
import { isDepartmentSwitchOpen, loadMySavedCalculations, type SavedCalculationSummary } from '@/lib/pricing/calculator-server';
import { enrichCalculatorResultServerSide, enrichSavedCalculationSummary } from '@/lib/pricing/calculator-gl-server';
import { assertCustomerSafePayload } from '@/lib/pricing/leak-scan';
import type { PricingCalculationResult, PricingCalculatorCode, PricingFreezeActionResult } from '@/lib/pricing/types';

export interface CustomerCalculatorActionResult {
  ok: boolean;
  gated?: boolean;
  gateMessage?: string;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  result?: PricingCalculationResult | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Customer-safe calculator execution (supports read-only Explorer/free-plan simulation and authenticated save).
 * Enforces server-side:
 *  - authenticated customer session with org (unauthenticated outsiders & staff-only K refused)
 *  - cross-org spoofing refused
 *  - department launch switch OFF -> returns 'Preview / Available at launch' without calling engine RPC
 *  - pricing_customer_quote + runtime customer leak scan
 */
export async function runCustomerCalculatorAction(input: {
  calcCode: PricingCalculatorCode;
  inputs: Record<string, unknown>;
  mode?: 'simulate' | 'save';
}): Promise<CustomerCalculatorActionResult> {
  const spec = CALCULATOR_SPECS[input.calcCode];
  if (!spec) {
    return { ok: false, code: 'UNKNOWN_CALCULATOR', error: 'Unknown calculator.' };
  }

  // Never allow customers to invoke staff-only calculators (e.g. K) or staff-only modes of J
  if (spec.audience === 'staff') {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN: staff access required for this calculator.',
    };
  }
  if (
    spec.code === 'J' &&
    (input.inputs?.mode === 'provider_cost' || input.inputs?.mode === 'partner_payout')
  ) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN: staff access required for internal cost or payout simulation.',
    };
  }

  const session = await getSession();
  if (!session) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'Authentication required to run pricing calculations.',
    };
  }
  if (session.isStaff) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'Staff sessions must use Back Office pricing calculators.',
    };
  }
  if (!session.org?.id) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'Complete your company profile to run pricing calculations.',
    };
  }

  // Prevent cross-organization spoofing
  const requestedOrg = typeof input.inputs?.org_id === 'string' ? input.inputs.org_id.trim() : '';
  if (requestedOrg && requestedOrg !== session.org.id) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: 'FORBIDDEN: organization access denied.',
    };
  }

  // Critical department launch gate: while OFF, return exact launch preview string with zero numbers
  const switchOpen = await isDepartmentSwitchOpen(spec.department);
  if (!switchOpen) {
    return {
      ok: true,
      gated: true,
      gateMessage: 'Preview / Available at launch',
      result: null,
    };
  }

  const validated = spec.validateInputs(input.inputs ?? {}, { isStaff: false });
  if (!validated.ok) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: validated.formError ?? 'Check highlighted input fields.',
      fieldErrors: validated.fieldErrors,
    };
  }

  const persist = input.mode === 'save';
  const payload = spec.buildRpcPayload(validated.value, { isStaff: false });

  // Strip any privilege-escalation or staff-only simulation flags
  delete payload.audience;
  delete payload.is_staff;
  delete payload.include_costs;
  delete payload.simulate_scheduled;
  delete payload.as_of;
  delete payload.accept_freeze;
  delete payload.frozen_calc_id;
  delete payload.freeze_target_type;
  delete payload.freeze_target_id;

  const sb = await createClient();
  try {
    const rawResult = await pricingCustomerQuote(sb, {
      ...payload,
      calc_type: spec.code,
      org_id: session.org.id,
      persist,
    });
    const enriched = await enrichCalculatorResultServerSide({
      client: sb,
      audience: 'customer',
      calcCode: spec.code,
      payload,
      result: rawResult,
    });
    const safeResult = assertCustomerSafePayload(enriched, `calc_${spec.code}_customer`);
    return {
      ok: true,
      gated: false,
      result: safeResult,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? 'Calculation failed.');
    if (/FORBIDDEN/i.test(msg)) {
      return { ok: false, code: 'FORBIDDEN', error: 'FORBIDDEN: access denied.' };
    }
    return { ok: false, code: 'RPC_ERROR', error: msg };
  }
}

export async function listMyCalculationsAction(calcCode?: PricingCalculatorCode): Promise<{
  ok: boolean;
  error?: string;
  items: SavedCalculationSummary[];
}> {
  const session = await getSession();
  if (!session || session.isStaff || !session.org?.id) {
    return { ok: false, error: 'Authentication required.', items: [] };
  }
  if (calcCode && CALCULATOR_SPECS[calcCode]?.audience === 'staff') {
    return { ok: false, error: 'FORBIDDEN: staff access required.', items: [] };
  }
  const items = await loadMySavedCalculations(calcCode, 25);
  return { ok: true, items: assertCustomerSafePayload(items, 'listMyCalculationsAction') };
}

export async function reopenCustomerCalculationAction(calculationId: string): Promise<{
  ok: boolean;
  code?: string;
  error?: string;
  calculation?: SavedCalculationSummary;
}> {
  if (!UUID_RE.test(calculationId)) {
    return { ok: false, code: 'INVALID_INPUT', error: 'Invalid calculation ID.' };
  }
  const session = await getSession();
  if (!session || session.isStaff || !session.org?.id) {
    return { ok: false, code: 'FORBIDDEN', error: 'Authentication required.' };
  }

  const sb = await createClient();
  const { data, error } = await sb
    .from('my_pricing_calculations')
    .select(
      'id, calc_code, currency, subtotal_minor, discount_minor, surcharge_minor, tax_minor, total_due_now_minor, total_due_later_minor, total_minor, requires_quote, blocked_reasons, formula_summary, inputs, lines, inclusions, exclusions, assumptions, valid_until, created_at',
    )
    .eq('id', calculationId)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, code: 'NOT_FOUND', error: 'Saved calculation not found.' };
  }

  const row = data as SavedCalculationSummary;
  const spec = CALCULATOR_SPECS[String(row.calc_code).toUpperCase() as PricingCalculatorCode];
  if (!spec || spec.audience === 'staff') {
    return { ok: false, code: 'FORBIDDEN', error: 'FORBIDDEN: staff access required.' };
  }

  const switchOpen = await isDepartmentSwitchOpen(spec.department);
  if (!switchOpen) {
    return { ok: false, code: 'PREVIEW_ONLY', error: 'Preview / Available at launch' };
  }

  return {
    ok: true,
    calculation: assertCustomerSafePayload(enrichSavedCalculationSummary(row), 'reopenCustomerCalculationAction'),
  };
}

export async function freezeCustomerCalculationAction(input: {
  calculationId: string;
  targetType: string;
  targetId: string;
}): Promise<{ ok: boolean; error?: string; data?: PricingFreezeActionResult }> {
  const session = await getSession();
  if (!session || session.isStaff || !session.org?.id) {
    return { ok: false, error: 'FORBIDDEN: customer authentication required.' };
  }
  if (!UUID_RE.test(input.calculationId) || !UUID_RE.test(input.targetId) || !input.targetType.trim()) {
    return { ok: false, error: 'Valid calculation ID, target type, and target UUID are required.' };
  }

  const sb = await createClient();
  const { data: ownCalc } = await sb
    .from('my_pricing_calculations')
    .select('id, calc_code')
    .eq('id', input.calculationId)
    .maybeSingle();

  if (!ownCalc) {
    return { ok: false, error: 'FORBIDDEN: calculation not found in your organization.' };
  }
  const spec = CALCULATOR_SPECS[String(ownCalc.calc_code).toUpperCase() as PricingCalculatorCode];
  if (!spec || spec.audience === 'staff' || !(await isDepartmentSwitchOpen(spec.department))) {
    return { ok: false, error: 'Preview / Available at launch' };
  }

  try {
    const data = await pricingFreezeFromCalculation(
      sb,
      input.calculationId,
      input.targetType.trim(),
      input.targetId.trim(),
    );
    return { ok: true, data: assertCustomerSafePayload(data, 'freezeCustomerCalculationAction') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err ?? 'Freeze failed.') };
  }
}

export async function reacceptCustomerCalculationAction(input: {
  calculationId: string;
  targetType: string;
  targetId: string;
}): Promise<{ ok: boolean; error?: string; data?: PricingFreezeActionResult }> {
  const session = await getSession();
  if (!session || session.isStaff || !session.org?.id) {
    return { ok: false, error: 'FORBIDDEN: customer authentication required.' };
  }
  if (!UUID_RE.test(input.calculationId) || !UUID_RE.test(input.targetId) || !input.targetType.trim()) {
    return { ok: false, error: 'Valid calculation ID, target type, and target UUID are required.' };
  }

  const sb = await createClient();
  const { data: ownCalc } = await sb
    .from('my_pricing_calculations')
    .select('id, calc_code')
    .eq('id', input.calculationId)
    .maybeSingle();

  if (!ownCalc) {
    return { ok: false, error: 'FORBIDDEN: calculation not found in your organization.' };
  }
  const spec = CALCULATOR_SPECS[String(ownCalc.calc_code).toUpperCase() as PricingCalculatorCode];
  if (!spec || spec.audience === 'staff' || !(await isDepartmentSwitchOpen(spec.department))) {
    return { ok: false, error: 'Preview / Available at launch' };
  }

  try {
    const data = await pricingReacceptQuoteFreeze(
      sb,
      input.targetType.trim(),
      input.targetId.trim(),
      input.calculationId,
    );
    return { ok: true, data: assertCustomerSafePayload(data, 'reacceptCustomerCalculationAction') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err ?? 'Re-accept failed.') };
  }
}

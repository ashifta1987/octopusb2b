import 'server-only';
import { cache } from 'react';
import { getSession } from '@/lib/auth';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { CALCULATOR_SPECS, type SavedCalculationSummary } from './calculators';
import { assertCustomerSafePayload } from './leak-scan';
import type { PricingCalculatorCode, PricingDepartment } from './types';

export type { SavedCalculationSummary };

export interface DepartmentGateState {
  department: PricingDepartment;
  enabled: boolean;
  published: boolean;
  open: boolean;
}

const ALL_DEPARTMENTS: readonly PricingDepartment[] = [
  'SRC',
  'MMB',
  'POOL',
  'TK',
  '3PL',
  'SHIP',
  'DS',
  'ADS',
  'SAAS',
  'WALLET',
];

/**
 * Reads ONLY non-sensitive gate flags (department, enabled, published, effective_from)
 * from pricing_department_switches via server-only admin client.
 * Never exposes staff actor IDs, override reasons, or internal switches to customers.
 */
export const getDepartmentSwitchGates = cache(async (): Promise<Record<PricingDepartment, DepartmentGateState>> => {
  const out = {} as Record<PricingDepartment, DepartmentGateState>;
  for (const d of ALL_DEPARTMENTS) {
    out[d] = { department: d, enabled: false, published: false, open: false };
  }
  const adminSb = createAdminClient();
  const { data, error } = await adminSb
    .from('pricing_department_switches')
    .select('department, enabled, published, effective_from');

  if (error || !data) return out;
  const nowMs = Date.now();
  for (const row of data as Array<{
    department: string;
    enabled: boolean;
    published: boolean;
    effective_from: string | null;
  }>) {
    const dept = row.department as PricingDepartment;
    if (!(dept in out)) continue;
    const effOk = !row.effective_from || new Date(row.effective_from).getTime() <= nowMs;
    const open = Boolean(row.enabled && row.published && effOk);
    out[dept] = {
      department: dept,
      enabled: Boolean(row.enabled),
      published: Boolean(row.published),
      open,
    };
  }
  return out;
});

export async function isDepartmentSwitchOpen(department: PricingDepartment): Promise<boolean> {
  const gates = await getDepartmentSwitchGates();
  return Boolean(gates[department]?.open);
}

/**
 * Loads the current customer's non-staff saved calculations from my_pricing_calculations.
 * Strictly excludes rows whose owning department switch is OFF so gated data never leaks.
 */
export async function loadMySavedCalculations(
  calcCode?: PricingCalculatorCode,
  limit = 15,
): Promise<SavedCalculationSummary[]> {
  const session = await getSession();
  if (!session || session.isStaff || !session.org?.id) return [];

  const gates = await getDepartmentSwitchGates();
  if (calcCode) {
    const spec = CALCULATOR_SPECS[calcCode];
    if (!spec || spec.audience === 'staff' || !gates[spec.department]?.open) {
      return [];
    }
  }

  const sb = await createClient();
  let query = sb
    .from('my_pricing_calculations')
    .select(
      'id, calc_code, currency, subtotal_minor, discount_minor, surcharge_minor, tax_minor, total_due_now_minor, total_due_later_minor, total_minor, requires_quote, blocked_reasons, formula_summary, inputs, lines, inclusions, exclusions, assumptions, valid_until, created_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (calcCode) {
    query = query.eq('calc_code', calcCode);
  }

  const { data, error } = await query;
  if (error || !data) return [];

  const rows = (data as SavedCalculationSummary[]).filter((r) => {
    const code = String(r.calc_code ?? '').toUpperCase() as PricingCalculatorCode;
    const spec = CALCULATOR_SPECS[code];
    if (!spec || spec.audience === 'staff') return false;
    return Boolean(gates[spec.department]?.open);
  });

  return assertCustomerSafePayload(rows, 'my_pricing_calculations');
}

/**
 * Loads staff saved calculations from pricing_calculations (requires pricing:view staff session).
 */
export async function loadStaffSavedCalculations(
  calcCode?: PricingCalculatorCode,
  limit = 15,
): Promise<SavedCalculationSummary[]> {
  const session = await getSession();
  if (!session || !session.isStaff || session.aal !== 'aal2') return [];

  const sb = await createClient();
  const { data: canView } = await sb.rpc('pricing_can', { p_action: 'view' });
  if (!canView) return [];

  let query = sb
    .from('pricing_calculations')
    .select(
      'id, calc_code, currency, subtotal_minor, discount_minor, surcharge_minor, tax_minor, total_due_now_minor, total_due_later_minor, total_minor, requires_quote, blocked_reasons, formula_summary, inputs, lines, inclusions, exclusions, assumptions, valid_until, created_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (calcCode) {
    query = query.eq('calc_code', calcCode);
  }

  const { data, error } = await query;
  if (error || !data) return [];
  return data as SavedCalculationSummary[];
}

export interface EmbedViewerContext {
  audience: 'customer' | 'staff';
  switchOpen: boolean;
  canSimulate: boolean;
  canSave: boolean;
  savedCalculations: SavedCalculationSummary[];
}

/**
 * Resolves safe viewer & gating context for embedded Estimate panels on any page (public, account, or staff).
 */
export async function resolveEmbedViewerContext(calcCode: PricingCalculatorCode): Promise<EmbedViewerContext> {
  const spec = CALCULATOR_SPECS[calcCode];
  const [session, gates] = await Promise.all([getSession(), getDepartmentSwitchGates()]);
  const switchOpen = Boolean(gates[spec.department]?.open);

  if (session?.isStaff && session.aal === 'aal2') {
    const sb = await createClient();
    const { data: canView } = await sb.rpc('pricing_can', { p_action: 'view' });
    if (canView) {
      return {
        audience: 'staff',
        switchOpen: true,
        canSimulate: true,
        canSave: true,
        savedCalculations: await loadStaffSavedCalculations(calcCode, 8),
      };
    }
  }

  if (spec.audience === 'staff') {
    return {
      audience: 'customer',
      switchOpen: false,
      canSimulate: false,
      canSave: false,
      savedCalculations: [],
    };
  }

  const isCustomerWithOrg = Boolean(session && !session.isStaff && session.org?.id);
  const savedCalculations =
    switchOpen && isCustomerWithOrg ? await loadMySavedCalculations(calcCode, 8) : [];

  return {
    audience: 'customer',
    switchOpen,
    canSimulate: switchOpen && isCustomerWithOrg,
    canSave: switchOpen && isCustomerWithOrg,
    savedCalculations,
  };
}

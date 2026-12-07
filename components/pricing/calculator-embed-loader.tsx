import { getSession } from '@/lib/auth';
import { CALCULATOR_SPECS } from '@/lib/pricing/calculators';
import { isDepartmentSwitchOpen, loadMySavedCalculations } from '@/lib/pricing/calculator-server';
import type { PricingCalculatorCode } from '@/lib/pricing/types';
import { CalculatorEmbed } from './calculator-embed';

export interface CalculatorEmbedLoaderProps {
  code: PricingCalculatorCode;
  initialInputs?: Record<string, unknown>;
  defaultOpen?: boolean;
  title?: string;
  loginHref?: string;
}

/**
 * Customer-safe Server Component wrapper for embedding Estimate panels inside Suspense boundaries.
 * Reads department launch switch server-side; while OFF, passes zero saved data and renders launch preview only.
 */
export async function CalculatorEmbedLoader({
  code,
  initialInputs,
  defaultOpen = false,
  title = 'Estimate',
  loginHref = '/login',
}: CalculatorEmbedLoaderProps) {
  const spec = CALCULATOR_SPECS[code];
  if (!spec || spec.audience === 'staff') return null;

  const [session, switchOpen] = await Promise.all([
    getSession(),
    isDepartmentSwitchOpen(spec.department),
  ]);

  const isCustomerWithOrg = Boolean(session && !session.isStaff && session.org?.id);
  const saved = switchOpen && isCustomerWithOrg ? await loadMySavedCalculations(code, 5) : [];

  return (
    <CalculatorEmbed
      code={code}
      switchOpen={switchOpen}
      canSimulate={switchOpen && isCustomerWithOrg}
      canSave={switchOpen && isCustomerWithOrg}
      initialInputs={initialInputs}
      initialSaved={saved}
      defaultOpen={defaultOpen}
      title={title}
      loginHref={loginHref}
    />
  );
}

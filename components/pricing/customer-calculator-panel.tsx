'use client';

import { useMemo } from 'react';
import { getCalculatorSpec, type SavedCalculationSummary } from '@/lib/pricing/calculators';
import type { PricingCalculatorCode } from '@/lib/pricing/types';
import {
  freezeCustomerCalculationAction,
  listMyCalculationsAction,
  reacceptCustomerCalculationAction,
  reopenCustomerCalculationAction,
  runCustomerCalculatorAction,
} from '@/app/account/calculators/actions';
import { CalculatorShell } from './calculator-shell';

export interface CustomerCalculatorPanelProps {
  code: PricingCalculatorCode;
  switchOpen: boolean;
  canSimulate: boolean;
  canSave: boolean;
  initialInputs?: Record<string, unknown>;
  initialSaved?: SavedCalculationSummary[];
  compact?: boolean;
  loginHref?: string;
}

/**
 * Customer-safe calculator panel wired strictly to pricing_customer_quote and my_pricing_calculations.
 * Imports zero admin/staff modules so customer bundles remain strictly isolated.
 */
export function CustomerCalculatorPanel({
  code,
  switchOpen,
  canSimulate,
  canSave,
  initialInputs,
  initialSaved = [],
  compact = false,
  loginHref = '/login',
}: CustomerCalculatorPanelProps) {
  const spec = useMemo(() => getCalculatorSpec(code), [code]);
  if (!spec || spec.audience === 'staff') {
    return null;
  }

  return (
    <CalculatorShell
      spec={spec}
      audience="customer"
      switchOpen={switchOpen}
      canSimulate={canSimulate}
      canSave={canSave}
      initialInputs={initialInputs}
      initialSaved={initialSaved}
      compact={compact}
      loginHref={loginHref}
      onCalculate={async ({ calcCode, inputs, mode }) =>
        runCustomerCalculatorAction({ calcCode, inputs, mode })
      }
      onListSaved={async (calcCode) => listMyCalculationsAction(calcCode)}
      onReopen={async (calculationId) => reopenCustomerCalculationAction(calculationId)}
      onFreeze={async ({ calculationId, targetType, targetId }) =>
        freezeCustomerCalculationAction({ calculationId, targetType, targetId })
      }
      onReaccept={async ({ calculationId, targetType, targetId }) =>
        reacceptCustomerCalculationAction({ calculationId, targetType, targetId })
      }
    />
  );
}

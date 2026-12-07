'use client';

import { useMemo } from 'react';
import { getCalculatorSpec, type SavedCalculationSummary } from '@/lib/pricing/calculators';
import type { PricingCalculatorCode } from '@/lib/pricing/types';
import {
  freezeStaffCalculationAction,
  listStaffCalculationsAction,
  reacceptStaffCalculationAction,
  reopenStaffCalculationAction,
  runStaffCalculatorAction,
} from '@/app/admin/pricing/calculators/actions';
import { CalculatorShell } from './calculator-shell';

export interface StaffCalculatorPanelProps {
  code: PricingCalculatorCode;
  initialInputs?: Record<string, unknown>;
  initialSaved?: SavedCalculationSummary[];
  compact?: boolean;
}

/**
 * Staff calculator panel wired to pricing_staff_quote, pricing_calculations, and quote freezing.
 * Staff always see full breakdowns and status chips even while customer launch switches are OFF.
 */
export function StaffCalculatorPanel({
  code,
  initialInputs,
  initialSaved = [],
  compact = false,
}: StaffCalculatorPanelProps) {
  const spec = useMemo(() => getCalculatorSpec(code), [code]);
  if (!spec) return null;

  return (
    <CalculatorShell
      spec={spec}
      audience="staff"
      switchOpen={true}
      canSimulate={true}
      canSave={true}
      initialInputs={initialInputs}
      initialSaved={initialSaved}
      compact={compact}
      onCalculate={async ({ calcCode, inputs, mode, simulateScheduled, orgId }) =>
        runStaffCalculatorAction({ calcCode, inputs, mode, simulateScheduled, orgId })
      }
      onListSaved={async (calcCode) => listStaffCalculationsAction(calcCode)}
      onReopen={async (calculationId) => reopenStaffCalculationAction(calculationId)}
      onFreeze={async ({ calculationId, targetType, targetId }) =>
        freezeStaffCalculationAction({ calculationId, targetType, targetId })
      }
      onReaccept={async ({ calculationId, targetType, targetId }) =>
        reacceptStaffCalculationAction({ calculationId, targetType, targetId })
      }
    />
  );
}

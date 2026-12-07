'use client';

import { useState } from 'react';
import Link from 'next/link';
import { getCalculatorSpec, type SavedCalculationSummary } from '@/lib/pricing/calculators';
import type { PricingCalculatorCode } from '@/lib/pricing/types';
import { CustomerCalculatorPanel } from './customer-calculator-panel';

export interface CalculatorEmbedProps {
  code: PricingCalculatorCode;
  switchOpen: boolean;
  canSimulate: boolean;
  canSave: boolean;
  initialInputs?: Record<string, unknown>;
  initialSaved?: SavedCalculationSummary[];
  defaultOpen?: boolean;
  title?: string;
  loginHref?: string;
}

/**
 * Collapsible 'Estimate' panel embedded on customer/public product, pool, request, brand, turnkey, and billing pages.
 * Renders 'Preview / Available at launch' with zero numbers when the owning department launch switch is OFF.
 */
export function CalculatorEmbed({
  code,
  switchOpen,
  canSimulate,
  canSave,
  initialInputs,
  initialSaved = [],
  defaultOpen = false,
  title = 'Estimate',
  loginHref = '/login',
}: CalculatorEmbedProps) {
  const [open, setOpen] = useState(defaultOpen);
  const spec = getCalculatorSpec(code);
  if (!spec || spec.audience === 'staff') return null;

  return (
    <div
      data-testid={`calc-embed-${code}`}
      className="rounded-[14px] border border-line bg-white overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-pearl/70">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          data-testid={`calc-embed-toggle-${code}`}
          className="inline-flex items-center gap-2 text-left font-bold text-sm text-ink cursor-pointer bg-transparent border-0 p-0"
        >
          <span className="mono rounded bg-ink px-1.5 py-0.5 text-[11px] font-bold text-white">
            {code}
          </span>
          <span>{title}</span>
          <span className="text-xs font-normal text-muted">— {spec.shortTitle}</span>
          <span className="ml-1 text-xs font-semibold text-coral-text">
            {open ? 'Hide' : 'Open'}
          </span>
        </button>

        <div className="flex items-center gap-2">
          {!switchOpen ? (
            <span className="rounded-full border border-line-strong bg-white px-2.5 py-0.5 text-[11px] font-semibold text-ink">
              Preview / Available at launch
            </span>
          ) : (
            <Link
              href={`/account/calculators/${code}`}
              className="text-xs font-semibold text-coral-text underline"
            >
              Full calculator →
            </Link>
          )}
        </div>
      </div>

      {open && (
        <div className="p-4 border-t border-line" data-testid={`calc-embed-body-${code}`}>
          <CustomerCalculatorPanel
            code={code}
            switchOpen={switchOpen}
            canSimulate={canSimulate}
            canSave={canSave}
            initialInputs={initialInputs}
            initialSaved={initialSaved}
            compact
            loginHref={loginHref}
          />
        </div>
      )}
    </div>
  );
}

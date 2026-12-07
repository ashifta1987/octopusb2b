'use client';

import { useState } from 'react';
import Link from 'next/link';
import { getCalculatorSpec, type SavedCalculationSummary } from '@/lib/pricing/calculators';
import type { PricingCalculatorCode } from '@/lib/pricing/types';
import { StaffCalculatorPanel } from './staff-calculator-panel';

export interface StaffCalculatorEmbedProps {
  code: PricingCalculatorCode;
  initialInputs?: Record<string, unknown>;
  initialSaved?: SavedCalculationSummary[];
  defaultOpen?: boolean;
  title?: string;
}

/**
 * Collapsible 'Estimate' panel for staff workflow pages (/office/rfqs/[id], /admin/brand-projects/[id], etc.).
 */
export function StaffCalculatorEmbed({
  code,
  initialInputs,
  initialSaved = [],
  defaultOpen = false,
  title = 'Estimate',
}: StaffCalculatorEmbedProps) {
  const [open, setOpen] = useState(defaultOpen);
  const spec = getCalculatorSpec(code);
  if (!spec) return null;

  return (
    <div
      data-testid={`staff-calc-embed-${code}`}
      className="rounded-[14px] border border-line bg-white overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-pearl/70">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          data-testid={`staff-calc-embed-toggle-${code}`}
          className="inline-flex items-center gap-2 text-left font-bold text-sm text-ink cursor-pointer bg-transparent border-0 p-0"
        >
          <span className="mono rounded bg-ink px-1.5 py-0.5 text-[11px] font-bold text-white">
            {code}
          </span>
          <span>{title}</span>
          <span className="text-xs font-normal text-muted">— {spec.shortTitle} (Staff)</span>
          <span className="ml-1 text-xs font-semibold text-coral-text">
            {open ? 'Hide' : 'Open'}
          </span>
        </button>
        <Link
          href={`/admin/pricing/calculators/${code}`}
          className="text-xs font-semibold text-coral-text underline"
        >
          Open in calculator sandbox →
        </Link>
      </div>
      {open && (
        <div className="p-4 border-t border-line" data-testid={`staff-calc-embed-body-${code}`}>
          <StaffCalculatorPanel
            code={code}
            initialInputs={initialInputs}
            initialSaved={initialSaved}
            compact
          />
        </div>
      )}
    </div>
  );
}

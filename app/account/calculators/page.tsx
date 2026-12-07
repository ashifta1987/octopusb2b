import { Suspense } from 'react';
import Link from 'next/link';
import { requireCustomer } from '@/lib/auth';
import { CUSTOMER_CALCULATOR_LIST } from '@/lib/pricing/calculators';
import { getDepartmentSwitchGates } from '@/lib/pricing/calculator-server';
import { Notice, PageHeader, StatusBadge } from '@/components/ui';
import { PageSkeleton } from '@/components/shell/skeletons';

export const metadata = { title: 'Pricing Calculators' };

async function CustomerCalculatorsDirectoryContent() {
  await requireCustomer('/account/calculators');
  const gates = await getDepartmentSwitchGates();

  return (
    <div className="max-w-[1160px]" data-testid="customer-calculators-directory">
      <PageHeader
        title="Pricing Calculators"
        subtitle="Estimate service fees, sourcing commissions, branding quotes, turnkey projects, and MOQ pool deposits."
      />

      <div className="mb-6">
        <Notice tone="blue">
          Estimates are evaluated server-side from published rates. Services whose department launch switch is off show{' '}
          <strong>Preview / Available at launch</strong> — submit a request to receive a tailored quote.
        </Notice>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="customer-calculators-grid">
        {CUSTOMER_CALCULATOR_LIST.map((calc) => {
          const open = Boolean(gates[calc.department]?.open);
          const quoteAction =
            calc.nextActions.find((a) => a.audience !== 'staff' && a.whenRequiresQuote) ??
            calc.nextActions.find((a) => a.audience !== 'staff');

          return (
            <div
              key={calc.code}
              data-testid={`customer-calc-card-${calc.code}`}
              className="card p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="mono rounded bg-ink px-2 py-0.5 text-xs font-bold text-white">
                    {calc.code}
                  </span>
                  {!open ? (
                    <StatusBadge
                      status="off"
                      label="Preview / Available at launch"
                      tone="gray"
                    />
                  ) : calc.buildStatus === 'pending' ? (
                    <StatusBadge status="pending" label="Coming soon" tone="amber" />
                  ) : (
                    <StatusBadge status="active" label="Available" tone="green" />
                  )}
                </div>
                <h2 className="mt-3 text-base font-bold text-ink">{calc.title}</h2>
                <p className="mt-1.5 text-xs text-muted leading-relaxed">{calc.description}</p>
              </div>

              <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
                {!open ? (
                  <>
                    <Link
                      href={`/account/calculators/${calc.code}`}
                      data-testid={`customer-calc-open-${calc.code}`}
                      className="btn btn-ghost btn-sm"
                    >
                      View preview
                    </Link>
                    {quoteAction && (
                      <Link href={quoteAction.buildHref({}, null)} className="btn btn-primary btn-sm">
                        Request a quote
                      </Link>
                    )}
                  </>
                ) : calc.buildStatus === 'built' ? (
                  <Link
                    href={`/account/calculators/${calc.code}`}
                    data-testid={`customer-calc-open-${calc.code}`}
                    className="btn btn-primary btn-sm"
                  >
                    Open calculator
                  </Link>
                ) : (
                  <span className="text-xs font-semibold text-muted">Interactive estimator coming soon</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function CustomerCalculatorsDirectoryPage() {
  return (
    <Suspense fallback={<PageSkeleton cards={3} table={false} />}>
      <CustomerCalculatorsDirectoryContent />
    </Suspense>
  );
}

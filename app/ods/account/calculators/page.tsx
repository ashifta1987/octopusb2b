import { Suspense } from 'react';
import Link from 'next/link';
import { Card } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { CUSTOMER_CALCULATOR_LIST } from '@/lib/pricing/calculators';
import { getDepartmentSwitchGates } from '@/lib/pricing/calculator-server';
import { requireAccount } from '../_lib/loaders';
import { Notice, PageHead, PageWrap } from '../_services/ui';

export const metadata = { title: 'Pricing Calculators' };

async function OdsCustomerCalculatorsContent() {
  await requireAccount('/account/calculators');
  const gates = await getDepartmentSwitchGates();

  return (
    <PageWrap testId="customer-calculators-directory">
      <PageHead
        title="Pricing Calculators"
        description="Estimate service fees, sourcing commissions, branding quotes, turnkey projects, and MOQ pool deposits."
      />

      <Notice tone="info">
        Estimates are evaluated server-side from published rates. Services whose department launch switch is off show{' '}
        <strong>Preview / Available at launch</strong> — submit a request to receive a tailored quote.
      </Notice>

      <div className="grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3" data-testid="customer-calculators-grid">
        {CUSTOMER_CALCULATOR_LIST.map((calc) => {
          const open = Boolean(gates[calc.department]?.open);
          const quoteAction =
            calc.nextActions.find((a) => a.audience !== 'staff' && a.whenRequiresQuote) ??
            calc.nextActions.find((a) => a.audience !== 'staff');

          return (
            <div key={calc.code} data-testid={`customer-calc-card-${calc.code}`} className="flex">
            <Card className="flex w-full flex-col justify-between gap-4">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded bg-ods-navy px-2 py-0.5 text-xs font-bold text-white tabular-nums">
                    {calc.code}
                  </span>
                  {!open ? (
                    <StatusPill tone="neutral">Preview / Available at launch</StatusPill>
                  ) : calc.buildStatus === 'pending' ? (
                    <StatusPill tone="warning">Coming soon</StatusPill>
                  ) : (
                    <StatusPill tone="success">Available</StatusPill>
                  )}
                </div>
                <h2 className="m-0 text-ods-h2 text-ods-navy">{calc.title}</h2>
                <p className="m-0 text-ods-small text-ods-slate">{calc.description}</p>
              </div>

              <div className="flex flex-wrap gap-2 border-t border-ods-line pt-3">
                {!open ? (
                  <>
                    <Link
                      href={`/account/calculators/${calc.code}`}
                      data-testid={`customer-calc-open-${calc.code}`}
                      className={buttonClass('secondary', 'sm')}
                    >
                      View preview
                    </Link>
                    {quoteAction ? (
                      <Link href={quoteAction.buildHref({}, null)} className={buttonClass('primary', 'sm')}>
                        Request a quote
                      </Link>
                    ) : null}
                  </>
                ) : calc.buildStatus === 'built' ? (
                  <Link
                    href={`/account/calculators/${calc.code}`}
                    data-testid={`customer-calc-open-${calc.code}`}
                    className={buttonClass('primary', 'sm')}
                  >
                    Open calculator
                  </Link>
                ) : (
                  <span className="text-ods-small font-semibold text-ods-slate">Interactive estimator coming soon</span>
                )}
              </div>
            </Card>
            </div>
          );
        })}
      </div>
    </PageWrap>
  );
}

export default function OdsCustomerCalculatorsDirectoryPage() {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading pricing calculators" />
          <Skeleton silent className="h-64 rounded-ods-card" />
        </PageWrap>
      }
    >
      <OdsCustomerCalculatorsContent />
    </Suspense>
  );
}

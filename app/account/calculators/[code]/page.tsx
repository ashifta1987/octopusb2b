import { Suspense } from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { requireCustomer } from '@/lib/auth';
import { getCalculatorSpec } from '@/lib/pricing/calculators';
import { isDepartmentSwitchOpen, loadMySavedCalculations } from '@/lib/pricing/calculator-server';
import { PageHeader } from '@/components/ui';
import { PageSkeleton } from '@/components/shell/skeletons';
import { CustomerCalculatorPanel } from '@/components/pricing/customer-calculator-panel';

type Params = Promise<{ code: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  if (!spec || spec.audience === 'staff') {
    return { title: 'Unavailable', robots: { index: false, follow: false } };
  }
  return { title: `${spec.title} · Pricing Calculators` };
}

async function CustomerCalculatorDetailContent({ params }: { params: Params }) {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  if (!spec) notFound();
  if (spec.audience === 'staff') redirect('/forbidden');

  await requireCustomer(`/account/calculators/${spec.code}`);
  const switchOpen = await isDepartmentSwitchOpen(spec.department);
  const saved = switchOpen ? await loadMySavedCalculations(spec.code, 15) : [];

  return (
    <div className="max-w-[1160px]" data-testid={`customer-calculator-page-${spec.code}`}>
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb" className="text-sm text-muted">
            <Link href="/account/calculators" className="underline text-coral-text font-semibold">
              Pricing Calculators
            </Link>{' '}
            / {spec.shortTitle}
          </nav>
        }
        title={spec.title}
        subtitle={spec.description}
      />

      <CustomerCalculatorPanel
        code={spec.code}
        switchOpen={switchOpen}
        canSimulate={switchOpen}
        canSave={switchOpen}
        initialSaved={saved}
      />
    </div>
  );
}

export default function CustomerCalculatorDetailPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton cards={2} table={false} />}>
      <CustomerCalculatorDetailContent params={params} />
    </Suspense>
  );
}

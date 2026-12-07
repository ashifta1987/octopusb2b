import { Suspense } from 'react';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { Skeleton } from '@octopus/ui/components/states';
import { getCalculatorSpec } from '@/lib/pricing/calculators';
import { isDepartmentSwitchOpen, loadMySavedCalculations } from '@/lib/pricing/calculator-server';
import { CustomerCalculatorPanel } from '@/components/pricing/customer-calculator-panel';
import { requireAccount } from '../../_lib/loaders';
import { PageHead, PageWrap } from '../../_services/ui';

type Params = Promise<{ code: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  if (!spec || spec.audience === 'staff') {
    return { title: 'Unavailable', robots: { index: false, follow: false } };
  }
  return { title: `${spec.title} · Pricing Calculators` };
}

async function OdsCustomerCalculatorDetailContent({ params }: { params: Params }) {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  if (!spec) notFound();
  if (spec.audience === 'staff') redirect('/forbidden');

  await requireAccount(`/account/calculators/${spec.code}`);
  const switchOpen = await isDepartmentSwitchOpen(spec.department);
  const saved = switchOpen ? await loadMySavedCalculations(spec.code, 15) : [];

  return (
    <PageWrap testId={`customer-calculator-page-${spec.code}`}>
      <PageHead
        back={{ href: '/account/calculators', label: 'Pricing Calculators' }}
        title={spec.title}
        description={spec.description}
      />

      <CustomerCalculatorPanel
        code={spec.code}
        switchOpen={switchOpen}
        canSimulate={switchOpen}
        canSave={switchOpen}
        initialSaved={saved}
      />
    </PageWrap>
  );
}

export default function OdsCustomerCalculatorDetailPage({ params }: { params: Params }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading calculator" />
          <Skeleton silent className="h-96 rounded-ods-card" />
        </PageWrap>
      }
    >
      <OdsCustomerCalculatorDetailContent params={params} />
    </Suspense>
  );
}

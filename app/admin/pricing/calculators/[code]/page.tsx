import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { requirePricingStaff, requireProfitabilityStaff } from '@/lib/pricing/guard';
import { getCalculatorSpec } from '@/lib/pricing/calculators';
import { loadStaffSavedCalculations } from '@/lib/pricing/calculator-server';
import { Notice, PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import { StaffCalculatorPanel } from '@/components/pricing/staff-calculator-panel';

type Params = Promise<{ code: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  return {
    title: spec ? `Calculator ${spec.code}: ${spec.title}` : 'Calculator not found',
  };
}

async function StaffCalculatorDetailContent({ params }: { params: Params }) {
  const { code } = await params;
  const spec = getCalculatorSpec(code);
  if (!spec) notFound();

  if (spec.code === 'K') {
    await requireProfitabilityStaff('/admin/pricing/calculators/K');
  } else {
    await requirePricingStaff('view', `/admin/pricing/calculators/${spec.code}`);
  }
  const saved = await loadStaffSavedCalculations(spec.code, 15);

  return (
    <div data-testid={`staff-calculator-page-${spec.code}`}>
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb" className="text-sm text-muted">
            <Link href="/admin/pricing/calculators" className="underline text-coral-text font-semibold">
              Calculators (A–L)
            </Link>{' '}
            / Calculator {spec.code}
          </nav>
        }
        title={`Calculator ${spec.code} · ${spec.title}`}
        subtitle={`Department: ${spec.department} · RPC: ${spec.rpcName}`}
      />
      <PricingSubNav current="calculators" />

      {spec.buildStatus === 'pending' && (
        <div className="mb-6">
          <Notice tone="amber">
            <strong>G–L pending:</strong> Full UI input schema for Calculator {spec.code} will be added by PV2-UI4b.
            You can inspect the directory spec and run a currency check below.
          </Notice>
        </div>
      )}

      <StaffCalculatorPanel code={spec.code} initialSaved={saved} />
    </div>
  );
}

export default function StaffCalculatorDetailPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading calculator…</div>}>
      <StaffCalculatorDetailContent params={params} />
    </Suspense>
  );
}

import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth';
import type { ApplyDefaults } from '@/app/(store)/3pl/apply/apply-client';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';
import { OdsApplyClient } from './_components/apply-client';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

export const metadata: Metadata = {
  title: 'Apply for a 3PL account | Octopus B2B',
  alternates: { canonical: '/3pl/apply' },
};

/** `/3pl/apply` — ODS Warehouse 3PL account application. */
export default function OdsApplyPage() {
  return (
    <Suspense
      fallback={
        <div className="bg-ods-canvas py-10" aria-busy="true">
          <Container>
            <Skeleton className="mx-auto h-[600px] max-w-[660px] rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Content />
    </Suspense>
  );
}

async function Content() {
  const sb = await createClient();
  const s = await getSession();
  const defaults: ApplyDefaults | null =
    s?.org && !s.isStaff
      ? { company: s.org.name, contactName: s.profile?.full_name ?? '', email: s.email ?? '', phone: s.profile?.phone ?? '', country: s.org.country ?? '' }
      : null;
  const { data } = await sb.from('warehouses').select('code, name, city').eq('status', 'active').order('is_default', { ascending: false }).order('name');

  return (
    <>
      <PageHeader
        title="Warehouse (3PL) account"
        intro="Apply to store stock in our China warehouse and ship orders worldwide, or sign in to your client portal."
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Warehouse (3PL)', href: '/services/warehouse' }, { label: 'Apply' }]}
      />
      <section aria-label="Application form" className="bg-ods-canvas py-10 px-ods-pad-page">
        <OdsApplyClient warehouses={(data ?? []) as { code: string; name: string; city: string }[]} defaults={defaults} />
        <div className="mx-auto mt-6 max-w-[820px]">
          <Suspense fallback={null}>
            <CalculatorEmbedLoader
              code="H"
              title="Estimate — Estimated monthly 3PL cost (before client application)"
              loginHref="/login?next=%2F3pl%2Fapply"
              initialInputs={{ mode: 'estimate', days_in_month: 30, currency: 'USD' }}
            />
          </Suspense>
        </div>
      </section>
    </>
  );
}

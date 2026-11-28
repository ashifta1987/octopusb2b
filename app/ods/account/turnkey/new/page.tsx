import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { getSiteContent } from '@/lib/content';
import { getTkServices, getTurnkeyCatalogue } from '@/lib/turnkey/catalogue';
import { categoryLabel, fromPrice } from '@/lib/turnkey/format';
import { requireAccount } from '../../_lib/loaders';
import { Notice, PageHead, PageWrap } from '../../_services/ui';
import { OdsEnquiryClient } from './_components/enquiry-client';

export const metadata = { title: 'Start a turnkey project' };

/** ODS `/account/turnkey/new` — free Turnkey intake inside the ODS My account frame. */
export default function OdsNewTurnkeyProjectPage({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-72" label="Loading project form" />
          <Skeleton silent className="h-[460px] max-w-[760px] rounded-ods-card" />
        </PageWrap>
      }
    >
      <NewProject searchParams={searchParams} />
    </Suspense>
  );
}

async function NewProject({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  const sp = await searchParams;
  const wanted = typeof sp.project === 'string' && /^[a-z0-9-]{1,60}$/.test(sp.project) ? sp.project : '';
  const s = await requireAccount(wanted ? `/account/turnkey/new?project=${encodeURIComponent(wanted)}` : '/account/turnkey/new');
  const [{ projects }, services, { settings }] = await Promise.all([getTurnkeyCatalogue(), getTkServices(), getSiteContent()]);

  if (settings['turnkey.enabled'] === false) {
    return (
      <PageWrap>
        <PageHead back={{ href: '/account/turnkey', label: 'My turnkey projects' }} title="Start a turnkey project" />
        <Notice tone="warning">Turnkey projects are not open right now. Please check back soon.</Notice>
      </PageWrap>
    );
  }

  const consult = services.find((x) => x.code === 'consultation');
  const options = projects.map((p) => ({ id: p.project_id, title: p.title, category: categoryLabel(p.category) }));
  const country = s.org?.country && /^[A-Z]{2}$/.test(s.org.country) ? s.org.country : '';

  return (
    <PageWrap testId="turnkey-new-page">
      <PageHead
        back={{ href: '/account/turnkey', label: 'My turnkey projects' }}
        title="Start a turnkey project"
        description={`Tell us your plan. The enquiry is free. The first paid step is a consultation${consult ? ` (${fromPrice(consult.from_cents, consult.approx).toLowerCase()})` : ''}, and we confirm the exact fee before any work starts.`}
      />
      <OdsEnquiryClient projects={options} initialProject={options.some((o) => o.id === wanted) ? wanted : ''} defaultCountry={country} />
    </PageWrap>
  );
}

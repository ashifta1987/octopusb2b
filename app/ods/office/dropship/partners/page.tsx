// ODS T9 · Sales partners route in the ODS Back Office frame.
import { Suspense } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { rpcMessage } from '@/lib/dropship-ds6';
import { getPartnersPage, type PartnersPage } from '@/lib/dropship-ds14';
import { InlineNotice, SalesPageHead } from '../_components/ds-ods-ui';
import { PartnersScreen } from '../_components/partners-screen';

export const metadata = { title: 'Sales partners · Back office' };

async function Guarded() {
  await requireDropshipV2Staff(false, '/office/dropship/partners');
  let data: PartnersPage | null = null;
  let error: string | null = null;
  try {
    data = await getPartnersPage();
  } catch (e) {
    error = rpcMessage(e);
  }
  if (!data) {
    return (
      <div className="grid min-w-0 gap-4" data-testid="staff-partners-page">
        <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Sales partners' }]} title="Sales partners" />
        <InlineNotice tone="danger" role="alert" testId="partners-error">
          <strong className="text-ods-navy">Sales partners could not be loaded.</strong> {error}
        </InlineNotice>
        <div>
          <Link className={actionClass('utility', 'solid')} href="/office/dropship/partners"><RefreshCw className="act-i" aria-hidden="true" />Try again</Link>
        </div>
      </div>
    );
  }
  return <PartnersScreen data={data} />;
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Guarded />
    </Suspense>
  );
}

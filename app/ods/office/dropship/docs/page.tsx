// ODS T9 · Dropship product documents route in the ODS Back Office frame.
import { Suspense } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { rpcMessage } from '@/lib/dropship-ds6';
import { getDocsPage, type DocsPage } from '@/lib/dropship-ds14';
import { InlineNotice, SalesPageHead } from '../_components/ds-ods-ui';
import { DocsScreen } from '../_components/docs-screen';

export const metadata = { title: 'Docs · Back office' };

type SP = { q?: string; status?: string };

async function Guarded({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const access = await requireDropshipV2Staff(false, '/office/dropship/docs');
  const q = sp.q && /^[\w .-]{0,80}$/.test(sp.q) ? sp.q : '';
  const status = ['pending', 'verified', 'rejected', 'expired'].includes(sp.status ?? '') ? (sp.status as string) : '';
  let data: DocsPage | null = null;
  let error: string | null = null;
  try {
    data = await getDocsPage(q, status);
  } catch (e) {
    error = rpcMessage(e);
  }
  if (!data) {
    return (
      <div className="grid min-w-0 gap-4" data-testid="staff-docs-page">
        <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Docs' }]} title="Docs" />
        <InlineNotice tone="danger" role="alert" testId="docs-error">
          <strong className="text-ods-navy">Docs could not be loaded.</strong> {error}
        </InlineNotice>
        <div>
          <Link className={actionClass('utility', 'solid')} href="/office/dropship/docs"><RefreshCw className="act-i" aria-hidden="true" />Try again</Link>
        </div>
      </div>
    );
  }
  return <DocsScreen data={data} q={q} status={status} canEdit={access.canEdit && data.can_edit} />;
}

export default function Page(props: { searchParams: Promise<SP> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Guarded {...props} />
    </Suspense>
  );
}

// ODS T9 · Dropship invoicing route in the ODS Back Office frame.
import { Suspense } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { rpcMessage } from '@/lib/dropship-ds6';
import { getInvoices, type InvoicesPage } from '@/lib/dropship-ds14';
import { InlineNotice, SalesPageHead } from '../_components/ds-ods-ui';
import { InvoicingScreen } from '../_components/invoicing-screen';

export const metadata = { title: 'Invoicing · Back office' };

type SP = { type?: string; q?: string; from?: string; to?: string; status?: string };

async function Guarded({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  await requireDropshipV2Staff(false, '/office/dropship/invoicing');
  const clean = (v?: string, re = /^[\w .:@-]{0,80}$/) => (v && re.test(v) ? v : '');
  const f = {
    type: ['invoice', 'credit_note', 'statement'].includes(sp.type ?? '') ? (sp.type as string) : '',
    q: clean(sp.q),
    from: clean(sp.from, /^\d{4}-\d{2}-\d{2}$/),
    to: clean(sp.to, /^\d{4}-\d{2}-\d{2}$/),
    status: clean(sp.status),
  };
  let data: InvoicesPage | null = null;
  let error: string | null = null;
  try {
    data = await getInvoices(f);
  } catch (e) {
    error = rpcMessage(e);
  }
  if (!data) {
    return (
      <div className="grid min-w-0 gap-4" data-testid="staff-invoicing-page">
        <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Invoicing' }]} title="Invoicing" />
        <InlineNotice tone="danger" role="alert" testId="invoicing-error">
          <strong className="text-ods-navy">Invoicing could not be loaded.</strong> {error}
        </InlineNotice>
        <div>
          <Link className={actionClass('utility', 'solid')} href="/office/dropship/invoicing"><RefreshCw className="act-i" aria-hidden="true" />Try again</Link>
        </div>
      </div>
    );
  }
  return <InvoicingScreen data={data} filters={f} />;
}

export default function Page(props: { searchParams: Promise<SP> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Guarded {...props} />
    </Suspense>
  );
}

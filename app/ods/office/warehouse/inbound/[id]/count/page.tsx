// Stock flow · blind count route. The data comes from wh_count_sheet(): no expected quantity is ever sent.
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../../../_components/wh-header-ods';
import { BlindCountScreen, type CountSheet } from '../../../_components/blind-count-screen';

export const metadata = { title: 'Count in · Warehouse' };

async function Content({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ref = decodeURIComponent(id);
  const access = await requireWarehouseStaff(`/office/warehouse/inbound/${encodeURIComponent(ref)}/count`);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_count_sheet', { p_ref: ref });
  const crumbs = (code: string) => [
    { label: 'Warehouse OS', href: '/office/warehouse' },
    { label: 'Inbound', href: '/office/warehouse/inbound' },
    { label: code, href: `/office/warehouse/receive/${code}` },
    { label: 'Count in' },
  ];
  if (error) {
    if (/NOT_FOUND/.test(error.message)) notFound();
    if (/FORBIDDEN/.test(error.message)) {
      return (
        <div className="grid min-w-0 gap-4" data-testid="wh-blind-page">
          <WhOdsHeader access={access} crumbs={crumbs(ref.toUpperCase())} title={`Count in ${ref.toUpperCase()}`} />
          <EmptyState title="Receivers, supervisors and admins count deliveries" description="You can see this notice, but not count it." headingLevel={2} />
        </div>
      );
    }
    throw new Error(`Could not load the count sheet: ${error.message}`);
  }
  const sheet = data as CountSheet;
  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-blind-page">
      <WhOdsHeader
        access={access}
        crumbs={crumbs(sheet.asn.code)}
        title={`Count in ${sheet.asn.code}`}
        subtitle={`${sheet.asn.owner} · count every line. A difference is recounted by someone else.`}
      />
      <BlindCountScreen sheet={sheet} />
    </div>
  );
}

export default function Page(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

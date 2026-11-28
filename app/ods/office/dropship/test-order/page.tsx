// ODS T9 · Staging-only Dropship test order route in the ODS Back Office frame.
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { isStaging } from '@/lib/core/account';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import { TestOrderScreen } from '../_components/test-order-screen';

export const metadata = { title: 'Test order (staging) · Back office' };

async function Guarded() {
  if (!isStaging()) notFound();
  await requireDropshipV2Staff(true, '/office/dropship/test-order');
  const sb = await createClient();
  const { data } = await sb.rpc('list_dropship_merchants_staff');
  const merchants = (((data ?? {}) as { merchants?: { org_id: string; org_name: string; dropship_status: string }[] }).merchants ?? [])
    .map((m) => ({ id: m.org_id, name: m.org_name, status: m.dropship_status }));
  return <TestOrderScreen merchants={merchants} />;
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Guarded />
    </Suspense>
  );
}

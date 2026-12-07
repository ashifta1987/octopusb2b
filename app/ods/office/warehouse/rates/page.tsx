// ODS T9 · Warehouse OS Rates and quotes route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import Link from 'next/link';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { RatesScreen, type RateVersion } from '../_components/rates-screen';

export const metadata = { title: 'Rates and quotes · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/rates');
  const sb = await createClient();
  const [versions, plans, canRes] = await Promise.all([
    sb.rpc('wh_list_rate_versions'),
    sb.from('wh_rate_plans').select('code, name, description').order('sort'),
    sb.rpc('wh_can_manage_clients'),
  ]);
  if (versions.error) throw new Error(`Could not load rates: ${versions.error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-rates-page">
      <WhOdsHeader
        access={access}
        title="Rates and quotes"
        subtitle="What clients pay, by plan and warehouse. Every change needs a second person (an admin) to approve."
        actions={
          <Link
            href="/admin/pricing/rates/3PL"
            className="text-ods-small font-semibold text-ods-info underline"
            data-testid="typed-rate-versions-link"
          >
            Typed rate versions
          </Link>
        }
      />
      <RatesScreen
        versions={(versions.data ?? []) as RateVersion[]}
        plans={(plans.data ?? []) as { code: string; name: string; description: string | null }[]}
        warehouses={access.warehouses.filter((w) => w.status === 'active' || w.status === 'paused').map((w) => ({ code: w.code, name: w.name }))}
        canPropose={canRes.data === true}
        isAdmin={access.isAdmin}
        me={access.session.userId}
      />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content />
    </Suspense>
  );
}

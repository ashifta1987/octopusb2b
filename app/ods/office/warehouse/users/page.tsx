// ODS T9 · Warehouse OS Users and roles route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { UsersScreen, type Capability, type StaffRow } from '../_components/users-screen';

export const metadata = { title: 'Users and roles · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/users');
  const sb = await createClient();
  const [staffRes, capRes, canRes] = await Promise.all([
    sb.rpc('wh_list_staff', { p_warehouse: access.current?.code ?? null }),
    sb.from('wh_role_capabilities').select('role, action, label, sort').order('sort'),
    Promise.all(
      access.warehouses.map(async (w) => [w.code, (await sb.rpc('wh_can', { p_action: 'manage_staff', p_warehouse: w.code })).data === true] as const),
    ),
  ]);
  if (staffRes.error) throw new Error(`Could not load staff: ${staffRes.error.message}`);
  const manageable = canRes.filter(([, ok]) => ok).map(([code]) => code);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-users-page">
      <WhOdsHeader
        access={access}
        title="Users and roles"
        subtitle="Who works in each warehouse and what their role allows. Only warehouse admins add, suspend or restore people."
      />
      <UsersScreen
        rows={(staffRes.data ?? []) as StaffRow[]}
        capabilities={(capRes.data ?? []) as Capability[]}
        warehouses={access.warehouses.filter((w) => manageable.includes(w.code) && w.status !== 'closed' && w.status !== 'legacy')}
        manageable={manageable}
        me={access.session.userId}
        isCompanyAdmin={access.isAdmin}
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

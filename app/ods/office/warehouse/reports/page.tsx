// ODS T9 · Warehouse OS Reports route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { nowMs } from '@/components/admin/server';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { periodPreset, validYmd, type Report, type RetentionRow } from '@/lib/warehouse-w6';
import { WarehouseReportsView } from '../_components/reports-view';
import { WhOdsHeader } from '../_components/wh-header-ods';

export const metadata = { title: 'Reports · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; org?: string; preset?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/reports');
  const sp = await searchParams;
  const preset = periodPreset(sp.preset ?? 'this_month', nowMs());
  const from = validYmd(sp.from) ?? preset.from;
  const to = validYmd(sp.to) ?? preset.to;
  const org = /^[0-9a-f-]{36}$/i.test(sp.org ?? '') ? sp.org! : null;
  const sb = await createClient();
  const [rep, ret] = await Promise.all([
    sb.rpc('wh_report', { p_from: from, p_to: to, p_warehouse: access.current?.code ?? null, p_org: org }),
    sb.rpc('wh_retention_summary', { p_warehouse: access.current?.code ?? null }),
  ]);
  const badPeriod = Boolean(rep.error && /INVALID_PERIOD/.test(rep.error.message));
  if (rep.error && !badPeriod) throw new Error(`Could not load the report: ${rep.error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-reports-page">
      <WhOdsHeader
        access={access}
        title="Reports"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · orders shipped, handoff and dock-to-shelf times, exceptions — real records only.`}
      />
      <WarehouseReportsView
        report={rep.data as Report | null}
        retention={ret.error ? [] : (ret.data as RetentionRow[])}
        badPeriod={badPeriod}
        from={from}
        to={to}
        org={org}
      />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ from?: string; to?: string; org?: string; preset?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

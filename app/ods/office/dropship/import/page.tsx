// ODS T9 · /office/dropship/import (Import products, StaffImport.html). Replaces T8 re-export.
// Same guard (requireDropshipStaff(true)), same reads, same DropshipCsvImportClient.
import { Suspense } from 'react';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Skeleton } from '@octopus/ui/components/states';
import type { SourcingPickerRawParams } from '@/lib/dropship-sourcing-picker';
import { DropshipCsvImportClient } from '@/app/office/dropship/import/import-client';
import { loadDropshipImportPageData } from '@/app/office/dropship/import/load-import-data';

export const metadata = { title: 'Import products · Dropshipping · Back office' };

export default function OdsDropshipImportPage({
  searchParams,
}: {
  searchParams: Promise<SourcingPickerRawParams>;
}) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading import workspace…" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({
  searchParams,
}: {
  searchParams: Promise<SourcingPickerRawParams>;
}) {
  const data = await loadDropshipImportPageData(searchParams);

  return (
    <div className="grid min-w-0 gap-ods-gap">
      <KpiStrip
        variant="strip"
        label="Import workspace summary"
        items={[
          {
            label: 'Sourcing candidates',
            value: data.pagination.totalCount,
            hint: data.q ? `matching "${data.q}"` : undefined,
          },
          { label: 'Recent import jobs', value: data.recentJobs.length },
          { label: 'Max rows per CSV', value: '2,000' },
          { label: 'Default target status', value: 'Draft' },
        ]}
      />
      <DropshipCsvImportClient
        candidates={data.candidates}
        recentJobs={data.recentJobs}
        canSeeCosts={data.staff.canSeeCosts}
        sourcingQuery={data.q}
        sourcingPagination={data.pagination}
      />
    </div>
  );
}

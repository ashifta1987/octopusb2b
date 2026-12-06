import { Suspense } from 'react';
import type { SourcingPickerRawParams } from '@/lib/dropship-sourcing-picker';
import { DropshipCsvImportClient } from './import-client';
import { loadDropshipImportPageData } from './load-import-data';

export const metadata = { title: 'Import products · Dropshipping · Back office' };

export default function Page({
  searchParams,
}: {
  searchParams: Promise<SourcingPickerRawParams>;
}) {
  return (
    <Suspense fallback={<div className="card p-6 animate-pulse">Loading import workspace…</div>}>
      <CsvImportPage searchParams={searchParams} />
    </Suspense>
  );
}

async function CsvImportPage({
  searchParams,
}: {
  searchParams: Promise<SourcingPickerRawParams>;
}) {
  const data = await loadDropshipImportPageData(searchParams);

  return (
    <DropshipCsvImportClient
      candidates={data.candidates}
      recentJobs={data.recentJobs}
      canSeeCosts={data.staff.canSeeCosts}
      sourcingQuery={data.q}
      sourcingPagination={data.pagination}
    />
  );
}

// ODS T9 · /office/dropship/import (Import products, StaffImport.html). Replaces T8 re-export.
// Same guard (requireDropshipStaff(true)), same reads, same DropshipCsvImportClient.
import { Suspense } from 'react';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { SourcingCandidateOption } from '@/app/office/dropship/actions';
import { DropshipCsvImportClient, type ImportJobSummary } from '@/app/office/dropship/import/import-client';

export const metadata = { title: 'Import products · Dropshipping · Back office' };

export default function OdsDropshipImportPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading import workspace…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const staff = await requireDropshipStaff(true);
  const sb = await createClient();
  const [candsRes, jobsRes] = await Promise.all([
    staff.canSeeCosts ? sb.rpc('list_sourcing_candidates_for_dropship', { p_limit: 80 }) : Promise.resolve({ data: [] }),
    staff.canSeeCosts
      ? sb.from('dropship_import_jobs').select('id, job_code, source_type, file_name, status, total_rows, created_count, updated_count, unchanged_count, error_count, created_at').order('created_at', { ascending: false }).limit(15)
      : Promise.resolve({ data: [] }),
  ]);

  const candidates = ((candsRes.data ?? []) as SourcingCandidateOption[]).map((c) => ({
    ...c,
    unit_cost_cents: Number(c.unit_cost_cents ?? 0),
  }));

  const recentJobs: ImportJobSummary[] = (jobsRes.data ?? []).map((j) => ({
    id: String(j.id),
    job_code: String(j.job_code),
    source_type: String(j.source_type),
    file_name: j.file_name ? String(j.file_name) : null,
    status: String(j.status),
    total_rows: Number(j.total_rows ?? 0),
    created_count: Number(j.created_count ?? 0),
    updated_count: Number(j.updated_count ?? 0),
    unchanged_count: Number(j.unchanged_count ?? 0),
    error_count: Number(j.error_count ?? 0),
    created_at: String(j.created_at),
  }));

  return (
    <div className="grid min-w-0 gap-ods-gap">
      <KpiStrip
        variant="strip"
        label="Import workspace summary"
        items={[
          { label: 'Sourcing candidates', value: candidates.length },
          { label: 'Recent import jobs', value: recentJobs.length },
          { label: 'Max rows per CSV', value: '2,000' },
          { label: 'Default target status', value: 'Draft' },
        ]}
      />
      <DropshipCsvImportClient candidates={candidates} recentJobs={recentJobs} canSeeCosts={staff.canSeeCosts} />
    </div>
  );
}

import 'server-only';
import { requireDropshipStaff, type DropshipStaffAccess } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import {
  clampSourcingPickerPage,
  parseSourcingPickerParams,
  type SourcingPickerPagination,
  type SourcingPickerRawParams,
} from '@/lib/dropship-sourcing-picker';
import type { SourcingCandidateOption } from '../actions';
import type { ImportJobSummary } from './import-client';

type CandidatePageRow = SourcingCandidateOption & {
  total_count?: number | string | null;
};

export type DropshipImportPageData = {
  staff: DropshipStaffAccess;
  candidates: SourcingCandidateOption[];
  recentJobs: ImportJobSummary[];
  q: string;
  pagination: SourcingPickerPagination;
};

function mapCandidate(c: CandidatePageRow): SourcingCandidateOption {
  return {
    supplier_product_id: String(c.supplier_product_id),
    sourcing_product_id: String(c.sourcing_product_id),
    sourcing_item_id: String(c.sourcing_item_id),
    sourcing_sku: c.sourcing_sku ? String(c.sourcing_sku) : null,
    sourcing_title: String(c.sourcing_title ?? ''),
    supplier_id: String(c.supplier_id),
    supplier_code: c.supplier_code ? String(c.supplier_code) : null,
    supplier_name: String(c.supplier_name ?? ''),
    supplier_verified: Boolean(c.supplier_verified),
    unit_cost_cents: Number(c.unit_cost_cents ?? 0),
    rfq_id: c.rfq_id ? String(c.rfq_id) : null,
    rfq_code: c.rfq_code ? String(c.rfq_code) : null,
    for_org_id: c.for_org_id ? String(c.for_org_id) : null,
    for_org_name: c.for_org_name ? String(c.for_org_name) : null,
    existing_dropship_product_id: c.existing_dropship_product_id ? String(c.existing_dropship_product_id) : null,
    existing_dropship_model_no: c.existing_dropship_model_no ? String(c.existing_dropship_model_no) : null,
  };
}

/** Shared server data loader for both classic and ODS /office/dropship/import pages. */
export async function loadDropshipImportPageData(
  searchParams: Promise<SourcingPickerRawParams>,
): Promise<DropshipImportPageData> {
  const staff = await requireDropshipStaff(true);
  const sp = await searchParams;
  const parsed = parseSourcingPickerParams(sp);
  const sb = await createClient();

  const [candsRes, jobsRes] = await Promise.all([
    staff.canSeeCosts
      ? sb.rpc('list_sourcing_candidates_for_dropship_page', {
          p_q: parsed.q || null,
          p_limit: parsed.pageSize,
          p_offset: parsed.offset,
        })
      : Promise.resolve({ data: [], error: null }),
    staff.canSeeCosts
      ? sb
          .from('dropship_import_jobs')
          .select(
            'id, job_code, source_type, file_name, status, total_rows, created_count, updated_count, unchanged_count, error_count, created_at',
          )
          .order('created_at', { ascending: false })
          .limit(15)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (candsRes.error) {
    throw new Error(`Failed to load Sourcing candidates: ${candsRes.error.message}`);
  }

  let rawRows = (candsRes.data ?? []) as CandidatePageRow[];
  let totalCount = rawRows.length > 0 ? Number(rawRows[0].total_count ?? rawRows.length) : 0;
  let actualPage = parsed.page;

  // Out-of-range page (e.g. stale ?page=9): read total_count on page 1 and clamp to last valid page.
  if (staff.canSeeCosts && parsed.page > 1 && rawRows.length === 0) {
    const probe = await sb.rpc('list_sourcing_candidates_for_dropship_page', {
      p_q: parsed.q || null,
      p_limit: 1,
      p_offset: 0,
    });
    if (probe.error) {
      throw new Error(`Failed to load Sourcing candidates: ${probe.error.message}`);
    }
    const probeRows = (probe.data ?? []) as CandidatePageRow[];
    totalCount = probeRows.length > 0 ? Number(probeRows[0].total_count ?? 0) : 0;
    const clamped = clampSourcingPickerPage(parsed.page, totalCount, parsed.pageSize);
    actualPage = clamped.page;
    if (totalCount > 0) {
      const clampedRes = await sb.rpc('list_sourcing_candidates_for_dropship_page', {
        p_q: parsed.q || null,
        p_limit: clamped.pageSize,
        p_offset: clamped.offset,
      });
      if (clampedRes.error) {
        throw new Error(`Failed to load Sourcing candidates: ${clampedRes.error.message}`);
      }
      rawRows = (clampedRes.data ?? []) as CandidatePageRow[];
      totalCount = rawRows.length > 0 ? Number(rawRows[0].total_count ?? totalCount) : totalCount;
    }
  }

  const pagination = clampSourcingPickerPage(actualPage, totalCount, parsed.pageSize);
  const candidates = rawRows.map(mapCandidate);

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

  return {
    staff,
    candidates,
    recentJobs,
    q: parsed.q,
    pagination,
  };
}

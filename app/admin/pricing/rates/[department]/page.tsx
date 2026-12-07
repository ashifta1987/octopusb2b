import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import {
  getRateTablesForDepartment,
  normalizeRateDepartment,
  resolveRateTableSchema,
  type GovernedRateTableSchema,
} from '@/lib/pricing/rate-forms';
import type { GovernedTableMeta, VersionRecord } from '@/lib/pricing/versions';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import {
  DepartmentRatesClient,
  type PurchasingCommissionTierRow,
  type ServiceRateTierRow,
} from '@/components/pricing/department-rates-client';

export const metadata = { title: 'Department Rate Forms' };

type Params = Promise<{ department: string }>;
type SP = Promise<{ table?: string; id?: string }>;

async function DepartmentRatesContent({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { department: rawDept } = await params;
  const dept = normalizeRateDepartment(rawDept);
  if (!dept) notFound();

  const { session, caps } = await requirePricingStaff('view', `/admin/pricing/rates/${dept}`);
  const sp = await searchParams;
  const sb = await createClient();

  const { data: tablesData, error: tablesErr } = await sb
    .from('pricing_governed_tables')
    .select('table_name, scope_column, status_column, version_column, published_column, impact_domain, created_at')
    .order('table_name');
  if (tablesErr) throw new Error(`Could not load governed tables: ${tablesErr.message}`);

  const governedTables = (tablesData ?? []) as GovernedTableMeta[];
  const baseSchemas = getRateTablesForDepartment(dept);

  const versionsByTable: Record<string, VersionRecord[]> = {};
  const schemas: GovernedRateTableSchema[] = [];

  const listResults = await Promise.all(
    baseSchemas.map(async (bs) => {
      const { data, error } = await sb.rpc('pricing_list_versions', {
        p_table: bs.tableName,
        p_scope_key: null,
        p_status: null,
      });
      return {
        tableName: bs.tableName,
        rows: error || !Array.isArray(data) ? ([] as VersionRecord[]) : (data as VersionRecord[]),
      };
    }),
  );

  for (const res of listResults) {
    versionsByTable[res.tableName] = res.rows;
    const resolved = resolveRateTableSchema(res.tableName, governedTables, res.rows);
    if (resolved) schemas.push(resolved);
  }

  if (!schemas.length) notFound();

  const initialTable =
    sp.table && schemas.some((s) => s.tableName === sp.table)
      ? sp.table
      : schemas[0]!.tableName;
  const initialVersionId = typeof sp.id === 'string' && sp.id.trim() ? sp.id.trim() : null;

  // Load tiers for tiered tables in this department
  const serviceTiersByVersion: Record<string, ServiceRateTierRow[]> = {};
  const commissionTiersByVersion: Record<string, PurchasingCommissionTierRow[]> = {};

  if (schemas.some((s) => s.tierTable === 'service_rate_tiers')) {
    const srvIds = (versionsByTable.service_rate_versions ?? []).map((v) => v.id);
    if (srvIds.length) {
      const { data: stRows } = await sb
        .from('service_rate_tiers')
        .select('id, rate_version_id, tier_order, min_qty, max_qty, amount_minor, rate_bp, currency')
        .in('rate_version_id', srvIds)
        .order('tier_order');
      for (const t of (stRows ?? []) as ServiceRateTierRow[]) {
        (serviceTiersByVersion[t.rate_version_id] ||= []).push(t);
      }
    }
  }

  if (schemas.some((s) => s.tierTable === 'purchasing_commission_tiers')) {
    const pcIds = (versionsByTable.purchasing_commission_versions ?? []).map((v) => v.id);
    if (pcIds.length) {
      const { data: ctRows } = await sb
        .from('purchasing_commission_tiers')
        .select('id, rate_version_id, tier_order, min_order_value_minor, max_order_value_minor, amount_minor, rate_bp, floor_amount_minor, currency')
        .in('rate_version_id', pcIds)
        .order('tier_order');
      for (const t of (ctRows ?? []) as PurchasingCommissionTierRow[]) {
        (commissionTiersByVersion[t.rate_version_id] ||= []).push(t);
      }
    }
  }

  const allRows = Object.values(versionsByTable).flat();
  const actorIds = [
    ...new Set(
      allRows
        .flatMap((v) => [v.proposed_by, v.approved_by, v.submitted_by])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];
  const { data: profs } = actorIds.length
    ? await sb.from('profiles').select('id, full_name').in('id', actorIds)
    : { data: [] };
  const actorNames: Record<string, string> = {};
  for (const p of profs ?? []) {
    actorNames[String(p.id)] = String(p.full_name ?? 'Staff');
  }

  return (
    <>
      <PageHeader
        title={`Department Rate Forms · ${dept}`}
        subtitle="Typed governed rate forms, missing-rate checks, status chips, bulk draft import, and tier brackets."
      />
      <PricingSubNav current="rates" />
      <DepartmentRatesClient
        key={`${dept}:${initialTable}`}
        department={dept}
        schemas={schemas}
        versionsByTable={versionsByTable}
        serviceTiersByVersion={serviceTiersByVersion}
        commissionTiersByVersion={commissionTiersByVersion}
        actorNames={actorNames}
        initialTable={initialTable}
        initialVersionId={initialVersionId}
        meId={session.userId}
        isAdmin={session.isAdmin}
        canPropose={caps.canPropose}
      />
    </>
  );
}

export default function DepartmentRatesPage(props: { params: Params; searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Department Rate Forms…</div>}>
      <DepartmentRatesContent {...props} />
    </Suspense>
  );
}

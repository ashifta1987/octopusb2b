import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import type { GovernedTableMeta, VersionRecord } from '@/lib/pricing/versions';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import { VersionsClient, type VersionRowWithTable } from '@/components/pricing/versions-client';

export const metadata = { title: 'Pricing Versions & Governance' };

type SP = Promise<{ table?: string; id?: string }>;

async function VersionsContent({ searchParams }: { searchParams: SP }) {
  const { session, caps } = await requirePricingStaff('view', '/admin/pricing/versions');
  const sp = await searchParams;

  const sb = await createClient();
  const { data: tablesData, error: tablesErr } = await sb
    .from('pricing_governed_tables')
    .select('table_name, scope_column, status_column, version_column, published_column, impact_domain, created_at')
    .order('table_name');

  if (tablesErr) throw new Error(`Could not load governed tables: ${tablesErr.message}`);

  const governedTables = (tablesData ?? []) as GovernedTableMeta[];

  const reqTable = String(sp.table ?? '').trim();
  const initialTable = governedTables.some((t) => t.table_name === reqTable) ? reqTable : 'all';
  const initialVersionId = typeof sp.id === 'string' && sp.id.trim() ? sp.id.trim() : null;

  const tablesToLoad = initialTable !== 'all'
    ? governedTables.filter((t) => t.table_name === initialTable)
    : governedTables;

  // Query in batches of 6 to avoid saturating the Supabase connection pool across 26+ governed tables.
  const versionResults: { table: string; rows: VersionRecord[] }[] = [];
  for (let i = 0; i < tablesToLoad.length; i += 6) {
    const chunk = tablesToLoad.slice(i, i + 6);
    const batch = await Promise.all(
      chunk.map(async (gt) => {
        const { data, error } = await sb.rpc('pricing_list_versions', {
          p_table: gt.table_name,
          p_scope_key: null,
          p_status: null,
        });
        if (error) return { table: gt.table_name, rows: [] as VersionRecord[] };
        return { table: gt.table_name, rows: (Array.isArray(data) ? data : []) as VersionRecord[] };
      }),
    );
    versionResults.push(...batch);
  }

  const versions: VersionRowWithTable[] = versionResults.flatMap((res) =>
    res.rows.map((r) => ({ ...r, table_name: res.table })),
  );

  const actorIds = [
    ...new Set(
      versions
        .flatMap((v) => [v.proposed_by, v.approved_by, v.submitted_by, v.published_by])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];

  const { data: profs } = actorIds.length
    ? await sb.from('profiles').select('id, full_name').in('id', actorIds)
    : { data: [] };
  const actorNames: Record<string, string> = {};
  for (const p of profs ?? []) {
    actorNames[p.id as string] = String(p.full_name ?? 'Staff');
  }

  return (
    <>
      <PageHeader
        title="Pricing Version Governance"
        subtitle="Generic draft, submission, two-person approval, timezone scheduling, diff, impact, rollback, and sanitised CSV export across governed tables."
      />
      <PricingSubNav current="versions" />
      <VersionsClient
        governedTables={governedTables}
        versions={versions}
        actorNames={actorNames}
        initialTable={initialTable}
        initialVersionId={initialVersionId}
        meId={session.userId}
        isAdmin={session.isAdmin}
        canPropose={caps.canPropose}
        canApprove={caps.canApprove}
        canPublish={caps.canPublish}
        canExport={caps.canExport}
      />
    </>
  );
}

export default function PricingVersionsPage(props: { searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Pricing Versions…</div>}>
      <VersionsContent {...props} />
    </Suspense>
  );
}

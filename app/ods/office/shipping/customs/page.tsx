// ODS T9 · /office/shipping/customs (moved from /office/dropship/compliance) (Duty, tax and customs, StaffCompliance + StaffDutyEntries). Replaces T8 re-export.
// Same guard (requireFeesRatesDutyStaff), same reads (list_duty_rate_versions, duty_rate_entries, list_customs_policy, dropship_data_completeness).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireFeesRatesDutyStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { CustomsPolicy, DataCompleteness, DutyEntry, DutyVersion } from '@/app/office/shipping/customs/compliance-client';
import { ComplianceScreen } from '@/app/ods/office/dropship/_components/compliance-screen';

export const metadata = { title: 'Duty, tax and customs · Back office' };

export default function OdsDropshipCompliancePage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading duty and customs rules…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireFeesRatesDutyStaff('/office/shipping/customs');
  const sb = await createClient();
  const vRes = await sb.rpc('list_duty_rate_versions');
  if (vRes.error) throw new Error(`Could not load duty versions: ${vRes.error.message}`);
  const versions = (vRes.data ?? []) as DutyVersion[];
  const ids = versions.filter((v) => v.status === 'active' || v.status === 'draft').map((v) => v.id);
  const eRes = ids.length
    ? await sb
        .from('duty_rate_entries')
        .select('id, version_id, country, hs_prefix, duty_bp, tax_bp, de_minimis_cents, de_minimis_applies_to, source, status, edited_by')
        .in('version_id', ids)
        .order('country')
        .order('hs_prefix', { nullsFirst: true })
    : { data: [], error: null };
  if (eRes.error) throw new Error(`Could not load duty entries: ${eRes.error.message}`);
  const entries = ((eRes.data ?? []) as DutyEntry[]).map((e) => ({ ...e, de_minimis_cents: Number(e.de_minimis_cents) }));
  const [pRes, cRes] = await Promise.all([sb.rpc('list_customs_policy'), sb.rpc('dropship_data_completeness')]);
  if (pRes.error) throw new Error(`Could not load the customs value policy: ${pRes.error.message}`);
  const policies = (pRes.data ?? []) as CustomsPolicy[];
  const completeness = (cRes.error ? null : cRes.data) as DataCompleteness;

  return (
    <ComplianceScreen
      versions={versions}
      entries={entries}
      policies={policies}
      completeness={completeness}
      access={{
        userId: access.session.userId,
        canEdit: access.canEditDuty,
        canPublish: access.canPublishDuty,
        readOnly: access.readOnly,
      }}
    />
  );
}

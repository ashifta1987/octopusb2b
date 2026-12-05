// ODS T9 · /office/warehouse/fees (moved from /office/dropship/fees) (Fees and plans + shipping markup, StaffFees.html). Replaces T8 re-export.
// Same guard (requireFeesRatesDutyStaff), same RPCs (list_fee_versions, ds16_markup_page).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireFeesRatesDutyStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { FeeVersion } from '@/app/office/warehouse/fees/fees-client';
import type { MarkupPage } from '@/app/office/warehouse/fees/markup-card';
import { FeesScreen } from '@/app/ods/office/dropship/_components/fees-screen';

export const metadata = { title: 'Fees and plans · Back office' };

const num = (v: unknown) => (v == null ? null : Number(v));

export default function OdsDropshipFeesPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading fees and plans…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireFeesRatesDutyStaff('/office/warehouse/fees');
  const sb = await createClient();
  const [feesRes, markupRes, othersRes] = await Promise.all([sb.rpc('list_fee_versions'), sb.rpc('ds16_markup_page'), sb.rpc('fee_other_approvers')]);
  if (feesRes.error) throw new Error(`Could not load fee versions: ${feesRes.error.message}`);
  if (markupRes.error) throw new Error(`Could not load the shipping markup: ${markupRes.error.message}`);

  const markupRaw = markupRes.data as MarkupPage;
  const markup: MarkupPage = { ...markupRaw, pct: markupRaw.pct == null ? null : Number(markupRaw.pct) };
  const fees = ((feesRes.data ?? []) as FeeVersion[]).map((f) => ({
    ...f,
    pick_pack_first_cents: Number(f.pick_pack_first_cents),
    pick_pack_extra_cents: Number(f.pick_pack_extra_cents),
    packaging_cents: Number(f.packaging_cents),
    storage_per_cbm_day_cents: Number(f.storage_per_cbm_day_cents),
    return_handling_cents: Number(f.return_handling_cents),
    branded_packaging_cents: num(f.branded_packaging_cents),
    weigh_tolerance_pct: num(f.weigh_tolerance_pct),
  }));

  return (
    <FeesScreen
      fees={fees}
      markup={markup}
      access={{
        userId: access.session.userId,
        canProposeFee: access.canProposeFee,
        canApproveFee: access.canApproveFee,
        readOnly: access.readOnly,
        isOwner: access.session.isAdmin,
        otherApprovers: othersRes.error ? null : Number(othersRes.data),
      }}
    />
  );
}

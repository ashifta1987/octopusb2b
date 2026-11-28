// ODS T9 · /office/dropship/requests (Product requests & landed quote, StaffRequests.html). Replaces T8 re-export.
// Same guard (requireDropshipV2Staff), same reads (list_dropship_product_requests, list_fee_versions, suppliers:view).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { can } from '@/lib/auth';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { StaffDropshipRequest } from '@/app/office/dropship/requests/requests-staff-client';
import { RequestsScreen } from '../_components/requests-screen';

export const metadata = { title: 'Product requests · Back office' };

export default function OdsDropshipRequestsPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading product requests…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireDropshipV2Staff(false, '/office/dropship/requests');
  const sb = await createClient();
  const { data, error } = await sb.rpc('list_dropship_product_requests', { p_status: null });
  if (error) throw new Error(`Could not load product requests: ${error.message}`);
  const rows = ((data ?? []) as StaffDropshipRequest[]).map((r) => ({
    ...r,
    quoted_landed_cents: r.quoted_landed_cents == null ? null : Number(r.quoted_landed_cents),
    target_landed_cents: r.target_landed_cents == null ? null : Number(r.target_landed_cents),
  }));
  const fee = await sb.rpc('list_fee_versions');
  const activeFee = ((fee.data ?? []) as { status: string; pick_pack_first_cents: number }[]).find((f) => f.status === 'active');
  const processingCents = activeFee ? Number(activeFee.pick_pack_first_cents) : null;
  const canSeeSourcing = access.session.isAdmin || can(access.session, 'suppliers', 'view');

  return (
    <RequestsScreen
      rows={rows}
      canEdit={access.canEdit}
      canSeeSourcing={canSeeSourcing}
      processingCents={processingCents}
    />
  );
}

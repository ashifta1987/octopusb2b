// ODS T9 · /office/dropship/merchants (Merchants & access requests, StaffMerchants.html). Replaces T8 re-export.
// Same guard (requireDropshipV2Staff), same RPC (list_dropship_merchants_staff), same !isSupportOnly gate.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { StaffAccessRequestItem, StaffMerchantItem } from '@/app/office/dropship/merchants/merchants-client';
import { MerchantsScreen } from '../_components/merchants-screen';

export const metadata = { title: 'Merchants · Back office' };

export default function OdsDropshipMerchantsPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading dropship merchants…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireDropshipV2Staff(false, '/office/dropship/merchants');
  const sb = await createClient();
  const { data, error } = await sb.rpc('list_dropship_merchants_staff');
  if (error) throw new Error(`Could not load dropship merchants: ${error.message}`);

  const payload = (data ?? {}) as {
    access_requests?: StaffAccessRequestItem[];
    merchants?: StaffMerchantItem[];
    can_edit?: boolean;
    can_propose_wallet_adjustment?: boolean;
  };

  return (
    <MerchantsScreen
      requests={payload.access_requests ?? []}
      merchants={payload.merchants ?? []}
      canEdit={Boolean(payload.can_edit ?? access.canEdit)}
      canProposeWalletAdjustment={Boolean(payload.can_propose_wallet_adjustment && !access.isSupportOnly)}
    />
  );
}

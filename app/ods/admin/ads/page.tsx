// ODS T9 · Website › Advertising (replaces the T8 re-export of app/admin/ads/page). Same guard (requireStaff('ads','view')),
// same permissions (ads:edit moderates and edits slots; Admin switches ads on/off), same reads and actions.
import { Suspense } from 'react';
import { requireStaff, can } from '@/lib/auth';
import { nowMs } from '@/components/admin/server';
import { AdsScreen } from './_components/ads-screen';
import { loadAds } from './_lib/data';
import { getCurrencyContext } from '@/lib/currency';
import { StaffCalculatorEmbed } from '@/components/pricing/staff-calculator-embed';

export const metadata = { title: 'Advertising' };

async function Content() {
  const s = await requireStaff('ads', 'view', '/admin/ads');
  const [data, cx] = await Promise.all([loadAds(nowMs()), getCurrencyContext()]);
  return (
    <div className="grid min-w-0 gap-4">
      <AdsScreen data={data} perms={{ isAdmin: s.isAdmin, edit: can(s, 'ads', 'edit') }} />
      <StaffCalculatorEmbed
        code="J"
        title="Estimate — Ad budget & shared finance simulator"
        initialInputs={{
          mode: 'ad_budget',
          placement_code: data.slots[0]?.code ?? '',
          currency: cx.currency,
        }}
      />
    </div>
  );
}

export default function AdsAdminPage() {
  return (
    <Suspense fallback={<AdsScreen data={null} perms={{ isAdmin: false, edit: false }} loading />}>
      <Content />
    </Suspense>
  );
}

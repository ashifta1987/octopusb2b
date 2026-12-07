// ODS T9 · /office/shipping/rates (moved from /office/dropship/rates) (Shipping rates, StaffRateCards.html). Replaces T8 re-export.
// Same guard (requireFeesRatesDutyStaff + !canReadRates redirect('/forbidden')), same RPCs (list_shipping_rate_cards, list_rate_card_imports).
import { Suspense } from 'react';
import { RouteCoverageCard } from '@/components/backoffice/route-coverage-card';
import { redirect } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { requireFeesRatesDutyStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import type { RateCard, RateImport } from '@/app/office/shipping/rates/rates-client';
import { RatesScreen } from '@/app/ods/office/dropship/_components/rates-screen';
import { StaffCalculatorEmbed } from '@/components/pricing/staff-calculator-embed';

export const metadata = { title: 'Shipping rates · Back office' };

const num = (v: unknown) => (v == null ? null : Number(v));

export default function OdsDropshipRatesPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading shipping rates…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireFeesRatesDutyStaff('/office/shipping/rates');
  if (!access.canReadRates) redirect('/forbidden');
  const sb = await createClient();
  const [cardsRes, importsRes] = await Promise.all([
    sb.rpc('list_shipping_rate_cards', { p_include_inactive: true }),
    sb.rpc('list_rate_card_imports'),
  ]);
  if (cardsRes.error) throw new Error(`Could not load rate cards: ${cardsRes.error.message}`);
  if (importsRes.error) throw new Error(`Could not load price-list imports: ${importsRes.error.message}`);

  const cards = ((cardsRes.data ?? []) as RateCard[]).map((r) => ({
    ...r,
    base_cents: Number(r.base_cents),
    per_100g_cents: Number(r.per_100g_cents),
    volumetric_divisor: Number(r.volumetric_divisor),
    remote_area_fee_cents: num(r.remote_area_fee_cents),
    used_count: Number(r.used_count),
  }));
  const imports = (importsRes.data ?? []) as RateImport[];

  return (
    <div className="grid min-w-0 gap-4">
      <RatesScreen
        cards={cards}
        imports={imports}
        access={{ userId: access.session.userId, canEditRates: access.canEditRates }}
      />
      <StaffCalculatorEmbed
        code="I"
        title="Estimate — Shipping & freight rate quote"
        initialInputs={{
          division_code: 'SHIP',
          method: 'standard',
          freight_mode: 'parcel',
          country: 'US',
          currency: 'USD',
        }}
      />
      <RouteCoverageCard />
    </div>
  );
}

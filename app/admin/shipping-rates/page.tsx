import { requireStaffOrManager } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { Card, PageHeader, EmptyState, Notice, StatusBadge, Stat, Table } from '@/components/ui';
import { Field } from '@/components/admin/ui';
import { usd, money, fmtDate } from '@/lib/format';

export const metadata = { title: 'Shipping rates' };
export const dynamic = 'force-dynamic';

type Quote = {
  rate_card_id: string; carrier_code: string; carrier_name: string | null; carrier_service_code: string;
  method: string; version: number; volumetric_divisor: number; box_weight_g: number | null;
  billed_weight_g: number; max_weight_g: number; over_max: boolean; price_cents: number;
  fuel_surcharge_bp: number; remote_area_fee_may_apply: boolean; days_min: number; days_max: number;
};
type CardRow = {
  id: string; carrier_name: string | null; carrier_code: string; method: string; country: string;
  service_label: string | null; base_cents: number; per_100g_cents: number; step_g: number;
  days_min: number; days_max: number; allows_battery: boolean; active: boolean;
  effective_from: string; used_count: number;
};

const METHODS = ['', 'economy', 'standard', 'express'];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const numOr = (v: string, fallback: number) => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Admin → Shipping rates: price a parcel against the loaded rate cards.
 *
 * Staff had no way to answer "what would this cost to send?" without placing
 * an order or reading the table by hand, and no way to see which lanes are
 * actually loaded. Both come from the RPCs that already carry the
 * authorisation rules — `test_rate_card_quote` applies the same billed-weight
 * and volumetric arithmetic the live quote uses, so what is shown here is
 * what a customer would be charged, not a second implementation of it.
 *
 * Everything is in US dollars, the platform currency. The CNY line underneath
 * is a convenience at the approved rate, never a second price.
 */
export default async function ShippingRatesPage({
  searchParams,
}: {
  searchParams: Promise<{ [k: string]: string | string[] | undefined }>;
}) {
  await requireStaffOrManager('/admin/shipping-rates', ['finance', 'view'], ['orders', 'edit'], ['warehouse', 'view']);
  const sp = await searchParams;
  const sb = await createClient();

  const country = one(sp.country).toUpperCase().slice(0, 2);
  const method = METHODS.includes(one(sp.method)) ? one(sp.method) : '';
  const weightG = Math.round(numOr(one(sp.weight) || '500', 500));
  const L = one(sp.l) ? numOr(one(sp.l), 0) : 0;
  const W = one(sp.w) ? numOr(one(sp.w), 0) : 0;
  const H = one(sp.h) ? numOr(one(sp.h), 0) : 0;
  const asked = /^[A-Z]{2}$/.test(country);

  const [quotes, cards, fx] = await Promise.all([
    asked
      ? sb.rpc('test_rate_card_quote', {
          p_country: country, p_method: method || null, p_weight_g: weightG,
          p_length_cm: L || null, p_width_cm: W || null, p_height_cm: H || null,
        })
      : Promise.resolve({ data: null, error: null }),
    sb.rpc('list_shipping_rate_cards', { p_include_inactive: false }),
    sb.from('fx_rates').select('rate, effective_from, source').eq('source', 'manual')
      .lte('effective_from', new Date().toISOString())
      .order('effective_from', { ascending: false }).limit(1),
  ]);

  const rows = (quotes.data ?? []) as Quote[];
  const all = (cards.data ?? []) as CardRow[];
  const rate = Number(fx.data?.[0]?.rate ?? 0) || null;
  const countries = [...new Set(all.map((c) => c.country))].sort();
  const cheapest = rows.length ? rows.reduce((a, b) => (b.price_cents < a.price_cents ? b : a)) : null;

  return (
    <>
      <PageHeader
        title="Shipping rates"
        subtitle="Price a parcel against the rate cards that are live right now, and see which lanes are loaded. Prices are what a customer would be charged, in US dollars."
      />

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4 mb-6">
        <Stat label="Live rate cards" value={all.length} hint={all.length ? 'active lanes' : 'none loaded yet'} />
        <Stat label="Countries covered" value={countries.length} hint={countries.join(', ') || '—'} />
        <Stat label="Carriers" value={[...new Set(all.map((c) => c.carrier_name ?? c.carrier_code))].join(', ') || '—'} />
        <Stat label="Approved FX" value={rate ? <span className="mono">{rate}</span> : '—'} hint="CNY per USD · set on Currency" />
      </div>

      {all.length === 0 && (
        <div className="mb-6">
          <Notice tone="amber">
            No rate cards are loaded, so nothing can be priced. Import a carrier rate card first — until then every
            destination will quote as unavailable to customers.
          </Notice>
        </div>
      )}

      <Card title="Price a parcel" className="mb-6">
        {/* A GET form: the query lives in the URL, so a result can be shared or bookmarked. */}
        <form className="px-6 pb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-6 items-end">
          <Field label="Country" htmlFor="rc-country" hint="Two-letter code">
            <input id="rc-country" name="country" className="input mono uppercase" maxLength={2} required
              defaultValue={country} placeholder="AE" list="rc-countries" />
            <datalist id="rc-countries">
              {countries.map((c) => <option key={c} value={c} />)}
            </datalist>
          </Field>
          <Field label="Service" htmlFor="rc-method" hint="Any, if left blank">
            <select id="rc-method" name="method" className="input" defaultValue={method}>
              <option value="">Any</option>
              {METHODS.filter(Boolean).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Field label="Weight (g)" htmlFor="rc-weight">
            <input id="rc-weight" name="weight" className="input mono" inputMode="numeric" defaultValue={weightG} />
          </Field>
          <Field label="Length (cm)" htmlFor="rc-l" hint="Optional">
            <input id="rc-l" name="l" className="input mono" inputMode="decimal" defaultValue={L || ''} />
          </Field>
          <Field label="Width (cm)" htmlFor="rc-w" hint="Optional">
            <input id="rc-w" name="w" className="input mono" inputMode="decimal" defaultValue={W || ''} />
          </Field>
          <Field label="Height (cm)" htmlFor="rc-h" hint="Optional">
            <input id="rc-h" name="h" className="input mono" inputMode="decimal" defaultValue={H || ''} />
          </Field>
          <div className="sm:col-span-2 lg:col-span-6">
            <button type="submit" className="btn btn-primary">Price it</button>
            <span className="ml-3 text-sm text-muted">
              Give all three dimensions to include volumetric weight; leave them blank to price on actual weight alone.
            </span>
          </div>
        </form>
      </Card>

      {asked && (
        <Card
          title={`${country} · ${weightG} g${method ? ` · ${method}` : ''}`}
          className="mb-6"
          action={cheapest ? <span className="text-xs text-muted">Cheapest: {usd(cheapest.price_cents)}</span> : undefined}
        >
          {quotes.error ? (
            <div className="px-6 pb-6">
              <Notice tone="red">This could not be priced: {quotes.error.message}</Notice>
            </div>
          ) : (
            <Table
              head={['Carrier', 'Service', 'Billed weight', 'Price (USD)', 'Also (CNY)', 'Transit', 'Notes']}
              empty={
                <EmptyState
                  title="No rate covers this"
                  body={`No active rate card matches ${country}${method ? ` on ${method}` : ''} at ${weightG} g. Either the lane is not loaded, or the parcel is over the card's maximum weight.`}
                />
              }
            >
              {rows.map((r) => (
                <tr key={r.rate_card_id} className={r.over_max ? 'opacity-60' : undefined}>
                  <td className="td font-semibold">{r.carrier_name ?? r.carrier_code}</td>
                  <td className="td text-sm">
                    <span className="capitalize">{r.method}</span>
                    <div className="text-muted mono text-xs">{r.carrier_service_code}</div>
                  </td>
                  <td className="td mono text-sm">
                    {r.billed_weight_g} g
                    {r.box_weight_g != null && r.box_weight_g > 0 && (
                      <div className="text-muted text-xs">volumetric {r.box_weight_g} g · ÷{Number(r.volumetric_divisor)}</div>
                    )}
                  </td>
                  <td className="td mono font-semibold">{usd(r.price_cents)}</td>
                  <td className="td mono text-sm text-muted">
                    {rate ? money(Math.round(r.price_cents * rate), 'CNY') : '—'}
                  </td>
                  <td className="td text-sm whitespace-nowrap">{r.days_min} to {r.days_max} days</td>
                  <td className="td text-xs">
                    {r.over_max && <div><StatusBadge status="over" label={`Over the ${r.max_weight_g} g limit`} tone="red" /></div>}
                    {r.fuel_surcharge_bp > 0 && <div className="text-muted">Fuel {(r.fuel_surcharge_bp / 100).toFixed(2)}% included</div>}
                    {r.remote_area_fee_may_apply && <div className="text-muted">Remote-area fee may apply on some postcodes</div>}
                    <div className="text-muted">Card v{r.version}</div>
                  </td>
                </tr>
              ))}
            </Table>
          )}
          <p className="px-6 py-3 text-xs text-muted">
            Priced by <span className="mono">test_rate_card_quote</span>, the same billed-weight and volumetric
            arithmetic the live customer quote uses. The CNY column is a convenience at the approved rate, not a
            second price.
          </p>
        </Card>
      )}

      <Card title="Live rate cards" action={<span className="text-xs text-muted">Active only · newest first</span>}>
        <Table
          head={['Country', 'Carrier', 'Service', 'Base', 'Per 100 g', 'Transit', 'Battery', 'In use', 'Effective']}
          empty={<EmptyState title="No rate cards loaded" body="Import a carrier rate card to start quoting." />}
        >
          {all.map((c) => (
            <tr key={c.id}>
              <td className="td mono font-semibold">{c.country}</td>
              <td className="td text-sm">{c.carrier_name ?? c.carrier_code}</td>
              <td className="td text-sm">
                <span className="capitalize">{c.method}</span>
                {c.service_label && <div className="text-muted text-xs max-w-[240px]">{c.service_label}</div>}
              </td>
              <td className="td mono">{usd(c.base_cents)}</td>
              <td className="td mono">{usd(c.per_100g_cents)}<span className="text-muted text-xs"> / {c.step_g} g</span></td>
              <td className="td text-sm whitespace-nowrap">{c.days_min} to {c.days_max} days</td>
              <td className="td text-sm">{c.allows_battery ? 'Yes' : 'No'}</td>
              <td className="td text-sm">{c.used_count}</td>
              <td className="td text-sm whitespace-nowrap">{fmtDate(c.effective_from, true)}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

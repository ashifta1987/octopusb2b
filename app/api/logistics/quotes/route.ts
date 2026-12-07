import { NextResponse } from 'next/server';
import { z } from 'zod';
import { can, getSession } from '@/lib/auth';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getLogisticsQuotes, LIVE_TIMEOUT_SETTING, rateCardsVia, type QuoteAccount, type QuoteService } from '@/lib/logistics/quotes';

/**
 * POST /api/logistics/quotes — freight options for a parcel: live carrier prices where the carrier offers them, rate cards
 * otherwise (each option says which). STAFF ONLY (signed in with 2FA, and allowed to see shipping costs): these are the
 * carrier's prices to Octopus, never shown to customers as they are.
 */
const body = z.object({
  country: z.string().trim().regex(/^[A-Za-z]{2}$/, 'Use the two-letter destination country code.'),
  weightG: z.number().int().min(1).max(1_000_000),
  postcode: z.string().trim().max(20).nullish(),
  lengthCm: z.number().positive().max(1000).nullish(),
  widthCm: z.number().positive().max(1000).nullish(),
  heightCm: z.number().positive().max(1000).nullish(),
  battery: z.boolean().optional(),
  liquid: z.boolean().optional(),
  magnet: z.boolean().optional(),
  warehouse: z.string().trim().max(20).nullish(),
});

export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ ok: false, error: 'Not signed in' }, { status: 401 });
  if (!s.isStaff || s.aal !== 'aal2') return NextResponse.json({ ok: false, error: 'Staff only.' }, { status: 403 });
  if (!(can(s, 'orders', 'edit') || can(s, 'warehouse', 'view') || can(s, 'finance', 'view'))) {
    return NextResponse.json({ ok: false, error: 'You do not have access to shipping costs.' }, { status: 403 });
  }
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid request' }, { status: 400 });
  const { warehouse, ...q } = parsed.data;
  const request = { ...q, country: q.country.toUpperCase() };

  const sb = await createClient();
  const admin = createAdminClient();
  const result = await getLogisticsQuotes(request, {
    accounts: async () => {
      let query = sb.from('wh_carrier_accounts').select('id, carrier, name, mode, credential_env').eq('active', true);
      if (warehouse) query = query.eq('warehouse_code', warehouse);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []) as QuoteAccount[];
    },
    services: async (ids) => {
      const { data } = await sb.from('wh_carrier_services')
        .select('account_id, code, name, max_weight_g, accepts_battery, accepts_liquid, accepts_magnet').in('account_id', ids).eq('active', true);
      return (data ?? []) as QuoteService[];
    },
    rateCards: rateCardsVia(sb),
    // Staff can read site_settings (settings_public_read: is_public OR is_staff()); absent or invalid = LIVE_TIMEOUT_MS.
    liveTimeoutSetting: async () => {
      const { data } = await sb.from('site_settings').select('value').eq('key', LIVE_TIMEOUT_SETTING).maybeSingle();
      return data?.value ?? null;
    },
    log: async (row) => {
      await admin.from('integration_logs').insert(row);
    },
  });
  return NextResponse.json({ ok: true, ...result });
}

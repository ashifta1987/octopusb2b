import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { isDropshipV2UiEnabled } from '@/lib/dropship';

/**
 * Legacy "Start dropshipping" link.
 * When dropship_v2_ui is ON, sends visitors to /account/dropship (which opens and activates Dropshipping self-serve).
 * When dropship_v2_ui is OFF, sends visitors to /request/dropship#notify (except already-on orgs → catalogue).
 */
export async function GET(req: Request) {
  // Batch 3 (F-15): when Octopus Dropship is open (dropship_v2_ui ON) the old link opens the Dropship app itself
  if (await isDropshipV2UiEnabled()) return NextResponse.redirect(new URL('/account/dropship', req.url));
  const s = await getSession();
  let to = '/request/dropship#notify';
  if (s?.org) {
    const sb = await createClient();
    const { data } = await sb.from('company_services').select('status').eq('org_id', s.org.id).eq('service', 'dropship').maybeSingle();
    if (data && data.status === 'on') to = '/account/dropship/catalogue';
  }
  return NextResponse.redirect(new URL(to, req.url));
}

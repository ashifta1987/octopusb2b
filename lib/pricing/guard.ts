import 'server-only';
import { redirect } from 'next/navigation';
import { getSession, type Session } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export type PricingAction = 'view' | 'propose' | 'approve' | 'publish' | 'export';

export interface PricingCapabilities {
  canView: boolean;
  canPropose: boolean;
  canApprove: boolean;
  canPublish: boolean;
  canExport: boolean;
}

/**
 * Staff guard for /admin/pricing/*:
 *  - signed out → /staff/login
 *  - customer/supplier → /login
 *  - 2FA missing → /staff/verify
 *  - DB pricing_can(action) false (e.g. non-pricing staff or restricted distributor) → /forbidden
 */
export async function requirePricingStaff(
  action: PricingAction = 'view',
  next = '/admin/pricing',
): Promise<{ session: Session; caps: PricingCapabilities }> {
  const s = await getSession();
  if (!s) redirect(`/staff/login?next=${encodeURIComponent(next)}`);
  if (!s.isStaff) redirect('/login');
  if (s.aal !== 'aal2') redirect(`/staff/verify?next=${encodeURIComponent(next)}`);

  const sb = await createClient();
  const caps = await getPricingCapabilities(sb);
  const allowed =
    action === 'view'
      ? caps.canView
      : action === 'propose'
        ? caps.canPropose
        : action === 'approve'
          ? caps.canApprove
          : action === 'publish'
            ? caps.canPublish
            : caps.canExport;

  if (!allowed) redirect('/forbidden');
  return { session: s, caps };
}

export async function getPricingCapabilities(sb: Awaited<ReturnType<typeof createClient>>): Promise<PricingCapabilities> {
  const [v, p, a, pub, exp] = await Promise.all([
    sb.rpc('pricing_can', { p_action: 'view' }),
    sb.rpc('pricing_can', { p_action: 'propose' }),
    sb.rpc('pricing_can', { p_action: 'approve' }),
    sb.rpc('pricing_can', { p_action: 'publish' }),
    sb.rpc('pricing_can', { p_action: 'export' }),
  ]);
  return {
    canView: !v.error && Boolean(v.data),
    canPropose: !p.error && Boolean(p.data),
    canApprove: !a.error && Boolean(a.data),
    canPublish: !pub.error && Boolean(pub.data),
    canExport: !exp.error && Boolean(exp.data),
  };
}

/** Server-action auth + pricing_can check (returns structured error instead of redirect). */
export async function requirePricingAction(
  action: PricingAction,
): Promise<
  | { ok: true; session: Session; sb: Awaited<ReturnType<typeof createClient>> }
  | { ok: false; error: string }
> {
  const s = await getSession();
  if (!s || !s.isStaff || s.aal !== 'aal2') {
    return { ok: false, error: 'Authenticated 2FA staff session required.' };
  }
  const sb = await createClient();
  const { data, error } = await sb.rpc('pricing_can', { p_action: action });
  if (error || !data) {
    return { ok: false, error: 'You do not have permission for this pricing action.' };
  }
  return { ok: true, session: s, sb };
}

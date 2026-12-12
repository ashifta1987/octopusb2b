'use server';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { clearStaffSession, staffAudit } from '@/lib/staff/server';

/** Staff sign-out (audited). Optional form field `to` keeps a /staff/login?… notice. */
export async function staffSignOut(formData?: FormData): Promise<void> {
  const sb = await createClient();
  const { data } = await sb.auth.getClaims();
  const uid = (data?.claims?.sub as string | undefined) ?? null;
  if (uid) await staffAudit(uid, 'auth.sign_out', {});
  await sb.auth.signOut();
  await clearStaffSession();
  const to = formData?.get('to');
  redirect(typeof to === 'string' && to.startsWith('/staff/login') ? to : '/staff/login');
}

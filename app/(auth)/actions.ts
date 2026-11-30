'use server';
import { onboardingHref } from '@/lib/signup-service';
import { headers } from 'next/headers';
import { z } from 'zod';
import { createAdminClient, createClient, createPublicClient } from '@/lib/supabase/server';
import { getRequestMeta } from '@/lib/staff/request-meta';
import { emailIsStaff, isStaffUser } from '@/lib/staff/server';
import { checkCustomerSignupEmail } from '@/lib/staff/customer-guard';
import { getEmail } from '@/lib/adapters';
import { BRAND } from '@/lib/brand';
import { safeNext as safeSameSiteNext } from '@/lib/safe-next';
import { isShopEnabled, customerHome } from '@/lib/shop/flag';
import { formatCompanyEmailFooter, UAE_ENTITY } from '@/lib/company-entity';
import { findAuthUserByEmail } from '@/lib/auth-user-lookup';
import { DUPLICATE_SIGNUP_MESSAGE, isObfuscatedExistingSignup } from '@/lib/customer-auth-gaps';

/**
 * Customer authentication (SPEC §4.1, ADDON-22): email + password + Google OAuth.
 * Server-side so every attempt is rate-limited per IP, counted for the 5-strikes lockout and written to audit_log
 * with the user id and IP.
 */

export type AuthResult =
  | { ok: true; redirect?: string; verify?: boolean }
  | { ok: false; error: string; code?: 'ACCOUNT_EXISTS'; lockedUntil?: string | null; remaining?: number | null };

const Email = z.string().trim().toLowerCase().email().max(254);
const LOGIN_LIMIT = 10;          // attempts per IP per minute (ADDON-22)
const PASSWORD_RULE = (p: string) => p.length >= 8 && /\d/.test(p);

type LockStatus = { locked: boolean; locked_until: string | null; failed: number };
type Failure = LockStatus & { just_locked: boolean; max: number };

async function siteOrigin() {
  const env = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '');
  if (env) return env;
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  const proto = h.get('x-forwarded-proto') ?? 'https';
  return host ? `${proto}://${host}` : '';
}

const safeNext = (n: unknown, fallback: string) => safeSameSiteNext(n, fallback);
const home = async () => customerHome(await isShopEnabled());

async function isSupplierUser(uid: string): Promise<boolean> {
  try {
    const { data } = await createAdminClient().from('user_roles').select('role_code').eq('user_id', uid).eq('role_code', 'supplier').limit(1);
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}

async function rateLimited(endpoint: string, ip: string | null): Promise<string | null> {
  if (!ip) return null;
  try {
    const { data } = await createAdminClient().rpc('auth_rate_hit', { p_bucket: `${endpoint}:${ip}`, p_limit: LOGIN_LIMIT, p_window_s: 60 });
    const r = data as { allowed: boolean; retry_after_s: number } | null;
    if (r && !r.allowed) return `Too many attempts from your network. Wait ${Math.max(r.retry_after_s, 1)} seconds and try again.`;
  } catch {
    // limiter unavailable → do not block sign-in
  }
  return null;
}

async function audit(uid: string | null, action: string, meta: { ip: string | null; ua: string | null }, details: Record<string, unknown>) {
  if (!uid) return;
  try {
    await createAdminClient().rpc('auth_audit', { p_user: uid, p_action: action, p_ip: meta.ip, p_ua: meta.ua, p_details: details });
  } catch {
    // audit must never block the user flow
  }
}

async function userIdByEmail(email: string): Promise<string | null> {
  const user = await findAuthUserByEmail(email);
  return user?.id ?? null;
}

async function sendLockoutAlert(email: string, ip: string | null, minutes: number) {
  try {
    const origin = await siteOrigin();
    const { data: co } = await createAdminClient()
      .from('company_profile')
      .select('legal_name, brand, registration_no, tax_id, address, phone')
      .eq('id', 1)
      .maybeSingle();
    const footerLine = formatCompanyEmailFooter(co ?? UAE_ENTITY);
    await getEmail().send({
      to: email,
      subject: 'Your Octopus B2B account was locked',
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:${BRAND.black}">
  <h2 style="color:${BRAND.ink};font-size:18px">Account locked for ${minutes} minutes</h2>
  <p>There were 5 wrong password attempts on your account${ip ? ` from IP address <b>${ip.replace(/[<>&"]/g, '')}</b>` : ''}. We locked sign-in for ${minutes} minutes to protect it.</p>
  <p>If this wasn't you, reset your password once the lock ends: <a href="${origin}/forgot">${origin}/forgot</a></p>
  <p style="font-size:12px;color:${BRAND.muted};margin-top:20px">${footerLine.replace(/[<>&"]/g, '')}</p>
</div>`,
    }, { template: 'auth.lockout' });
  } catch {
    // e-mail failure must not change the sign-in answer
  }
}

export async function customerSignIn(input: { email: string; password: string; next?: string }): Promise<AuthResult> {
  const e = Email.safeParse(input.email);
  if (!e.success || !input.password) return { ok: false, error: 'Enter your email and password.' };
  const email = e.data;
  const meta = await getRequestMeta();
  const limited = await rateLimited('login', meta.ip);
  if (limited) return { ok: false, error: limited };

  const admin = createAdminClient();
  const { data: lock } = await admin.rpc('auth_lock_status', { p_email: email });
  const ls = lock as LockStatus | null;
  if (ls?.locked) return { ok: false, error: 'This account is locked after too many wrong attempts.', lockedUntil: ls.locked_until };

  const sb = await createClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password: input.password.slice(0, 200) });
  if (error || !data.user) {
    if (error && /not confirmed/i.test(error.message)) {
      return { ok: false, error: 'Confirm your email first — use the 6-digit code or the link we sent you.' };
    }
    const { data: f } = await admin.rpc('auth_record_failure', { p_email: email, p_kind: 'password', p_ip: meta.ip, p_ua: meta.ua });
    const fail = f as Failure | null;
    if (fail?.locked) {
      const { data: sec } = await admin.from('site_settings').select('value').eq('key', 'staff_security').maybeSingle();
      const minutes = Number((sec?.value as { lockout_minutes?: number } | null)?.lockout_minutes ?? 15);
      if (fail.just_locked && (await userIdByEmail(email))) await sendLockoutAlert(email, meta.ip, minutes);
      return { ok: false, error: `Too many wrong attempts. The account is locked for ${minutes} minutes and we emailed the account owner.`, lockedUntil: fail.locked_until };
    }
    const remaining = fail ? Math.max(0, fail.max - fail.failed) : null;
    return { ok: false, error: 'Wrong email or password.', remaining };
  }

  const uid = data.user.id;
  await admin.rpc('auth_record_success', { p_email: email });
  if (await isStaffUser(uid).catch(() => false)) {
    await audit(uid, 'auth.sign_in', meta, { method: 'password', provider: 'email', portal: 'customer_form' });
    return { ok: true, redirect: '/staff/verify' };
  }
  if (await isSupplierUser(uid)) {
    await audit(uid, 'auth.sign_in', meta, { method: 'password', provider: 'email', portal: 'supplier' });
    const next = safeNext(input.next, '/supplier');
    return { ok: true, redirect: next === '/supplier' || next.startsWith('/supplier/') ? next : '/supplier' };
  }
  await audit(uid, 'auth.sign_in', meta, { method: 'password', provider: 'email', portal: 'customer' });
  return { ok: true, redirect: safeNext(input.next, await home()) };
}

export async function customerSignUp(input: { email: string; password: string; next?: string }): Promise<AuthResult> {
  const e = Email.safeParse(input.email);
  if (!e.success) return { ok: false, error: 'Enter a valid email address.' };
  if (!PASSWORD_RULE(input.password ?? '')) return { ok: false, error: 'Password needs at least 8 characters, with a number.' };
  const email = e.data;
  const meta = await getRequestMeta();
  const limited = await rateLimited('signup', meta.ip);
  if (limited) return { ok: false, error: limited };
  const guard = await checkCustomerSignupEmail(email);
  if (!guard.ok) return { ok: false, error: guard.error };

  const sb = await createClient();
  const landing = await home();
  const next = safeNext(input.next, landing);
  const { data, error } = await sb.auth.signUp({
    email, password: input.password.slice(0, 200),
    options: { emailRedirectTo: `${await siteOrigin()}/auth/callback?next=${encodeURIComponent(next)}` },
  });
  if (error) return { ok: false, error: error.message };
  if (isObfuscatedExistingSignup(data)) {
    return { ok: false, code: 'ACCOUNT_EXISTS', error: DUPLICATE_SIGNUP_MESSAGE };
  }
  await audit(data.user?.id ?? null, 'auth.sign_up', meta, { method: 'password', provider: 'email' });
  if (data.session) return { ok: true, redirect: onboardingHref(next, landing) };
  return { ok: true, verify: true };
}

/**
 * Pre-check for client-side `signInWithOtp({ shouldCreateUser: true })` from the sign-up flow:
 * keeps the `signup` IP rate limit + staff guard and detects an already-confirmed account (e.g. Google-only)
 * so the UI can steer to Google / Forgot password instead of silently sending a login OTP.
 */
export async function precheckCustomerEmailCodeSignup(input: { email: string }): Promise<AuthResult> {
  const e = Email.safeParse(input.email);
  if (!e.success) return { ok: false, error: 'Enter a valid email address.' };
  const email = e.data;
  const meta = await getRequestMeta();
  const limited = await rateLimited('signup', meta.ip);
  if (limited) return { ok: false, error: limited };
  const guard = await checkCustomerSignupEmail(email);
  if (!guard.ok) return { ok: false, error: guard.error };
  const existing = await findAuthUserByEmail(email);
  if (existing && (existing.email_confirmed_at || existing.confirmed_at)) {
    return { ok: false, code: 'ACCOUNT_EXISTS', error: DUPLICATE_SIGNUP_MESSAGE };
  }
  return { ok: true };
}

export type ResetState = { sent: boolean; error?: string } | null;

export async function requestCustomerReset(_prev: ResetState, formData: FormData): Promise<ResetState> {
  const e = Email.safeParse(formData.get('email'));
  if (!e.success) return { sent: false, error: 'Enter your email address.' };
  const email = e.data;
  const meta = await getRequestMeta();
  const limited = await rateLimited('reset', meta.ip);
  if (limited) return { sent: false, error: limited };
  try {
    const uid = await userIdByEmail(email);
    if (uid && !(await emailIsStaff(email))) {
      await createPublicClient().auth.resetPasswordForEmail(email, { redirectTo: `${await siteOrigin()}/reset-password?type=recovery` });
      await audit(uid, 'auth.password_reset_requested', meta, { provider: 'email' });
    }
  } catch {
    // neutral response regardless
  }
  return { sent: true };
}

export async function afterCustomerPasswordReset(): Promise<{ next: string }> {
  const sb = await createClient();
  const { data } = await sb.auth.getClaims();
  const uid = (data?.claims?.sub as string | undefined) ?? null;
  if (!uid) return { next: '/login' };
  const meta = await getRequestMeta();
  await sb.auth.signOut({ scope: 'others' }).catch(() => null);
  await audit(uid, 'auth.password_reset', meta, { provider: 'email', other_sessions: 'revoked' });
  if (await isStaffUser(uid).catch(() => false)) return { next: '/staff/verify' };
  if (await isSupplierUser(uid)) return { next: '/supplier' };
  return { next: await home() };
}

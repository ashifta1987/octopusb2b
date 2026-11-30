import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { adminClient, pgClient } from './helpers/customer';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';
import { DUPLICATE_SIGNUP_MESSAGE, EMAIL_REPLACED_MESSAGE } from '../../lib/customer-auth-gaps';

/**
 * QA BUG-6 · Customer sign-in gaps (STAGING ONLY):
 *  1. Google-first (or confirmed email-first) → later email sign-up (password AND email-code):
 *     - Refuses silent verify/OTP dead end in BOTH classic (/signup) and ODS (/login → Create account)
 *     - Displays exact DUPLICATE_SIGNUP_MESSAGE + Continue with Google button + Forgot password link
 *     - Writes zero fake audit_log rows for obfuscated duplicate sign-ups
 *  2. Email sign-up confirmation & login lifecycle (unconfirmed sign-up created via admin generateLink so staging's
 *     2-emails/hr built-in SMTP quota is never exhausted: unconfirmed password login rejected → OTP confirmation →
 *     password login succeeds → re-signup steers to DUPLICATE_SIGNUP_MESSAGE)
 *  3. Password reset works for Google-only users who have no profiles row yet (userIdByEmail fallback)
 *  4. Gap 2 Option (a): ?notice=email-replaced displays clear banner + /forgot link on /welcome/setup, /invite/me, /onboarding
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const googleEmail = `bug6.google.${stamp}@example.com`;
const confirmedEmail = `bug6.dup.${stamp}@example.com`;
const freshEmail = `bug6.fresh.${stamp}@example.com`;
const NEW_PW = 'Bug6ResetPass123';

let googleUid = '';
let confirmedUid = '';
let freshUid = '';

async function clearAuthLimits() {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query(`delete from auth_rate_limits where bucket like 'signup:%' or bucket like 'login:%' or bucket like 'reset:%'`);
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  await clearAuthLimits();
  const admin = adminClient();
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);

    // 1. Google-only confirmed user (no profiles row, no email identity)
    const { data: gData, error: gErr } = await admin.auth.admin.createUser({
      email: googleEmail,
      email_confirm: true,
      user_metadata: { full_name: 'Bug6 Google User' },
      app_metadata: { provider: 'google', providers: ['google'] },
    });
    if (gErr || !gData.user) throw new Error(`createUser google: ${gErr?.message}`);
    googleUid = gData.user.id;
    await db.query(`delete from auth.identities where user_id = $1`, [googleUid]);
    await db.query(
      `insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
       values (gen_random_uuid(), $1, $2::text, jsonb_build_object('sub', $2::text, 'email', $3::text, 'email_verified', true), 'google', now(), now(), now())`,
      [googleUid, `g-${stamp}`, googleEmail],
    );

    // 2. Confirmed email+password user
    const { data: eData, error: eErr } = await admin.auth.admin.createUser({
      email: confirmedEmail,
      password: 'OrigPassword123',
      email_confirm: true,
    });
    if (eErr || !eData.user) throw new Error(`createUser email: ${eErr?.message}`);
    confirmedUid = eData.user.id;
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pgClient();
  const admin = adminClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    if (!freshUid) {
      freshUid = (await db.query(`select id from auth.users where lower(email) = lower($1)`, [freshEmail])).rows[0]?.id ?? '';
    }
    for (const uid of [googleUid, confirmedUid, freshUid].filter(Boolean)) {
      await db.query(`delete from auth_lockouts where email in ($1, $2, $3)`, [googleEmail, confirmedEmail, freshEmail]).catch(() => {});
      await admin.auth.admin.deleteUser(uid).catch(() => {});
    }
    await db.query(`delete from auth_rate_limits where bucket like 'signup:%' or bucket like 'login:%' or bucket like 'reset:%'`).catch(() => {});
  } finally {
    await db.end();
  }
});

test('Gap 1: Google-first & confirmed-email duplicate sign-up (password + OTP) show accurate message + Google + Forgot password in classic & ODS', async ({ page, context }) => {
  test.setTimeout(180_000);

  const db = pgClient();
  await db.connect();
  await assertStagingDatabase(db);
  const auditCountBefore = Number((await db.query(`select count(*) c from audit_log where action = 'auth.sign_up'`)).rows[0].c);

  try {
    // ── Classic /signup ──
    await odsPreview(context, 'off');
    await page.goto('/signup');
    await waitForHydration(page);

    // Mixed-case + whitespace Google-first email + password
    await page.locator('#email').fill(`  ${googleEmail.toUpperCase()} `);
    await page.locator('#password').fill('ValidPassword123');
    await page.getByRole('button', { name: 'Create account with email' }).click();

    await expect(page.getByRole('alert').filter({ hasText: DUPLICATE_SIGNUP_MESSAGE })).toBeVisible({ timeout: 15_000 });
    const classicBox = page.getByTestId('existing-account-actions');
    await expect(classicBox.getByRole('button', { name: /Continue with Google/i })).toBeVisible();
    await expect(classicBox.getByRole('link', { name: /Forgot password/i })).toHaveAttribute('href', '/forgot');
    await expect(page.getByText(/We sent a 6-digit code/i)).toHaveCount(0);

    // Classic email-code path from Sign up tab
    await page.getByRole('button', { name: /Email me a 6-digit code instead/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: DUPLICATE_SIGNUP_MESSAGE })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/We sent a 6-digit code/i)).toHaveCount(0);

    // Confirmed email-first duplicate on Classic
    await page.locator('#email').fill(confirmedEmail);
    await page.getByRole('button', { name: 'Create account with email' }).click();
    await expect(page.getByRole('alert').filter({ hasText: DUPLICATE_SIGNUP_MESSAGE })).toBeVisible({ timeout: 15_000 });

    // ── ODS /login -> Create account ──
    await odsPreview(context, 'on');
    await page.goto('/login');
    await waitForHydration(page);

    await page.getByTestId('email-form').locator('input[name="email"]').fill(googleEmail);
    await page.getByTestId('email-continue').click();
    await page.getByRole('button', { name: 'Create your free account' }).click();
    await page.getByTestId('email-form').locator('input[name="password"]').fill('ValidPassword123');
    await page.getByTestId('email-submit').click();

    await expect(page.getByTestId('email-error')).toHaveText(DUPLICATE_SIGNUP_MESSAGE, { timeout: 15_000 });
    await expect(page.getByTestId('email-form')).toHaveAttribute('data-step', 'create');
    const odsBox = page.getByTestId('existing-account-actions');
    await expect(odsBox.getByTestId('signup-google-signin')).toBeVisible();
    await expect(odsBox.getByRole('link', { name: /Forgot password/i })).toHaveAttribute('href', '/forgot');
    await expect(page.getByText(/We sent a 6-digit code/i)).toHaveCount(0);

    // ODS email-code path from create step
    await page.getByRole('button', { name: /Email me a 6-digit code instead/i }).click();
    await expect(page.getByTestId('email-error')).toHaveText(DUPLICATE_SIGNUP_MESSAGE, { timeout: 15_000 });
    await expect(page.getByTestId('email-form')).toHaveAttribute('data-step', 'create');

    // Confirmed email-first duplicate on ODS
    await page.getByRole('button', { name: /Use a different email/i }).click();
    await page.getByTestId('email-form').locator('input[name="email"]').fill(confirmedEmail);
    await page.getByTestId('email-continue').click();
    await page.getByRole('button', { name: 'Create your free account' }).click();
    await page.getByTestId('email-form').locator('input[name="password"]').fill('ValidPassword123');
    await page.getByTestId('email-submit').click();
    await expect(page.getByTestId('email-error')).toHaveText(DUPLICATE_SIGNUP_MESSAGE, { timeout: 15_000 });

    // No fake audit_log rows were inserted for any obfuscated duplicate attempts
    const auditCountAfter = Number((await db.query(`select count(*) c from audit_log where action = 'auth.sign_up'`)).rows[0].c);
    expect(auditCountAfter).toBe(auditCountBefore);
  } finally {
    await db.end();
  }
});

test('Email sign-up confirmation lifecycle: unconfirmed refused, OTP confirms, password login works, then re-signup steers to duplicate message', async ({ page, context }) => {
  test.setTimeout(120_000);
  await clearAuthLimits();
  const admin = adminClient();
  const pub = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const freshPw = 'FreshBuyer123';

  // Generate real unconfirmed signup user + hashed token (avoids staging's 2-email/hr public SMTP limit)
  const { data: sg, error: sge } = await admin.auth.admin.generateLink({ type: 'signup', email: freshEmail, password: freshPw });
  if (sge || !sg.user || !sg.properties?.hashed_token) throw new Error(`generateLink signup: ${sge?.message}`);
  freshUid = sg.user.id;

  // Before confirmation: classic /login rejects unconfirmed password sign-in cleanly
  await odsPreview(context, 'off');
  await page.goto('/login');
  await waitForHydration(page);
  await page.locator('#email').fill(freshEmail);
  await page.locator('#password').fill(freshPw);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: /Confirm your email first/i })).toBeVisible({ timeout: 15_000 });

  // Confirm email via token_hash
  const { error: verErr } = await pub.auth.verifyOtp({ token_hash: sg.properties.hashed_token, type: 'signup' });
  expect(verErr).toBeNull();

  // Confirmed user can now sign in via /login
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 25_000 });

  // Once confirmed, attempting to sign up again with freshEmail triggers DUPLICATE_SIGNUP_MESSAGE
  await context.clearCookies();
  await odsPreview(context, 'off');
  await page.goto('/signup');
  await waitForHydration(page);
  await page.locator('#email').fill(freshEmail);
  await page.locator('#password').fill('AnotherPass123');
  await page.getByRole('button', { name: 'Create account with email' }).click();
  await expect(page.getByRole('alert').filter({ hasText: DUPLICATE_SIGNUP_MESSAGE })).toBeVisible({ timeout: 15_000 });
});

test('Password reset works for Google-only un-onboarded user (no profiles row) and Gap 2 notice renders cleanly', async ({ page, context }) => {
  test.setTimeout(120_000);
  await clearAuthLimits();
  const admin = adminClient();

  // 1. Trigger requestCustomerReset via /forgot for Google-only user with NO profiles row -> logs auth.password_reset_requested
  await odsPreview(context, 'on');
  await page.goto('/forgot');
  await waitForHydration(page);
  await page.locator('input[name="email"]').fill(googleEmail);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText(/reset link is on its way/i, { timeout: 15_000 });

  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const reqRows = (
      await db.query(`select id from audit_log where actor_id = $1 and action = 'auth.password_reset_requested'`, [googleUid])
    ).rows;
    expect(reqRows.length).toBeGreaterThanOrEqual(1);
  } finally {
    await db.end();
  }

  // 2. Complete recovery via hashed token -> /reset-password -> set password -> Gap 2 notice pages -> sign in with password
  const { data: link, error: le } = await admin.auth.admin.generateLink({ type: 'recovery', email: googleEmail });
  if (le || !link?.properties?.hashed_token) throw new Error(`generateLink: ${le?.message}`);

  await page.goto(`/reset-password?token_hash=${link.properties.hashed_token}&type=recovery`);
  await page.getByLabel(/^New password/i).fill(NEW_PW);
  await page.getByLabel(/Repeat new password/i).fill(NEW_PW);
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/reset-password'), { timeout: 30_000 });

  // While signed in and un-onboarded, verify Gap 2 Option (a) notice renders on ODS /welcome/setup, /invite/me, and classic /onboarding
  await odsPreview(context, 'on');
  await page.goto('/welcome/setup?next=%2Fshop&notice=email-replaced');
  await waitForHydration(page);
  await expect(page.getByTestId('email-replaced-notice')).toContainText(EMAIL_REPLACED_MESSAGE);
  await expect(page.getByTestId('email-replaced-notice').getByRole('link', { name: /Forgot password/i })).toHaveAttribute('href', '/forgot');

  await page.goto('/welcome/setup?next=%2Fshop');
  await expect(page.getByTestId('email-replaced-notice')).toHaveCount(0);

  await page.goto('/invite/me?notice=email-replaced');
  await waitForHydration(page);
  await expect(page.getByTestId('email-replaced-notice')).toContainText(EMAIL_REPLACED_MESSAGE);

  await odsPreview(context, 'off');
  await page.goto('/onboarding?notice=email-replaced');
  await waitForHydration(page);
  await expect(page.getByTestId('email-replaced-notice')).toContainText(EMAIL_REPLACED_MESSAGE);

  // Sign out and verify signInWithPassword works cleanly with the new password
  await context.clearCookies();
  await page.goto('/login');
  await waitForHydration(page);
  await page.locator('#email').fill(googleEmail);
  await page.locator('#password').fill(NEW_PW);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 25_000 });

  // Also verify via Supabase client signInWithPassword directly
  const pub = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const { data: signData, error: signErr } = await pub.auth.signInWithPassword({ email: googleEmail, password: NEW_PW });
  expect(signErr).toBeNull();
  expect(signData.session?.user?.id).toBe(googleUid);
});

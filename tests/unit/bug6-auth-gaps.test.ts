import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DUPLICATE_SIGNUP_MESSAGE,
  EMAIL_REPLACED_MESSAGE,
  detectReplacedUnconfirmedEmail,
  isObfuscatedExistingSignup,
  normalizeEmail,
  withEmailReplacedNotice,
} from '@/lib/customer-auth-gaps';
import { findAuthUserByEmail, type AdminAuthClient } from '@/lib/auth-user-lookup';

const mocks = vi.hoisted(() => ({
  signUp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  rateHit: vi.fn(),
  authAudit: vi.fn(),
  emailIsStaff: vi.fn(),
  isStaffUser: vi.fn(),
  checkCustomerSignupEmail: vi.fn(),
  getUserById: vi.fn(),
  listUsers: vi.fn(),
  profileRow: { data: null as { id: string } | null, error: null },
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'staging.example.test', 'x-forwarded-proto': 'https' }),
}));
vi.mock('@/lib/staff/request-meta', () => ({
  getRequestMeta: async () => ({ ip: '203.0.113.1', ua: 'vitest' }),
}));
vi.mock('@/lib/staff/server', () => ({
  emailIsStaff: mocks.emailIsStaff,
  isStaffUser: mocks.isStaffUser,
}));
vi.mock('@/lib/staff/customer-guard', () => ({
  checkCustomerSignupEmail: mocks.checkCustomerSignupEmail,
}));
vi.mock('@/lib/shop/flag', () => ({
  isShopEnabled: async () => true,
  customerHome: (on: boolean) => (on ? '/shop' : '/account'),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { signUp: mocks.signUp } }),
  createPublicClient: () => ({ auth: { resetPasswordForEmail: mocks.resetPasswordForEmail } }),
  createAdminClient: () => ({
    rpc: async (fn: string, args: unknown) => {
      if (fn === 'auth_rate_hit') return { data: await mocks.rateHit(args), error: null };
      if (fn === 'auth_audit') {
        await mocks.authAudit(args);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
    from: () => ({
      select: () => ({
        ilike: () => ({
          limit: () => ({
            maybeSingle: async () => mocks.profileRow,
          }),
        }),
      }),
    }),
    auth: {
      admin: {
        getUserById: mocks.getUserById,
        listUsers: mocks.listUsers,
      },
    },
  }),
}));

import { customerSignUp, precheckCustomerEmailCodeSignup, requestCustomerReset } from '@/app/(auth)/actions';

describe('BUG-6 customer auth gap helpers', () => {
  it('normalizes email addresses cleanly', () => {
    expect(normalizeEmail('  Buyer@Company.AE ')).toBe('buyer@company.ae');
  });

  it('detects GoTrue obfuscated duplicate signUp responses (identities: [], no session)', () => {
    expect(isObfuscatedExistingSignup({ user: { id: 'fake-id', identities: [] }, session: null })).toBe(true);
    expect(isObfuscatedExistingSignup({ user: { id: 'fake-id' }, session: null })).toBe(true);
    expect(isObfuscatedExistingSignup({ user: { id: 'real-id', identities: [{ provider: 'email' }] }, session: null })).toBe(false);
    expect(isObfuscatedExistingSignup({ user: { id: 'real-id', identities: [] }, session: { access_token: 'tok' } })).toBe(false);
    expect(isObfuscatedExistingSignup({ user: null, session: null })).toBe(false);
  });

  it('detects replaced unconfirmed email signup on Google callback once only', () => {
    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: true,
        identities: [{ provider: 'google' }],
        confirmationSentAt: null,
        hasEmailSignUpAudit: true,
        hasPriorGoogleAudit: false,
      }),
    ).toBe(true);

    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: true,
        identities: [{ provider: 'google' }],
        confirmationSentAt: '2026-11-30T00:00:00Z',
        hasEmailSignUpAudit: false,
        hasPriorGoogleAudit: false,
      }),
    ).toBe(true);

    // Returning Google login never repeats the notice
    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: true,
        identities: [{ provider: 'google' }],
        confirmationSentAt: '2026-11-30T00:00:00Z',
        hasEmailSignUpAudit: true,
        hasPriorGoogleAudit: true,
      }),
    ).toBe(false);

    // Pure Google-first signup
    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: true,
        identities: [{ provider: 'google' }],
        confirmationSentAt: null,
        hasEmailSignUpAudit: false,
        hasPriorGoogleAudit: false,
      }),
    ).toBe(false);

    // Confirmed email + Google keeps both identities
    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: true,
        identities: [{ provider: 'email' }, { provider: 'google' }],
        confirmationSentAt: '2026-11-30T00:00:00Z',
        hasEmailSignUpAudit: true,
        hasPriorGoogleAudit: false,
      }),
    ).toBe(false);

    expect(
      detectReplacedUnconfirmedEmail({
        isGoogle: false,
        identities: [],
        confirmationSentAt: '2026-11-30T00:00:00Z',
        hasEmailSignUpAudit: true,
        hasPriorGoogleAudit: false,
      }),
    ).toBe(false);
  });

  it('appends notice=email-replaced cleanly without breaking next or hash', () => {
    expect(withEmailReplacedNotice('/onboarding')).toBe('/onboarding?notice=email-replaced');
    expect(withEmailReplacedNotice('/welcome/setup?next=%2Fshop')).toBe('/welcome/setup?next=%2Fshop&notice=email-replaced');
    expect(withEmailReplacedNotice('/invite/me#top')).toBe('/invite/me?notice=email-replaced#top');
    expect(DUPLICATE_SIGNUP_MESSAGE).toMatch(/already exists/i);
    expect(EMAIL_REPLACED_MESSAGE).toMatch(/wasn't confirmed/i);
  });
});

describe('findAuthUserByEmail (profiles fast path + paginated listUsers fallback)', () => {
  it('pages listUsers until exhausted (>1000 users) and matches email case-insensitively', async () => {
    const mkPage = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, email: `${prefix}${i}@example.com` }));

    const listUsers = vi
      .fn()
      .mockResolvedValueOnce({ data: { users: mkPage('p1-', 1000) }, error: null })
      .mockResolvedValueOnce({ data: { users: mkPage('p2-', 1000) }, error: null })
      .mockResolvedValueOnce({
        data: {
          users: [...mkPage('p3-', 42), { id: 'target-uid', email: 'TargetUser@Company.AE', email_confirmed_at: '2026-11-30T00:00:00Z' }],
        },
        error: null,
      });

    const getUserById = vi.fn();
    const admin = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      }),
      auth: { admin: { listUsers, getUserById } },
    } as unknown as AdminAuthClient;

    const hit = await findAuthUserByEmail('  targetuser@company.ae ', admin);
    expect(hit?.id).toBe('target-uid');
    expect(listUsers).toHaveBeenCalledTimes(3);
    expect(listUsers).toHaveBeenNthCalledWith(1, { page: 1, perPage: 1000 });
    expect(listUsers).toHaveBeenNthCalledWith(2, { page: 2, perPage: 1000 });
    expect(listUsers).toHaveBeenNthCalledWith(3, { page: 3, perPage: 1000 });
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('uses profiles + getUserById fast path when profile exists without calling listUsers', async () => {
    const listUsers = vi.fn();
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: 'prof-uid', email: 'Alice@Example.com' } },
      error: null,
    });
    const admin = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: { id: 'prof-uid' }, error: null }),
            }),
          }),
        }),
      }),
      auth: { admin: { listUsers, getUserById } },
    } as unknown as AdminAuthClient;

    const hit = await findAuthUserByEmail('alice@example.com', admin);
    expect(hit?.id).toBe('prof-uid');
    expect(getUserById).toHaveBeenCalledWith('prof-uid');
    expect(listUsers).not.toHaveBeenCalled();
  });
});

describe('BUG-6 server actions (customerSignUp, precheckCustomerEmailCodeSignup, requestCustomerReset)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateHit.mockResolvedValue({ allowed: true, retry_after_s: 0 });
    mocks.checkCustomerSignupEmail.mockResolvedValue({ ok: true });
    mocks.emailIsStaff.mockResolvedValue(false);
    mocks.isStaffUser.mockResolvedValue(false);
    mocks.profileRow = { data: null, error: null };
    mocks.listUsers.mockResolvedValue({ data: { users: [] }, error: null });
    mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  });

  it('customerSignUp rejects obfuscated duplicate (identities: []) with ACCOUNT_EXISTS and writes zero fake audit rows', async () => {
    mocks.signUp.mockResolvedValue({
      data: { user: { id: 'fake-obfuscated-id', identities: [] }, session: null },
      error: null,
    });
    const res = await customerSignUp({ email: '  GoogleFirst@Company.AE ', password: 'ValidPassword123' });
    expect(res).toEqual({ ok: false, code: 'ACCOUNT_EXISTS', error: DUPLICATE_SIGNUP_MESSAGE });
    expect(mocks.authAudit).not.toHaveBeenCalled();
  });

  it('customerSignUp allows fresh email signup, audits auth.sign_up, and returns verify: true', async () => {
    mocks.signUp.mockResolvedValue({
      data: { user: { id: 'real-new-id', identities: [{ provider: 'email' }] }, session: null },
      error: null,
    });
    const res = await customerSignUp({ email: 'fresh@company.ae', password: 'ValidPassword123' });
    expect(res).toEqual({ ok: true, verify: true });
    expect(mocks.authAudit).toHaveBeenCalledTimes(1);
    expect(mocks.authAudit).toHaveBeenCalledWith(expect.objectContaining({ p_user: 'real-new-id', p_action: 'auth.sign_up' }));
  });

  it('precheckCustomerEmailCodeSignup refuses confirmed Google-only accounts (no profiles row) and enforces rate limit', async () => {
    mocks.listUsers.mockResolvedValueOnce({
      data: { users: [{ id: 'g-uid', email: 'google@company.ae', email_confirmed_at: '2026-11-30T00:00:00Z' }] },
      error: null,
    });
    const res = await precheckCustomerEmailCodeSignup({ email: 'GOOGLE@company.ae' });
    expect(res).toEqual({ ok: false, code: 'ACCOUNT_EXISTS', error: DUPLICATE_SIGNUP_MESSAGE });
    expect(mocks.rateHit).toHaveBeenCalledWith(expect.objectContaining({ p_bucket: 'signup:203.0.113.1' }));

    mocks.listUsers.mockResolvedValueOnce({
      data: { users: [{ id: 'unconf-uid', email: 'unconf@company.ae', email_confirmed_at: null }] },
      error: null,
    });
    expect(await precheckCustomerEmailCodeSignup({ email: 'unconf@company.ae' })).toEqual({ ok: true });
  });

  it('requestCustomerReset finds Google-only users without a profiles row and still returns neutral { sent: true }', async () => {
    mocks.listUsers.mockResolvedValueOnce({
      data: { users: [{ id: 'g-no-prof', email: 'gonly@company.ae', email_confirmed_at: '2026-11-30T00:00:00Z' }] },
      error: null,
    });
    const fd = new FormData();
    fd.set('email', '  gonly@company.ae ');
    const res = await requestCustomerReset(null, fd);
    expect(res).toEqual({ sent: true });
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('gonly@company.ae', expect.any(Object));
    expect(mocks.authAudit).toHaveBeenCalledWith(expect.objectContaining({ p_user: 'g-no-prof', p_action: 'auth.password_reset_requested' }));
  });
});

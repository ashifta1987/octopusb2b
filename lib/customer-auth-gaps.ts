/**
 * Pure helpers & copy for customer sign-in gap handling (BUG-6, zero server/React imports).
 */

export const DUPLICATE_SIGNUP_MESSAGE =
  "An account with this email already exists. Sign in with Google, or use 'Forgot password' to set a password.";

export const EMAIL_REPLACED_MESSAGE =
  "Your earlier email sign-up wasn't confirmed, so it was replaced by Google sign-in. Use 'Forgot password' if you also want a password.";

export function normalizeEmail(email: string): string {
  return String(email ?? '').trim().toLowerCase();
}

/**
 * Supabase Auth returns a fake user object with an empty `identities` array and `session: null` when
 * `signUp()` is called for an email that already has a confirmed account (e.g. Google-only or confirmed email).
 */
export function isObfuscatedExistingSignup(
  data: { user?: { id?: string; identities?: readonly unknown[] | null } | null; session?: unknown | null } | null | undefined,
): boolean {
  if (!data?.user || data.session) return false;
  return (data.user.identities?.length ?? 0) === 0;
}

export type ReplacedEmailCheckInput = {
  isGoogle: boolean;
  identities?: readonly { provider?: string | null }[] | null;
  confirmationSentAt?: string | null;
  hasEmailSignUpAudit: boolean;
  hasPriorGoogleAudit: boolean;
};

/**
 * Detects once-only when Google OAuth automatic linking replaced an earlier unconfirmed email sign-up:
 * GoTrue removes unconfirmed `'email'` identities during linking (Pre-ATO protection), leaving no `'email'`
 * provider in `identities` despite an earlier email sign-up signal (`confirmation_sent_at` or `auth.sign_up`
 * audit row with `provider = 'email'`) and zero prior Google sign-in/sign-up audit rows.
 */
export function detectReplacedUnconfirmedEmail(input: ReplacedEmailCheckInput): boolean {
  if (!input.isGoogle || input.hasPriorGoogleAudit) return false;
  const hasEmailIdentity = (input.identities ?? []).some((i) => i?.provider === 'email');
  if (hasEmailIdentity) return false;
  return Boolean(input.confirmationSentAt) || input.hasEmailSignUpAudit;
}

/** Adds `?notice=email-replaced` to a relative redirect destination cleanly without touching origin. */
export function withEmailReplacedNotice(dest: string): string {
  try {
    const u = new URL(dest, 'http://localhost');
    u.searchParams.set('notice', 'email-replaced');
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return dest;
  }
}

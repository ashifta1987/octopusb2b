'use client';

import type { ReactNode } from 'react';
import { buttonClass, type ButtonVariant } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { NamedTabLink } from '@octopus/ui/components/named-tab-link';
import { useSiteUser } from './site-session';
import { CUSTOMER_PORTAL } from '@/lib/customer-portal';

/** The customer portal. Signed in or out, the shop is now a separate app, so
 *  there is no /login?next=/shop hop through this one any more. */
export const SIGN_IN_TO_SHOP = CUSTOMER_PORTAL;

/**
 * Every "Continue with Google" on the introduction site (Part 4.1): opens the Shop tab at CUSTOMER_PORTAL,
 * `target="octopus-shop"` (no rel=noopener; phones open in the same tab). Signed in: "Go to my shop", same place.
 * The shop is a separate app now, so signing in happens there and not in this one.
 * `data-cta="google"` lets the e2e check every one of them.
 */
export function GoogleCta({
  variant = 'primary',
  testId,
  className,
  fullWidth,
  look,
  children = 'Continue with Google',
}: {
  variant?: ButtonVariant;
  /** site v2: a full site button class (e.g. 'site-btn site-btn--on-ink') used instead of the ODS buttonClass */
  look?: string;
  testId?: string;
  className?: string;
  fullWidth?: boolean;
  children?: ReactNode;
}) {
  const user = useSiteUser();
  return (
    <NamedTabLink
      tab="shop"
      href={CUSTOMER_PORTAL}
      data-cta="google"
      data-testid={testId}
      className={cx(look ?? buttonClass(variant, 'md', fullWidth), look && fullWidth ? 'w-full' : undefined, className)}
    >
      {user ? 'Go to my shop' : children}
    </NamedTabLink>
  );
}

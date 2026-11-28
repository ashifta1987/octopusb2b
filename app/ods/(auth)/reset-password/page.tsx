import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Skeleton } from '@octopus/ui/components/states';
import { OdsAuthSplitShell } from '../_components/auth-split-shell';
import { OdsResetPasswordForm } from '../_components/reset-form';

export const metadata: Metadata = {
  title: 'Choose a new password',
  alternates: { canonical: '/reset-password' },
};

/** `/reset-password` — ODS landing page of the customer password reset link. */
export default function OdsResetPasswordPage() {
  return (
    <OdsAuthSplitShell testId="ods-reset-password">
      <Suspense fallback={<Skeleton className="h-44" label="Loading reset form" />}>
        <OdsResetPasswordForm />
      </Suspense>
    </OdsAuthSplitShell>
  );
}

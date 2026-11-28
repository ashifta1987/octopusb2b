import type { Metadata } from 'next';
import { OdsAuthSplitShell } from '../_components/auth-split-shell';
import { OdsForgotForm } from '../_components/forgot-form';

export const metadata: Metadata = {
  title: 'Forgot password',
  alternates: { canonical: '/forgot' },
};

/** `/forgot` — ODS customer password reset request. */
export default function OdsForgotPage() {
  return (
    <OdsAuthSplitShell testId="ods-forgot">
      <OdsForgotForm />
    </OdsAuthSplitShell>
  );
}

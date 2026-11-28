'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { requestCustomerReset, type ResetState } from '@/app/(auth)/actions';

export function OdsForgotForm() {
  const [state, action, pending] = useActionState<ResetState, FormData>(requestCustomerReset, null);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="m-0 text-[28px] leading-tight font-bold text-ods-navy">Reset your password</h1>
        <p className="m-0 mt-2 text-ods-body text-ods-slate">Enter the email you use for Octopus B2B. We send a link to choose a new password.</p>
      </div>

      {state?.sent ? (
        <div role="status" className="rounded-ods-control border border-ods-info bg-ods-info-tint px-4 py-4 text-ods-table text-ods-navy">
          If an account exists for that email, a reset link is on its way. The link works once and expires after 1 hour. Check your spam folder if it doesn’t arrive.
        </div>
      ) : (
        <form action={action} className="flex flex-col gap-4">
          <Field id="fe" label="Work email" required error={state?.error ?? undefined}>
            <Input name="email" type="email" required autoComplete="email" placeholder="you@company.com" />
          </Field>
          <Button type="submit" variant="primary" fullWidth loading={pending} loadingText="Sending…">
            Send reset link
          </Button>
        </form>
      )}

      <Link href="/login" className="inline-flex min-h-11 items-center self-start text-ods-small font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
        Back to sign in
      </Link>
    </div>
  );
}

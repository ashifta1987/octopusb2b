'use client';

import { useEffect } from 'react';
import { Button } from '@octopus/ui/components/button';
import { ErrorState } from '@octopus/ui/components/states';

/** Shared ODS error boundary view (customer comfortable or staff compact; white-label & accessible). */
export function OdsRouteError({
  error,
  reset,
  homeHref = '/',
  homeLabel = 'Go home',
}: {
  error: Error & { digest?: string };
  reset: () => void;
  homeHref?: string;
  homeLabel?: string;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-ods-content items-center justify-center px-ods-pad-page py-12" data-testid="ods-error-boundary">
      <div className="w-full max-w-lg rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card shadow-ods-card">
        <ErrorState
          headingLevel={2}
          title="We couldn’t load this page."
          description="Everything else still works. Try again, or go back to a safe page."
          onRetry={reset}
          action={
            <Button href={homeHref} variant="secondary">
              {homeLabel}
            </Button>
          }
        />
      </div>
    </div>
  );
}

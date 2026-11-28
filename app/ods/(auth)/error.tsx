'use client';

import { OdsRouteError } from '../_components/route-error';

export default function AuthError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/login" homeLabel="Back to sign in" />;
}

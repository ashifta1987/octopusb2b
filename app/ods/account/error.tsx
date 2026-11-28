'use client';

import { OdsRouteError } from '../_components/route-error';

export default function AccountError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/account" homeLabel="Back to My account" />;
}

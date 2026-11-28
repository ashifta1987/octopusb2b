'use client';

import { OdsRouteError } from '../_components/route-error';

export default function SiteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/" homeLabel="Back to home" />;
}

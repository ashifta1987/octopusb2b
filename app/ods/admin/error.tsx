'use client';

// ODS T10: ODS error boundary for /admin/*.
import { OdsRouteError } from '../_components/route-error';

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/office" homeLabel="Back to Back Office" />;
}

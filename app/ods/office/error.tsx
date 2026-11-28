'use client';

// ODS T10: ODS error boundary for /office/*.
import { OdsRouteError } from '../_components/route-error';

export default function OfficeError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/office" homeLabel="Back to Back Office" />;
}

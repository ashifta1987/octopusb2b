'use client';

// ODS T10: ODS error boundary for /staff/*.
import { OdsRouteError } from '../_components/route-error';

export default function StaffError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/staff/login" homeLabel="Back to staff sign in" />;
}

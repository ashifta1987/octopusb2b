'use client';

import { OdsRouteError } from '../_components/route-error';

export default function ShopError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <OdsRouteError error={error} reset={reset} homeHref="/shop" homeLabel="Back to shop" />;
}

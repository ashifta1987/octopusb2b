// ODS T9 · /office/dropship/ui-kit (staging-only UI kit reference). Replaces T8 re-export.
import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { isStaging } from '@/lib/core/account';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { UiKitClient } from '@/app/office/dropship/ui-kit/ui-kit-client';

export const metadata: Metadata = {
  title: 'Components and specs · Octopus Dropship design v2',
  robots: { index: false, follow: false },
};

async function GuardedUiKit() {
  if (!isStaging()) notFound();
  await requireDropshipV2Staff(false, '/office/dropship/ui-kit');
  return <UiKitClient />;
}

export default function OdsDropshipUiKitPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading UI kit…" />}>
      <GuardedUiKit />
    </Suspense>
  );
}

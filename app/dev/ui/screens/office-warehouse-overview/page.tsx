// Staging-only fixture (ODS T9 Batch 6 Part B): Warehouse OS overview, orders, evidence & reports.
import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { OdsThemeRoot } from '@octopus/ui/theme-root';
import { isStaging } from '@/lib/core/account';
import { WhOverviewFixture } from '../_office-wh-fixture';
import { WH_OVERVIEW_SCREENS, WH_SAMPLE_ROLES, type WhRole } from '../_office-wh-sample';

export const metadata: Metadata = {
  title: 'Warehouse overview · ODS screens (staging)',
  robots: { index: false, follow: false },
};

type SP = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default function Page({ searchParams }: { searchParams: SP }) {
  if (!isStaging()) notFound();
  return (
    <OdsThemeRoot density="comfortable" className="min-h-screen">
      <Suspense fallback={null}>
        <Content searchParams={searchParams} />
      </Suspense>
    </OdsThemeRoot>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  await connection();
  const s = first(sp.screen);
  const r = first(sp.role);
  const st = first(sp.state);
  const screen = (WH_OVERVIEW_SCREENS.find(([k]) => k === s)?.[0] ?? 'dashboard') as (typeof WH_OVERVIEW_SCREENS)[number][0];
  const role = (WH_SAMPLE_ROLES.find(([k]) => k === r)?.[0] ?? 'admin') as WhRole;
  return <WhOverviewFixture key={`${screen}-${role}-${st ?? ''}`} screen={screen} role={role} empty={st === 'empty'} />;
}

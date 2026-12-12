// ODS T9 · Back Office › Accounts › Accounting periods (migration 398). Finance viewers read; opening, closing and
// reopening need finance:approve. When 398 has not been applied the screen says so rather than failing.
import { Suspense } from 'react';
import { requireStaff, can } from '@/lib/auth';
import { PeriodsScreen, PERIODS_PATH } from './_components/periods-screen';
import { loadPeriods } from './_lib/data';

export const metadata = { title: 'Accounting periods' };

async function Content() {
  const s = await requireStaff('finance', 'view', PERIODS_PATH);
  const result = await loadPeriods();
  return <PeriodsScreen result={result} canManage={can(s, 'finance', 'approve')} />;
}

export default function OfficeAccountingPeriodsPage() {
  return (
    <Suspense fallback={<PeriodsScreen result={{ kind: 'loading' }} />}>
      <Content />
    </Suspense>
  );
}

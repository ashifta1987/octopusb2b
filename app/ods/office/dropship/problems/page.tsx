// ODS T9 · /office/dropship/problems (Order problems, StaffQueue.html). Replaces T8 re-export.
// Same guard (requireDropshipV2Staff), same getStaffBoard().
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { getStaffBoard } from '@/lib/dropship-problems';
import { ProblemsScreen } from '../_components/problems-screen';

export const metadata = { title: 'Order problems · Back office' };

export default function OdsDropshipProblemsPage(props: { searchParams: Promise<{ c?: string; tab?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading order problems…" data-testid="problems-loading" />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<{ c?: string; tab?: string }> }) {
  const { c, tab } = await searchParams;
  await requireDropshipV2Staff(false, '/office/dropship/problems');
  const board = await getStaffBoard();
  return <ProblemsScreen board={board} selected={c ?? null} tab={tab === 'reweigh' || tab === 'done' ? tab : 'open'} />;
}

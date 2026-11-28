// ODS T9 · /office/dropship/approvals (Supplier approvals). Replaces T8 re-export.
// Same guard (requireDropshipV2Staff), same getApprovalsPage / getApproval.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { rpcMessage } from '@/lib/dropship-ds6';
import { getApproval, getApprovalsPage, type ApprovalDetail, type ApprovalsPage } from '@/lib/dropship-ds14';
import { ApprovalsScreen } from '../_components/approvals-screen';
import { InlineNotice, SalesPageHead } from '../_components/ds-ods-ui';

export const metadata = { title: 'Supplier approvals · Back office' };

export default function OdsDropshipApprovalsPage(props: { searchParams: Promise<{ tab?: string; id?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading supplier approvals…" />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<{ tab?: string; id?: string }> }) {
  const sp = await searchParams;
  const access = await requireDropshipV2Staff(false, '/office/dropship/approvals');
  const tab = ['review', 'changes', 'approved', 'rejected'].includes(sp.tab ?? '') ? (sp.tab as string) : 'review';
  let page: ApprovalsPage | null = null;
  let detail: ApprovalDetail | null = null;
  let error: string | null = null;
  try {
    page = await getApprovalsPage(tab);
    if (sp.id && /^[0-9a-f-]{36}$/i.test(sp.id)) detail = await getApproval(sp.id);
  } catch (e) {
    error = rpcMessage(e);
  }
  if (!page) {
    return (
      <div className="grid min-w-0 gap-ods-gap" data-testid="staff-approvals-page">
        <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Supplier approvals' }]} title="Supplier approvals" />
        <InlineNotice tone="danger" role="alert" testId="approvals-error">
          <b>Approvals could not be loaded.</b> {error}
        </InlineNotice>
      </div>
    );
  }
  return <ApprovalsScreen tab={tab} page={page} detail={detail} canEdit={access.canEdit} />;
}

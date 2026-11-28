// ODS T9 · /office/dropship/suppliers (Partner suppliers). Replaces T8 re-export.
// Same guard (requireDropshipV2Staff), same getStaffSuppliers().
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { rpcMessage } from '@/lib/dropship-ds6';
import { getStaffSuppliers, type StaffSuppliers } from '@/lib/dropship-ds14';
import { SuppliersScreen } from '../_components/suppliers-screen';
import { InlineNotice, SalesPageHead } from '../_components/ds-ods-ui';

export const metadata = { title: 'Suppliers · Back office' };

export default function OdsDropshipSuppliersPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading partner suppliers…" />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const access = await requireDropshipV2Staff(false, '/office/dropship/suppliers');
  let data: StaffSuppliers | null = null;
  let error: string | null = null;
  try {
    data = await getStaffSuppliers();
  } catch (e) {
    error = rpcMessage(e);
  }
  if (!data) {
    return (
      <div className="grid min-w-0 gap-ods-gap" data-testid="staff-suppliers-page">
        <SalesPageHead crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Suppliers' }]} title="Suppliers" />
        <InlineNotice tone="danger" role="alert" testId="suppliers-error">
          <b>Suppliers could not be loaded.</b> {error}
        </InlineNotice>
      </div>
    );
  }
  return <SuppliersScreen data={data} canEdit={access.canEdit} />;
}

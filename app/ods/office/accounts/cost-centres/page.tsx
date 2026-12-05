// ODS T9 · Back Office › Accounts › Cost centres (migration 305). Same guard (finance:view), same report and recording forms
// as Admin › Finance › Cost centres.
import { DsPageHeader } from '@/components/dropship-ui';
import { CostCentresPage } from '@/app/admin/finance/cost-centres/page';

export const metadata = { title: 'Cost centres' };

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <div className="flex flex-col gap-5">
      <DsPageHeader title="Cost centres" subtitle="Dropshipping (the goods), Warehousing (holding and handling), Shipping (moving it): revenue, cost and margin for each." />
      <CostCentresPage searchParams={searchParams} basePath="/office/accounts/cost-centres" />
    </div>
  );
}

import Link from 'next/link';
import { requireStaff, can } from '@/lib/auth';
import { PageHeader, Notice } from '@/components/ui';
import { RmbRestoreForm } from './restore-form';

export const metadata = { title: 'Restore RMB prices' };

/** Admin › Bulk import › Restore RMB prices (owner spec §7): put listings back into CNY storage from the factory's RMB sheet. */
export default async function RmbRestorePage() {
  const s = await requireStaff('products', 'edit', '/admin/import/rmb-restore');
  const allowed = s.isAdmin || can(s, 'products', 'approve');
  return (
    <>
      <PageHeader title="Restore RMB prices" subtitle="Upload the China team's sheet of RMB prices per SKU. Each listing is stored in CNY exactly as quoted; buyers keep seeing US dollars, worked out automatically at the fixed rate." />
      <p className="text-sm mb-4"><Link href="/admin/import" className="text-coral-text font-semibold">← Bulk import</Link></p>
      <div className="mb-6">
        <Notice tone="blue">
          Columns: <span className="mono">sku, min_qty</span> and exactly one money column, which declares what the sheet holds:
          <span className="mono"> price_cny</span> = the published listing price per unit (restored as the listing price), or
          <span className="mono"> cost_cny</span> = the factory cost per unit (never written as a price). A sheet with both, or neither, is refused.
          Nothing is back-calculated: listings not in the sheet are left as they are.
          You see every change before anything is written, and each restored listing is recorded in the audit log.
        </Notice>
      </div>
      {allowed ? <RmbRestoreForm /> : <Notice tone="amber">Only an Admin or a product approver can restore RMB prices.</Notice>}
    </>
  );
}

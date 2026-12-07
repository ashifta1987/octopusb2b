// ODS T9 · Warehouse OS Client invoices route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { nowMs } from '@/components/admin/server';
import { createClient } from '@/lib/supabase/server';
import { lastClosedMonth, monthLabel, monthOptions, parseMonth, type InvoiceBoard, type InvoicePreview } from '@/lib/warehouse-w6';
import { requireInvoiceAccess } from '@/lib/warehouse-w6-server';
import { SalesPageHead } from '../_components/wh-header-ods';
import { InvoicesScreen } from '../_components/invoices-screen';
import { StaffCalculatorEmbed } from '@/components/pricing/staff-calculator-embed';

export const metadata = { title: 'Client invoices · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ month?: string; org?: string }> }) {
  const access = await requireInvoiceAccess('/office/warehouse/invoices');
  const sp = await searchParams;
  const now = nowMs();
  const options = monthOptions(now);
  const month = parseMonth(sp.month) && options.includes(parseMonth(sp.month)!) ? parseMonth(sp.month)! : lastClosedMonth(now);
  const org = /^[0-9a-f-]{36}$/i.test(sp.org ?? '') ? sp.org! : null;
  const sb = await createClient();
  const [boardRes, previewRes] = await Promise.all([
    sb.rpc('wh_invoice_board', { p_month: month }),
    org ? sb.rpc('wh_invoice_preview', { p_org: org, p_month: month }) : Promise.resolve({ data: null, error: null }),
  ]);
  if (boardRes.error) throw new Error(`Could not load the invoice run: ${boardRes.error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-invoices-page">
      <SalesPageHead
        crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Client invoices' }]}
        title="Client invoices"
        subtitle={`${monthLabel(month)} · one invoice per client and month, from real receiving, storage, pick and pack, packaging and returns. ${
          access.issue ? 'You can issue invoices (Finance).' : 'Finance issues the invoices; you can preview them.'
        }`}
        actions={
          <form method="get" className="flex items-end gap-2" data-testid="wh-inv-month-form">
            <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
              <span>Month</span>
              <select
                name="month"
                defaultValue={month.slice(0, 7)}
                aria-label="Month"
                className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
              >
                {options.map((m) => (
                  <option key={m} value={m.slice(0, 7)}>{monthLabel(m)}</option>
                ))}
              </select>
            </label>
            <button type="submit" className={buttonClass('secondary', 'sm')}>Show</button>
          </form>
        }
      />
      <InvoicesScreen
        board={boardRes.data as InvoiceBoard}
        preview={org && !previewRes.error ? (previewRes.data as InvoicePreview) : null}
        previewError={org && previewRes.error ? previewRes.error.message : null}
        month={month}
        canIssue={access.issue}
      />
      <StaffCalculatorEmbed
        code="H"
        title="Estimate — 3PL monthly simulator & invoice preview"
        initialInputs={{
          mode: org ? 'invoice_preview' : 'estimate',
          period: `${month.slice(0, 7)}-01`,
          days_in_month: 30,
          currency: 'USD',
        }}
      />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ month?: string; org?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

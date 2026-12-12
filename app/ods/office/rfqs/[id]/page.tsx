// ODS T9 · Back Office › Sales › RFQ record (Part 7.6 record pattern). Replaces the T8 re-export of
// app/office/rfqs/[id]/page.tsx inside the ODS Back Office frame. Same guard as today (requireStaff('requests','view')),
// same reads (rfq + quotes + supplier options + thread) plus all rfq_lines (audit C4, read-only), the customer name and
// the order it led to. Actions = today's: sendQuote (requests:create → RPC send_quote) in the quote drawer, and
// MessageForm → postMessage (RPC post_request_message) when requests:edit. Supplier names only with suppliers:view
// (the suppliers_staff RLS rule today's page relies on). Managed quotes use the scoped administrator review below.
import { loadSalesReview } from '../_lib/sales-review-data';
import { AccessReview } from '../../_components/access-review';
import { WorkflowPanel } from '../_components/workflow-panel';
import { AftercareReview } from '../_components/aftercare-review';
import { DispatchReview } from '../_components/dispatch-review';
import { WarehouseReview } from '../_components/warehouse-review';
import { QualityReview } from '../_components/quality-review';
import { PurchaseReview } from '../_components/purchase-review';
import { FinanceReview } from '../_components/finance-review';
import { SalesReview } from '../_components/sales-review';
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { requireStaff, can } from '@/lib/auth';
import { sendQuote } from '@/components/backoffice/quote-actions';
import { MessageForm } from '@/components/account/sourcing-forms';
import { getCurrencyContext } from '@/lib/currency';
import { nowMs as getNowMs } from '@/components/account/order-utils';
import { Card } from '@octopus/ui/components/card';
import { LinesGrid, QuotesPanel } from '../_components/rfq-grids';
import { FilesPanel, LoadError, MessagesPanel, OverviewPanel, RfqHeader, RfqRecordView, TimelinePanel, timelineItems } from '../_components/rfq-record';
import { isRecordTab, quoteFormGate, rfqPerms, type RecordTab } from '../_lib/rfq-core';
import { loadRfqQuotes, loadRfqRecord, loadRfqThread, loadSupplierOptions } from '../_lib/rfq-data';

export const metadata = { title: 'RFQ' };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default function OfficeRfqPage(props: Props) {
  return (
    <Suspense fallback={<Card title="Loading the request…" headingLevel={2} loading data-testid="rfq-record-loading" />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: Props) {
  const { id } = await params;
  const s = await requireStaff('requests', 'view', `/office/rfqs/${id}`);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const perms = rfqPerms((area, action) => can(s, area, action));
  const r = await loadRfqRecord(id);
  if (!r) notFound();
  const sp = await searchParams;
  const rawTab = first(sp.tab);
  const tab: RecordTab = isRecordTab(rawTab) ? rawTab : 'overview';
  const { managed, offer, stages, unavailable } = await loadSalesReview(r.id, s.isAdmin);
  const gate = managed ? { ok: false as const, reason: 'Use the current sourcing task above.' } : quoteFormGate(r.statusRaw, perms);
  const [quotes, thread, suppliers, cx] = await Promise.all([
    loadRfqQuotes(id, perms).catch(() => null),
    loadRfqThread(id).catch(() => null),
    // today's supplier options read; without suppliers:view RLS returns none, so it isn't asked at all
    gate.ok && perms.canSeeSuppliers ? loadSupplierOptions().catch(() => []) : Promise.resolve([]),
    getCurrencyContext(),
  ]);
  const lines = r.lines?.rows ?? [];
  return (
    <RfqRecordView
      tab={tab}
      counts={{ lines: lines.length, quotes: quotes?.length ?? null, messages: thread?.messages.length ?? null, files: thread?.files.length ?? null }}
      header={<><RfqHeader r={r} canOpenCustomer={perms.canOpenCustomer} canAddQuote={gate.ok} quoteHref="?tab=quotes&quote=new" quoteCount={quotes?.length ?? 0} />
        {unavailable?<p role="alert">Workflow unavailable. Refresh before creating a quotation.</p>:managed&&
          <WorkflowPanel key={r.id+stages.map(t=>t.id+t.status).join('-')+(first(sp.stage)??'')} stages={stages} requested={first(sp.stage)}
            panels={{
              'sales.prepare_quote':offer?<SalesReview key={String(offer.revision)+'-'+offer.status} rfq={r.id} refCode={r.code} title={r.title} offer={offer} />:null,
              'finance.clearance':<FinanceReview rfq={r.id} />,
              'procurement.review':<PurchaseReview rfq={r.id} />,
              'qc.inspect':<QualityReview rfq={r.id} />,
              'warehouse.receive':<WarehouseReview rfq={r.id} />,
              'logistics.dispatch':<DispatchReview rfq={r.id} />,
              'support.aftercare':<AftercareReview rfq={r.id} />,
            }}/>}
        {managed&&s.isAdmin&&can(s,'audit','view')&&<AccessReview key={r.id} rfq={r.id} />}
      </>}
      panels={{
        overview: <OverviewPanel r={r} />,
        lines: <LinesGrid rows={lines} fromLines={!!r.lines?.fromLines} currency={r.currency} />,
        quotes:
          quotes === null ? (
            <LoadError what="the quotes" />
          ) : (
            <>
            <QuotesPanel
              quotes={quotes}
              initialOpen={first(sp.quote) === 'new' && gate.ok}
              drawer={{
                rfq: { code: r.code, title: r.title, quantity: r.quantity, unit: r.unit, incoterm: r.incoterm, statusRaw: r.statusRaw },
                gate,
                canSeeSuppliers: perms.canSeeSuppliers,
                suppliers,
                currency: cx.currency,
                action: sendQuote.bind(null, r.id),
              }}
            />
            </>
          ),
        messages: <MessagesPanel thread={thread} canReply={perms.canReply} replyForm={<MessageForm kind="rfq" id={r.id} refCode={r.code} label="Reply to the customer" />} />,
        files: <FilesPanel thread={thread} />,
        timeline: <TimelinePanel items={timelineItems(r, quotes, thread, getNowMs())} />,
      }}
    />
  );
}

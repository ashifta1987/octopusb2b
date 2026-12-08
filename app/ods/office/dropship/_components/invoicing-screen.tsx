'use client';
// ODS T9 · Dropship invoicing screen (Part A Dropship staff).
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download, Search, X } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import type { InvoicesPage } from '@/lib/dropship-ds14';
import { fmtDay, usd } from '@/lib/dropship-ds14-shared';
import { DsPanel, DsScrollRegion, DsStatus, InlineNotice, KeyValueList, SalesPageHead } from './ds-ods-ui';

const DOC_TYPE_LABEL: Record<string, string> = {
  commercial_invoice: 'Invoice',
  credit_note: 'Credit note',
  statement: 'Statement',
};

export function InvoicingScreen({
  data,
  filters,
  basePath = '/office/dropship/invoicing',
}: {
  data: InvoicesPage;
  filters: { type: string; q: string; from: string; to: string; status: string };
  basePath?: string;
}) {
  const router = useRouter();
  const [f, setF] = useState(filters);
  const qs = (x: typeof f) => new URLSearchParams(Object.entries(x).filter(([, v]) => v)).toString();
  const total = data.rows.reduce(
    (s, r) => s + (r.type === 'credit_note' ? -1 : r.type === 'statement' ? 0 : 1) * Number(r.amount_cents ?? 0),
    0,
  );

  return (
    <div className="grid min-w-0 gap-4" data-testid="staff-invoicing-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Invoicing' }]}
        title="Invoicing"
        subtitle="Octopus Dropship invoices, credit notes and weekly statements."
        actions={
          <a
            href={`/office/dropship/invoicing/csv?${qs(filters)}`}
            className={actionClass('utility', 'solid', 'sm')}
            data-testid="invoicing-csv"
          >
            <Download className="act-i" aria-hidden="true" />
            Download CSV
          </a>
        }
      />

      <KpiStrip
        variant="cards"
        label="Invoicing figures"
        items={[
          { label: 'Documents shown', value: data.rows.length, hint: data.rows.length >= data.limit ? `Limit ${data.limit}` : undefined },
          { label: 'Invoices less credit notes', value: usd(total) },
          { label: 'Invoicing entity', value: data.entity?.legal_name ?? 'Not set' },
          { label: 'Currency', value: data.entity?.currency ?? 'Not set' },
        ]}
      />

      <DsPanel title="Invoicing entity" subtitle="Issues invoices to merchants" testId="invoicing-entity">
        {data.entity ? (
          <KeyValueList
            rows={[
              { label: 'Legal entity', value: data.entity.legal_name },
              { label: 'Tax ID', value: data.entity.tax_id || 'Not set' },
              { label: 'Registered in', value: data.entity.registered_in || 'Not set' },
              { label: 'Currency', value: data.entity.currency },
            ]}
          />
        ) : (
          <p className="m-0 text-ods-body text-ods-text">No default legal entity is set. Admins set it in Finance.</p>
        )}
        <p className="mt-3 mb-0 text-ods-small text-ods-slate">
          Read only. Number prefixes are OCT-DS (invoices), CN-DS (credit notes) and STMT-DS (statements). Tax by merchant country and the wallet top-up treatment are for your accountant to confirm; they are not configured here.
        </p>
      </DsPanel>

      <DsPanel>
        <form
          className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-6"
          role="search"
          aria-label="Filter invoices"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(`${basePath}?${qs(f)}`);
          }}
        >
          <Field label="Type" id="inv-type">
            <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
              <option value="">All</option>
              <option value="invoice">Invoices</option>
              <option value="credit_note">Credit notes</option>
              <option value="statement">Statements</option>
            </Select>
          </Field>
          <Field label="Number or merchant" id="inv-q">
            <Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          </Field>
          <Field label="From" id="inv-from">
            <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </Field>
          <Field label="To" id="inv-to">
            <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </Field>
          <Field label="Status" id="inv-status" hint="For example paid">
            <Input value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" intent="secondary" appearance="outline" iconStart={Search} size="sm">Filter</Button>
            <Button
              variant="secondary"
              intent="secondary"
              appearance="ghost"
              iconStart={X}
              size="sm"
              onClick={() => {
                setF({ type: '', q: '', from: '', to: '', status: '' });
                router.push(basePath);
              }}
            >
              Clear
            </Button>
          </div>
        </form>
      </DsPanel>

      {data.rows.length === 0 ? (
        <DsPanel>
          <EmptyState
            title="No documents match"
            description="Invoices, credit notes and statements appear here once merchants are charged. Plan fees are off today, so most lists start empty."
            headingLevel={2}
          />
        </DsPanel>
      ) : (
        <DsPanel
          title={`${data.rows.length} document${data.rows.length === 1 ? '' : 's'}`}
          subtitle={
            data.rows.length >= data.limit
              ? `Showing the newest ${data.limit}. Narrow the filters or download the CSV.`
              : `Invoices less credit notes: ${usd(total)}`
          }
          noPadding
          testId="invoicing-table"
        >
          <DsScrollRegion label="Invoicing documents">
            <table className="ds-tbl min-w-[720px]">
              <thead>
                <tr>
                  <th scope="col">Number</th>
                  <th scope="col">Type</th>
                  <th scope="col">Date</th>
                  <th scope="col">Merchant</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} data-testid="invoicing-row">
                    <td className="font-semibold text-ods-navy">{r.number}</td>
                    <td>
                      {DOC_TYPE_LABEL[r.type] ?? r.type}
                      {r.kind === 'plan_fee' ? ' · plan fee' : ''}
                    </td>
                    <td>{fmtDay(r.created_at)}</td>
                    <td>{r.merchant ?? '—'}</td>
                    <td className="num text-left">
                      {r.type === 'credit_note' ? '−' : ''}
                      {usd(r.amount_cents)} {r.currency}
                    </td>
                    <td>{r.status ? <DsStatus tone={r.status === 'paid' ? 'success' : 'neutral'}>{r.status}</DsStatus> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DsScrollRegion>
        </DsPanel>
      )}

      <InlineNotice tone="info" role="status">
        <strong className="text-ods-navy">Statements.</strong>{' '}
        The weekly STMT-DS statement lists every OCT-DS invoice and CN-DS credit note of the week. Plan-fee invoices appear on it automatically.
      </InlineNotice>
    </div>
  );
}

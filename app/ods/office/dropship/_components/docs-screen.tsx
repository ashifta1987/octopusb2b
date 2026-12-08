'use client';
// ODS T9 · Dropship product documents screen (Part A Dropship staff).
import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleX, Search, ShieldCheck, Upload, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { docStatusAction, linkDocAction, uploadDocAction } from '@/app/office/dropship/ds14-actions';
import type { DocsPage } from '@/lib/dropship-ds14';
import { DOC_KIND, DOC_STATUS, fmtDay } from '@/lib/dropship-ds14-shared';
import { dsToneFromLegacy } from '../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsPanel, DsScrollRegion, DsStatus, ODS_INPUT_CLS, SalesPageHead } from './ds-ods-ui';

export function DocsScreen({
  data,
  q,
  status,
  canEdit,
  basePath = '/office/dropship/docs',
}: {
  data: DocsPage;
  q: string;
  status: string;
  canEdit: boolean;
  basePath?: string;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [search, setSearch] = useState(q);
  const [filter, setFilter] = useState(status);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const done = (r: { ok: boolean; message?: string }, okText: string) => {
    setMsg(r.ok ? { ok: true, text: r.message ?? okText } : { ok: false, text: r.message ?? 'Could not save.' });
    if (r.ok) router.refresh();
  };

  const verifiedCount = data.docs.filter((d) => d.effective_status === 'verified').length;
  const pendingCount = data.docs.filter((d) => d.effective_status === 'pending').length;

  return (
    <div className="grid min-w-0 gap-4" data-testid="staff-docs-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Docs' }]}
        title="Docs"
        subtitle="Certificates, test reports and HS documents, linked to products."
      />

      <KpiStrip
        variant="cards"
        label="Document queue figures"
        items={[
          { label: 'Documents', value: data.docs.length },
          { label: 'Verified', value: verifiedCount },
          { label: 'Pending review', value: pendingCount },
          { label: 'Products in catalog', value: data.products.length },
        ]}
      />

      <DsFeedback msg={msg} testId="docs-msg" />

      {canEdit ? (
        <DsPanel
          title="Add a document"
          subtitle="PDF, PNG or JPG up to 10 MB. Files are kept in a private bucket and opened with a 60-second link."
          testId="docs-upload"
        >
          <form
            ref={form}
            className="grid items-end gap-3 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              start(async () => {
                const r = await uploadDocAction(fd);
                done(r, 'Document added.');
                if (r.ok) form.current?.reset();
              });
            }}
          >
            <Field label="Title" id="doc-upload-title">
              <Input name="title" required />
            </Field>
            <Field label="Type" id="doc-upload-kind">
              <Select name="kind" defaultValue="certificate">
                {Object.entries(DOC_KIND).map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </Select>
            </Field>
            <Field label="Product" id="doc-upload-product">
              <Select name="product_id" defaultValue="">
                <option value="">Link later</option>
                {data.products.map((p) => (
                  <option key={p.id} value={p.id}>{p.model_no} · {p.title}</option>
                ))}
              </Select>
            </Field>
            <Field label="Document number" id="doc-upload-number">
              <Input name="doc_number" />
            </Field>
            <Field label="Issued by" id="doc-upload-issuer">
              <Input name="issuer" />
            </Field>
            <Field label="Expires on" id="doc-upload-expires">
              <Input name="expires_on" type="date" />
            </Field>
            <div className="sm:col-span-2">
              <Field label="File" id="doc-upload-file">
                <input
                  id="doc-upload-file"
                  className={`${ODS_INPUT_CLS} py-1.5 file:mr-3 file:rounded-ods-control file:border-0 file:bg-ods-canvas file:px-2.5 file:py-1 file:text-ods-small file:font-semibold file:text-ods-navy`}
                  type="file"
                  name="file"
                  accept="application/pdf,image/png,image/jpeg"
                  required
                />
              </Field>
            </div>
            <div>
              <Button type="submit" intent="create" appearance="solid" iconStart={Upload} loading={pending}>Upload</Button>
            </div>
          </form>
        </DsPanel>
      ) : null}

      <DsPanel>
        <form
          className="grid items-end gap-3 sm:grid-cols-4"
          role="search"
          aria-label="Filter documents"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(`${basePath}?${new URLSearchParams(Object.entries({ q: search, status: filter }).filter(([, v]) => v)).toString()}`);
          }}
        >
          <Field label="Search title, product or model" id="doc-filter-q">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
          <Field label="Status" id="doc-filter-status">
            <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All</option>
              {Object.entries(DOC_STATUS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" intent="secondary" appearance="outline" iconStart={Search} size="sm">Filter</Button>
            <Button
              variant="secondary"
              intent="secondary"
              appearance="ghost"
              iconStart={X}
              size="sm"
              onClick={() => {
                setSearch('');
                setFilter('');
                router.push(basePath);
              }}
            >
              Clear
            </Button>
          </div>
        </form>
      </DsPanel>

      {data.docs.length === 0 ? (
        <DsPanel>
          <EmptyState
            title="No documents yet"
            description="Add certificates and test reports here, then link them to products. Batteries and electronics need one before they are published."
            headingLevel={2}
          />
        </DsPanel>
      ) : (
        <DsPanel title="Documents" noPadding testId="docs-table">
          <DsScrollRegion label="Product documents">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Document</th>
                  <th scope="col">Product</th>
                  <th scope="col">Status</th>
                  <th scope="col">Expires</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.docs.map((d) => {
                  const st = DOC_STATUS[d.effective_status] ?? DOC_STATUS.pending;
                  return (
                    <tr key={d.id} data-testid="doc-row">
                      <td className="font-semibold text-ods-navy">
                        <div>{d.title}</div>
                        <div className="text-ods-small font-normal text-ods-slate">
                          {DOC_KIND[d.kind]}
                          {d.doc_number ? ` · ${d.doc_number}` : ''}
                          {d.issuer ? ` · ${d.issuer}` : ''}
                        </div>
                        <DsInlineLink
                          href={`/office/dropship/docs/file/${d.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex min-h-11 min-w-11 items-center text-ods-table ods-tablet:min-h-8 ods-tablet:min-w-0"
                        >
                          Open<span className="sr-only"> {d.title}</span>
                        </DsInlineLink>
                      </td>
                      <td>
                        {canEdit ? (
                          <Select
                            aria-label={`Product for ${d.title}`}
                            value={d.product_id ?? ''}
                            onChange={(e) => start(async () => done(await linkDocAction(d.id, e.target.value || null), 'Link saved.'))}
                          >
                            <option value="">Not linked</option>
                            {data.products.map((p) => (
                              <option key={p.id} value={p.id}>{p.model_no} · {p.title}</option>
                            ))}
                          </Select>
                        ) : d.product ? (
                          `${d.model_no} · ${d.product}`
                        ) : (
                          'Not linked'
                        )}
                      </td>
                      <td>
                        <DsStatus tone={dsToneFromLegacy(st.tone)}>{st.label}</DsStatus>
                        {d.review_note ? <div className="mt-1 text-ods-small text-ods-slate">{d.review_note}</div> : null}
                      </td>
                      <td>{d.expires_on ? fmtDay(d.expires_on) : '—'}</td>
                      <td>
                        {canEdit ? (
                          <div className="flex flex-wrap items-end gap-2">
                            <Button
                              variant="secondary"
                              intent="verify"
                              appearance="soft"
                              iconStart={ShieldCheck}
                              size="sm"
                              disabled={d.status === 'verified'}
                              loading={pending}
                              aria-label={`Verify ${d.title}`}
                              onClick={() => start(async () => done(await docStatusAction(d.id, 'verified', ''), 'Verified.'))}
                            >
                              Verify
                            </Button>
                            <div className="w-[160px]">
                              <Field label="Reason" id={`doc-reason-${d.id}`}>
                                <Input
                                  aria-label={`Reason to reject ${d.title}`}
                                  value={notes[d.id] ?? ''}
                                  onChange={(e) => setNotes((n) => ({ ...n, [d.id]: e.target.value }))}
                                />
                              </Field>
                            </div>
                            <Button
                              variant="danger"
                              intent="destructive"
                              appearance="soft"
                              iconStart={CircleX}
                              size="sm"
                              loading={pending}
                              aria-label={`Reject ${d.title}`}
                              onClick={() => start(async () => done(await docStatusAction(d.id, 'rejected', notes[d.id] ?? ''), 'Rejected.'))}
                            >
                              Reject
                            </Button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        </DsPanel>
      )}
    </div>
  );
}

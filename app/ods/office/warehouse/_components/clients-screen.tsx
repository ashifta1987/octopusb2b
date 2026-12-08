'use client';
// ODS T9 · Warehouse OS Clients and applications screen (Part B).
import { useState, useTransition } from 'react';
import { CircleCheck, CircleX, Save, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { decideAction, saveChecksAction } from '@/app/office/warehouse/clients/actions';
import { fmtDate } from '@/lib/format';
import { KeyValueList } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, type Msg } from './wh-ods';

export type Application = {
  id: string;
  code: string;
  company: string;
  contact_name: string;
  email: string;
  phone: string | null;
  country: string | null;
  sells: string;
  orders_band: string;
  channels: string[];
  stock_route: string;
  has_batteries: boolean;
  has_liquids: boolean;
  preferred_warehouse: string | null;
  status: 'new' | 'in_review' | 'approved' | 'declined';
  check_documents: boolean;
  check_dangerous_goods: boolean;
  check_terms_sent: boolean;
  plan_code: string | null;
  decline_reason: string | null;
  decided_at: string | null;
  org_id: string | null;
  created_at: string;
};

export type Client = {
  org_id: string;
  plan_code: string;
  preferred_warehouse: string | null;
  status: string;
  created_at: string;
  organizations: { name: string } | null;
};

const BAND: Record<string, string> = { under_100: 'Under 100', '100_500': '100–500', '500_2000': '500–2,000', over_2000: 'Over 2,000' };
const ROUTE: Record<string, string> = { octopus_b2b: 'Octopus B2B', make_my_brand: 'Make My Brand', own_supplier: 'Own supplier', mixed: 'Mixed' };
const STATUS: Record<string, [string, 'info' | 'warning' | 'success' | 'danger']> = {
  new: ['New', 'info'],
  in_review: ['In review', 'warning'],
  approved: ['Approved', 'success'],
  declined: ['Declined', 'danger'],
};

function Review({ a, plans, canManage, warehouseNames }: {
  a: Application; plans: { code: string; name: string }[]; canManage: boolean; warehouseNames: Record<string, string>;
}) {
  const [docs, setDocs] = useState(a.check_documents);
  const [dg, setDg] = useState(a.check_dangerous_goods);
  const [terms, setTerms] = useState(a.check_terms_sent);
  const [plan, setPlan] = useState(a.plan_code ?? '');
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();

  const open = a.status === 'new' || a.status === 'in_review';
  const saved = a.check_documents && a.check_dangerous_goods && a.check_terms_sent && Boolean(a.plan_code);
  const dirty = docs !== a.check_documents || dg !== a.check_dangerous_goods || terms !== a.check_terms_sent || plan !== (a.plan_code ?? '');
  const why = !saved ? 'Tick every check, choose a plan and save first' : dirty ? 'Save the checks first' : undefined;
  const run = (p: Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      if (r.ok) after?.();
    });

  return (
    <div className="flex flex-col gap-4" data-testid={`wh-app-${a.code}`}>
      <WhPanel title={`${a.code} · ${a.company}`} actions={<WhStatus tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</WhStatus>}>
        <KeyValueList
          rows={[
            { label: 'Contact', value: `${a.contact_name} · ${a.email}${a.phone ? ` · ${a.phone}` : ''}` },
            { label: 'Country', value: a.country ?? '—' },
            { label: 'Sells', value: <span className="whitespace-pre-line">{a.sells}</span> },
            { label: 'Orders a month', value: BAND[a.orders_band] ?? a.orders_band },
            { label: 'Channels', value: a.channels.join(', ') || '—' },
            { label: 'Stock comes from', value: ROUTE[a.stock_route] ?? a.stock_route },
            { label: 'Dangerous goods', value: [a.has_batteries && 'Batteries', a.has_liquids && 'Liquids'].filter(Boolean).join(', ') || 'None declared' },
            { label: 'Preferred warehouse', value: a.preferred_warehouse ? (warehouseNames[a.preferred_warehouse] ?? a.preferred_warehouse) : 'Default' },
            { label: 'Sent', value: fmtDate(a.created_at, true) },
            ...(a.decline_reason ? [{ label: 'Declined because', value: a.decline_reason }] : []),
            ...(a.status === 'approved' ? [{ label: 'Portal', value: a.org_id ? 'Open' : 'Opens when they sign in with this email' }] : []),
          ]}
        />
      </WhPanel>

      {open && canManage ? (
        <WhPanel title="Checks" testId="wh-app-checks">
          <div className="flex flex-col gap-2">
            <Checkbox label="Company documents checked" checked={docs} onCheckedChange={setDocs} />
            <Checkbox
              label={`Dangerous goods checked${a.has_batteries || a.has_liquids ? ' (safety data sheets received)' : ''}`}
              checked={dg}
              onCheckedChange={setDg}
            />
            <Checkbox label="Terms sent to the client" checked={terms} onCheckedChange={setTerms} />
            <div className="max-w-[260px]">
              <Field label="Rate plan" id={`wh-app-plan-${a.id}`}>
                <Select value={plan} onChange={(e) => setPlan(e.target.value)}>
                  <option value="">Choose a plan</option>
                  {plans.map((p) => (
                    <option key={p.code} value={p.code}>{p.name}</option>
                  ))}
                </Select>
              </Field>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-start gap-2">
            <Button
              variant="secondary"
              intent="success"
              appearance="outline"
              iconStart={Save}
              size="sm"
              disabled={pending || !dirty}
              disabledReason={!dirty ? 'No changes' : undefined}
              data-testid="wh-app-save"
              onClick={() => run(saveChecksAction(a.id, { documents: docs, dangerous: dg, terms, plan: plan || null }))}
            >
              Save checks
            </Button>
            <Button
              intent="success"
              appearance="solid"
              iconStart={CircleCheck}
              size="sm"
              disabled={pending || Boolean(why)}
              disabledReason={why}
              data-testid="wh-app-approve"
              onClick={() => run(decideAction(a.id, 'approve'))}
            >
              Approve
            </Button>
            {declining ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(decideAction(a.id, 'decline', reason), () => setDeclining(false));
                }}
              >
                <Field label="Why is it declined?" id={`wh-app-dec-${a.id}`}>
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
                </Field>
                <Button
                  type="submit"
                  variant="danger"
                  intent="destructive"
                  appearance="solid"
                  iconStart={CircleX}
                  size="sm"
                  disabled={pending || !reason.trim()}
                  disabledReason={!reason.trim() ? 'Enter a reason' : undefined}
                >
                  Decline
                </Button>
                <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setDeclining(false)}>Cancel</Button>
              </form>
            ) : (
              <Button
                variant="secondary"
                intent="destructive"
                appearance="outline"
                iconStart={CircleX}
                size="sm"
                disabled={pending}
                onClick={() => {
                  setDeclining(true);
                  setReason('');
                }}
                data-testid="wh-app-decline"
              >
                Decline
              </Button>
            )}
          </div>
        </WhPanel>
      ) : null}

      {open && !canManage ? <p className="m-0 text-ods-small text-ods-slate">Only warehouse admins review applications.</p> : null}
      <MsgLine msg={msg} testId="wh-app-msg" />
    </div>
  );
}

export function ClientsScreen({ apps, clients, plans, canManage, warehouseNames }: {
  apps: Application[];
  clients: Client[];
  plans: { code: string; name: string }[];
  canManage: boolean;
  warehouseNames: Record<string, string>;
}) {
  const [filter, setFilter] = useState<'open' | 'approved' | 'declined'>('open');
  const [sel, setSel] = useState<string | null>(null);
  const list = apps.filter((a) => (filter === 'open' ? a.status === 'new' || a.status === 'in_review' : a.status === filter));
  const current = apps.find((a) => a.id === sel) ?? list[0] ?? null;
  const planName = Object.fromEntries(plans.map((p) => [p.code, p.name]));

  return (
    <div className="grid min-w-0 gap-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter applications">
        {([['open', 'New and in review'], ['approved', 'Approved'], ['declined', 'Declined']] as const).map(([k, l]) => {
          const active = filter === k;
          const count = apps.filter((a) => (k === 'open' ? a.status === 'new' || a.status === 'in_review' : a.status === k)).length;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setFilter(k);
                setSel(null);
              }}
              data-testid={`wh-app-filter-${k}`}
              className={`inline-flex min-h-ods-control items-center gap-1.5 rounded-ods-pill border px-3.5 text-ods-table font-semibold whitespace-nowrap transition-colors ${
                active
                  ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
                  : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
              }`}
            >
              {l} ({count})
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[1fr_1.2fr]">
        <WhPanel title="Applications" noPadding>
          {list.length === 0 ? (
            <div className="p-4">
              <EmptyState title="Nothing here" description="New applications from the public Apply page appear here." headingLevel={3} />
            </div>
          ) : (
            <ul className="m-0 list-none p-0">
              {list.map((a) => {
                const isSelected = current?.id === a.id;
                return (
                  <li key={a.id} className="border-b border-ods-line last:border-0">
                    <button
                      type="button"
                      onClick={() => setSel(a.id)}
                      aria-current={isSelected ? 'true' : undefined}
                      className={`min-h-11 w-full px-4 py-3 text-left transition-colors ${
                        isSelected ? 'bg-ods-blue-tint' : 'hover:bg-ods-canvas'
                      }`}
                      data-testid={`wh-app-row-${a.code}`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold text-ods-navy">{a.company}</span>
                        <WhStatus tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</WhStatus>
                      </div>
                      <div className="text-ods-small text-ods-slate">
                        <span className="font-mono">{a.code}</span> · {a.email} · {fmtDate(a.created_at)}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </WhPanel>

        <div>
          {current ? (
            <Review key={current.id} a={current} plans={plans} canManage={canManage} warehouseNames={warehouseNames} />
          ) : null}
        </div>
      </div>

      <WhPanel title={`Clients (${clients.length})`} noPadding testId="wh-clients">
        {clients.length === 0 ? (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No approved clients yet.</p>
        ) : (
          <WhScrollRegion label="Warehouse clients">
            <table className="ds-tbl min-w-[620px]">
              <thead>
                <tr>
                  <th scope="col">Company</th>
                  <th scope="col">Plan</th>
                  <th scope="col">Preferred warehouse</th>
                  <th scope="col">Status</th>
                  <th scope="col">Since</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.org_id}>
                    <td className="font-semibold text-ods-navy">{c.organizations?.name ?? '—'}</td>
                    <td>{planName[c.plan_code] ?? c.plan_code}</td>
                    <td>{c.preferred_warehouse ? (warehouseNames[c.preferred_warehouse] ?? c.preferred_warehouse) : '—'}</td>
                    <td>
                      <WhStatus tone={c.status === 'active' ? 'success' : 'warning'}>
                        {c.status === 'active' ? 'Active' : c.status}
                      </WhStatus>
                    </td>
                    <td>{fmtDate(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        )}
      </WhPanel>
    </div>
  );
}

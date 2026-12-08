'use client';
// ODS T9 · Warehouse OS Users and roles screen (Part B).
import { useState, useTransition } from 'react';
import { CirclePause, Plus, RotateCcw, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { addStaffAction, restoreAction, setRoleAction, suspendAction } from '@/app/office/warehouse/actions';
import { fmtDate } from '@/lib/format';
import type { WarehouseOption } from '@/lib/warehouse';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, type Msg } from './wh-ods';

export type StaffRow = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  warehouse_code: string;
  warehouse_name: string;
  role: string;
  suspended_at: string | null;
  suspend_reason: string | null;
  created_at: string;
};

export type Capability = { role: string; action: string; label: string; sort: number };

const ROLES = ['packer', 'receiver', 'supervisor', 'admin'] as const;
const LABEL: Record<string, string> = { packer: 'Packer', receiver: 'Receiver', supervisor: 'Supervisor', admin: 'Admin' };

export function UsersScreen({ rows, capabilities, warehouses, manageable, me, isCompanyAdmin }: {
  rows: StaffRow[];
  capabilities: Capability[];
  warehouses: WarehouseOption[];
  manageable: string[];
  me: string;
  isCompanyAdmin: boolean;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [suspending, setSuspending] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const run = (p: Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      if (r.ok) after?.();
    });

  const actions = [...new Map(capabilities.map((c) => [c.action, c])).values()].sort((a, b) => a.sort - b.sort);

  return (
    <div className="grid min-w-0 gap-5">
      <WhPanel title="People" noPadding testId="wh-staff">
        {rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No one added yet"
              description="Add the first person below. Company admins can open every warehouse without being added."
              headingLevel={3}
            />
          </div>
        ) : (
          <WhScrollRegion label="Warehouse staff">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Warehouse</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const key = `${r.user_id}:${r.warehouse_code}`;
                  const can = manageable.includes(r.warehouse_code) && r.user_id !== me && (r.role !== 'admin' || isCompanyAdmin);
                  return (
                    <tr key={key} data-testid={`wh-staff-${r.email}`}>
                      <td>
                        <div className="font-semibold text-ods-navy">{r.full_name ?? '—'}</div>
                        <div className="text-ods-small text-ods-slate">{r.email}</div>
                      </td>
                      <td>{r.warehouse_name}</td>
                      <td>
                        {can && !r.suspended_at ? (
                          <Select
                            aria-label={`Role for ${r.email}`}
                            value={r.role}
                            disabled={pending}
                            onChange={(e) => run(setRoleAction(r.user_id, r.warehouse_code, e.target.value))}
                          >
                            {ROLES.filter((x) => x !== 'admin' || isCompanyAdmin || r.role === 'admin').map((x) => (
                              <option key={x} value={x}>{LABEL[x]}</option>
                            ))}
                          </Select>
                        ) : (
                          LABEL[r.role] ?? r.role
                        )}
                      </td>
                      <td>
                        {r.suspended_at ? (
                          <>
                            <WhStatus tone="danger">Suspended</WhStatus>
                            <div className="mt-1 text-ods-small text-ods-slate">
                              {fmtDate(r.suspended_at)} · {r.suspend_reason}
                            </div>
                          </>
                        ) : (
                          <WhStatus tone="success">Active</WhStatus>
                        )}
                      </td>
                      <td>
                        {can ? (
                          r.suspended_at ? (
                            <Button variant="secondary" intent="success" appearance="soft" iconStart={RotateCcw} size="sm" disabled={pending} onClick={() => run(restoreAction(r.user_id, r.warehouse_code))}>
                              Restore
                            </Button>
                          ) : suspending === key ? (
                            <form
                              className="flex flex-wrap items-end gap-2"
                              onSubmit={(e) => {
                                e.preventDefault();
                                run(suspendAction(r.user_id, r.warehouse_code, reason), () => setSuspending(null));
                              }}
                            >
                              <Field label="Reason" id={`wh-usr-sus-${r.user_id}-${r.warehouse_code}`}>
                                <Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
                              </Field>
                              <Button
                                type="submit"
                                variant="danger"
                                intent="warning"
                                appearance="solid"
                                iconStart={CirclePause}
                                size="sm"
                                disabled={pending || !reason.trim()}
                                disabledReason={!reason.trim() ? 'Enter a reason' : undefined}
                              >
                                Suspend
                              </Button>
                              <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setSuspending(null)}>Cancel</Button>
                            </form>
                          ) : (
                            <Button
                              variant="secondary"
                              intent="warning"
                              appearance="soft"
                              iconStart={CirclePause}
                              size="sm"
                              disabled={pending}
                              onClick={() => {
                                setSuspending(key);
                                setReason('');
                              }}
                            >
                              Suspend
                            </Button>
                          )
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </WhScrollRegion>
        )}
      </WhPanel>

      {warehouses.length > 0 ? (
        <WhPanel
          title="Add a person"
          subtitle="They need a staff account first (Admin › Staff & roles). A person can be added once per warehouse."
          testId="wh-add-staff"
        >
          <form
            className="grid grid-cols-1 items-end gap-3 md:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              run(addStaffAction(fd));
            }}
          >
            <Field label="Work email" id="wh-add-usr-email">
              <Input name="email" type="email" required />
            </Field>
            <Field label="Warehouse" id="wh-add-usr-wh">
              <Select name="warehouse" defaultValue={warehouses[0]?.code}>
                {warehouses.map((w) => (
                  <option key={w.code} value={w.code}>{w.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Role" id="wh-add-usr-role">
              <Select name="role" defaultValue="packer">
                {ROLES.filter((x) => x !== 'admin' || isCompanyAdmin).map((x) => (
                  <option key={x} value={x}>{LABEL[x]}</option>
                ))}
              </Select>
            </Field>
            <Button type="submit" intent="create" appearance="solid" iconStart={Plus} size="sm" disabled={pending} data-testid="wh-add-submit">
              Add person
            </Button>
          </form>
        </WhPanel>
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">Only warehouse admins can add or change people.</p>
      )}

      <MsgLine msg={msg} testId="wh-users-msg" />

      <WhPanel title="What each role can do" noPadding testId="wh-roles-table">
        <WhScrollRegion label="Warehouse role capabilities">
          <table className="ds-tbl min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Action</th>
                {ROLES.map((r) => (
                  <th key={r} scope="col">{LABEL[r]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {actions.map((a) => (
                <tr key={a.action}>
                  <td>{a.label}</td>
                  {ROLES.map((r) => {
                    const yes = capabilities.some((c) => c.role === r && c.action === a.action);
                    return (
                      <td key={r}>
                        {yes ? (
                          <span className="font-semibold text-ods-success">
                            Yes<span className="sr-only">, {LABEL[r]} can {a.label.toLowerCase()}</span>
                          </span>
                        ) : (
                          <span className="text-ods-slate">No</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
        <p className="m-0 border-t border-ods-line px-4 py-3 text-ods-small text-ods-slate">
          Rate and carrier-rule changes always need a second person to approve.
        </p>
      </WhPanel>
    </div>
  );
}

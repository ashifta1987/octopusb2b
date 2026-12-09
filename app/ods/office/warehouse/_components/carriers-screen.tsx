'use client';
// ODS T9 · Warehouse OS Carriers and rules screen (Part B). Reuses HeldResults pattern.
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, CircleCheck, CircleMinus, CirclePause, CircleX, FileInput, Plus, RefreshCw, Save, Send, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import {
  decideRulesAction,
  importCarrierServicesAction,
  listCarrierProductsAction,
  proposeRulesAction,
  saveCarrierAccountAction,
  saveCarrierServiceAction,
  testCarrierAccountAction,
  type CarrierProduct,
  type RuleInput,
} from '@/app/office/warehouse/w4-actions';
import {
  PRODUCT_TYPES,
  PRODUCT_TYPE_LABEL,
  parseCountries,
  pickService,
  ruleText,
  type ProductType,
  type RuleDraft,
  type ServiceForRules,
} from '@/lib/carriers/rules';
import { fmtWh } from '@/lib/warehouse-inbound';
import {
  CARRIERS,
  CARRIER_LABEL,
  LEVELS,
  LEVEL_LABEL,
  VERSION_STATUS,
  grams,
  type CarrierAccount,
  type CarrierStation,
  type CarriersBoard,
  type RuleVersion,
} from '@/lib/warehouse-w4';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';
import { carrierCredentialNames } from '@/lib/carriers/types';

function servicesOf(st: CarrierStation): ServiceForRules[] {
  return st.accounts.flatMap((a) =>
    a.services.map((s) => ({
      id: s.id,
      name: `${s.name} (${CARRIER_LABEL[a.carrier]})`,
      active: s.active,
      accountActive: a.active,
      accountName: a.name,
      sandbox: a.mode === 'sandbox',
      accepts_battery: s.accepts_battery,
      accepts_liquid: s.accepts_liquid,
      accepts_magnet: s.accepts_magnet,
      max_weight_g: s.max_weight_g,
    })),
  );
}

type Limits = { level: string; max: string; battery: boolean; liquid: boolean; magnet: boolean };
const NO_LIMITS: Limits = { level: 'standard', max: '', battery: false, liquid: false, magnet: true };

function LimitFields({ v, set, idp }: { v: Limits; set: (v: Limits) => void; idp: string }) {
  return (
    <>
      <div className="w-[140px]">
        <Field label="Level" id={`${idp}-lvl`}>
          <Select value={v.level} onChange={(e) => set({ ...v, level: e.target.value })}>
            {LEVELS.map((l) => (
              <option key={l} value={l}>{LEVEL_LABEL[l]}</option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="w-[160px]">
        <Field label="Maximum weight (g)" id={`${idp}-max`}>
          <Input inputMode="numeric" value={v.max} onChange={(e) => set({ ...v, max: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
        </Field>
      </div>
      <Checkbox label="Takes batteries" checked={v.battery} onCheckedChange={(b) => set({ ...v, battery: b })} />
      <Checkbox label="Takes liquids" checked={v.liquid} onCheckedChange={(b) => set({ ...v, liquid: b })} />
      <Checkbox label="Takes magnets" checked={v.magnet} onCheckedChange={(b) => set({ ...v, magnet: b })} />
    </>
  );
}

/** Import services: load the carrier's own product list, tick the ones to use, set our limits once for the batch. */
function ImportServices({ a }: { a: CarrierAccount }) {
  const { pending, msg, run } = useRun();
  const [list, setList] = useState<CarrierProduct[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [lim, setLim] = useState<Limits>(NO_LIMITS);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (list ?? []).filter((p) => !t || p.code.toLowerCase().includes(t) || p.name.toLowerCase().includes(t));
  }, [list, q]);
  const toggle = (code: string, on: boolean) => {
    const n = new Set(picked);
    if (on) n.add(code); else n.delete(code);
    setPicked(n);
  };
  return (
    <details data-testid={`wh-import-${a.id}`}>
      <summary className="flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-info underline underline-offset-2">
        Import services from {CARRIER_LABEL[a.carrier]}
      </summary>
      <div className="mt-2 flex flex-col gap-3">
        {list === null ? (
          <div>
            <Button variant="secondary" intent="utility" appearance="soft" iconStart={RefreshCw} size="sm" disabled={pending} data-testid={`wh-import-load-${a.id}`}
              onClick={() => run(() => listCarrierProductsAction(a.id), (r) => { setList((r.data as CarrierProduct[]) ?? []); setPicked(new Set()); })}>
              Load the carrier’s services
            </Button>
          </div>
        ) : (
          <>
            <div className="w-[260px]">
              <Field label="Find a service" id={`wh-import-q-${a.id}`}>
                <Input value={q} maxLength={60} onChange={(e) => setQ(e.target.value)} placeholder="Code or name" />
              </Field>
            </div>
            <WhScrollRegion label={`${CARRIER_LABEL[a.carrier]} services to import`}>
              <ul className="m-0 flex max-h-[320px] list-none flex-col gap-1 overflow-y-auto p-0">
                {shown.map((p) => (
                  <li key={p.code} data-testid={`wh-import-item-${p.code}`}>
                    <Checkbox
                      label={`${p.name} · ${p.code}`}
                      checked={p.added || picked.has(p.code)}
                      disabled={p.added}
                      disabledReason={p.added ? 'Already added to this account' : undefined}
                      onCheckedChange={(v) => toggle(p.code, v)}
                    />
                  </li>
                ))}
                {shown.length === 0 ? <li className="text-ods-small text-ods-slate">No service matches.</li> : null}
              </ul>
            </WhScrollRegion>
            <p className="m-0 text-ods-small text-ods-slate">
              The carrier gives the code and name only. Set our limits for the services you tick; you can change each one afterwards.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <LimitFields v={lim} set={setLim} idp={`wh-import-${a.id}`} />
              <Button intent="utility" appearance="solid" iconStart={FileInput} size="sm" disabled={pending || picked.size === 0} disabledReason={picked.size === 0 ? 'Tick at least one service' : undefined}
                data-testid={`wh-import-submit-${a.id}`}
                onClick={() => run(() => importCarrierServicesAction({
                  accountId: a.id,
                  items: (list ?? []).filter((p) => picked.has(p.code)).map((p) => ({ code: p.code, name: p.name })),
                  level: lim.level, maxWeightG: lim.max, battery: lim.battery, liquid: lim.liquid, magnet: lim.magnet,
                }), () => { setList(null); setPicked(new Set()); setQ(''); })}>
                Import {picked.size || ''} selected
              </Button>
            </div>
          </>
        )}
        <MsgLine msg={msg} testId={`wh-import-msg-${a.id}`} />
      </div>
    </details>
  );
}

/** Change one service's own limits (level, maximum weight, batteries/liquids/magnets) — e.g. after importing it. */
function EditService({ a, x }: { a: CarrierAccount; x: CarrierAccount['services'][number] }) {
  const { pending, msg, run } = useRun();
  const [v, setV] = useState<Limits>({
    level: x.level, max: x.max_weight_g ? String(x.max_weight_g) : '', battery: x.accepts_battery, liquid: x.accepts_liquid, magnet: x.accepts_magnet !== false,
  });
  return (
    <details data-testid={`wh-service-edit-${x.code}`}>
      <summary className="cursor-pointer text-ods-small font-semibold text-ods-info underline underline-offset-2">
        Edit limits<span className="sr-only"> {x.name}</span>
      </summary>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <LimitFields v={v} set={setV} idp={`wh-svc-edit-${x.id}`} />
        <Button intent="success" appearance="solid" iconStart={Save} size="sm" disabled={pending} onClick={() => run(() => saveCarrierServiceAction({
          accountId: a.id, id: x.id, code: x.code, name: x.name, level: v.level, maxWeightG: v.max,
          battery: v.battery, liquid: v.liquid, magnet: v.magnet, active: x.active,
        }))}>
          Save
        </Button>
      </div>
      <MsgLine msg={msg} testId={`wh-service-edit-msg-${x.id}`} />
    </details>
  );
}

function AccountRow({ a, wh, canManage, credentialsOk, staging }: {
  a: CarrierAccount; wh: string; canManage: boolean; credentialsOk: boolean; staging: boolean;
}) {
  const { pending, msg, run } = useRun();
  const [s, setS] = useState({ code: '', name: '', level: 'standard', max: '', battery: false, liquid: false, magnet: true });
  const why = !s.code.trim() ? 'Enter the carrier’s product code' : !s.name.trim() ? 'Name the service' : undefined;
  const toggle = () =>
    run(() =>
      saveCarrierAccountAction({
        warehouse: wh,
        id: a.id,
        carrier: a.carrier,
        name: a.name,
        mode: a.mode,
        credentialEnv: a.credential_env ?? '',
        active: !a.active,
      }),
    );

  return (
    <li className="flex flex-col gap-3 rounded-ods-card border border-ods-line bg-ods-canvas p-4" data-testid={`wh-account-${a.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ods-navy">{a.name}</span>
        <span className="text-ods-small text-ods-slate">{CARRIER_LABEL[a.carrier]}</span>
        {a.mode === 'sandbox' ? <WhStatus tone="warning">Sandbox · test labels only</WhStatus> : <WhStatus tone="info">Live</WhStatus>}
        {!a.active ? <WhStatus tone="neutral">Switched off</WhStatus> : null}
        {a.mode === 'live' ? (
          credentialsOk ? (
            <WhStatus tone="success">Server credentials found</WhStatus>
          ) : (
            <WhStatus tone="danger">{`Not connected: set ${carrierCredentialNames(a.carrier, a.credential_env)} on the server`}</WhStatus>
          )
        ) : null}
        {a.mode === 'sandbox' && !staging ? <WhStatus tone="danger">Sandbox does not work here</WhStatus> : null}
        {canManage ? (
          <Button variant="secondary" intent="verify" appearance="soft" iconStart={ShieldCheck} size="sm" disabled={pending} onClick={() => run(() => testCarrierAccountAction(a.id))} data-testid={`wh-account-test-${a.id}`}>
            Test connection<span className="sr-only"> {a.name}</span>
          </Button>
        ) : null}
      </div>

      {a.last_check_at ? (
        <p className={`m-0 text-ods-small ${a.last_check_ok ? 'text-ods-success' : 'text-ods-danger'}`} data-testid={`wh-account-check-${a.id}`}>
          {a.last_check_ok ? 'Last test worked' : 'Last test failed'} · {fmtWh(a.last_check_at)}
          {a.last_check_message ? ` · ${a.last_check_message}` : ''}
        </p>
      ) : null}

      {a.services.length === 0 ? (
        <p className="m-0 text-ods-small text-ods-slate">No services yet.</p>
      ) : (
        <WhScrollRegion label={`${a.name} services`}>
          <table className="ds-tbl min-w-[700px]">
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col">Code</th>
                <th scope="col">Level</th>
                <th scope="col">Up to</th>
                <th scope="col">Batteries</th>
                <th scope="col">Liquids</th>
                <th scope="col">Magnets</th>
                <th scope="col">State</th>
                {canManage ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {a.services.map((x) => (
                <tr key={x.id} data-testid={`wh-service-${x.code}`}>
                  <td>{x.name}</td>
                  <td className="font-mono">{x.code}</td>
                  <td>{LEVEL_LABEL[x.level]}</td>
                  <td className="tabular-nums">{x.max_weight_g ? grams(x.max_weight_g) : 'Any weight'}</td>
                  <td>{x.accepts_battery ? 'Yes' : 'No'}</td>
                  <td>{x.accepts_liquid ? 'Yes' : 'No'}</td>
                  <td>{x.accepts_magnet === false ? 'No' : 'Yes'}</td>
                  <td><WhStatus tone={x.active ? 'success' : 'neutral'}>{x.active ? 'In use' : 'Off'}</WhStatus></td>
                  {canManage ? (
                    <td>
                      <Button
                        variant="link"
                        intent={x.active ? 'warning' : 'success'}
                        appearance="soft"
                        iconStart={x.active ? CirclePause : CircleCheck}
                        size="sm"
                        disabled={pending}
                        onClick={() =>
                          run(() =>
                            saveCarrierServiceAction({
                              accountId: a.id,
                              id: x.id,
                              code: x.code,
                              name: x.name,
                              level: x.level,
                              maxWeightG: x.max_weight_g ? String(x.max_weight_g) : '',
                              battery: x.accepts_battery,
                              liquid: x.accepts_liquid,
                              magnet: x.accepts_magnet !== false,
                              active: !x.active,
                            }),
                          )
                        }
                      >
                        {x.active ? 'Switch off' : 'Switch on'}
                        <span className="sr-only"> {x.name}</span>
                      </Button>
                      <EditService a={a} x={x} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      )}

      {canManage && a.mode === 'live' && credentialsOk ? <ImportServices a={a} /> : null}

      {canManage ? (
        <details>
          <summary className="flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-info underline underline-offset-2">
            Add a service to {a.name} by hand
          </summary>
          <form
            className="mt-2 flex flex-wrap items-end gap-3"
            data-testid={`wh-service-form-${a.id}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (!why) {
                run(
                  () =>
                    saveCarrierServiceAction({
                      accountId: a.id,
                      id: null,
                      code: s.code,
                      name: s.name,
                      level: s.level,
                      maxWeightG: s.max,
                      battery: s.battery,
                      liquid: s.liquid,
                      magnet: s.magnet,
                      active: true,
                    }),
                  () => setS({ code: '', name: '', level: 'standard', max: '', battery: false, liquid: false, magnet: true }),
                );
              }
            }}
          >
            <div className="w-[150px]">
              <Field label="Product code" id={`wh-svc-code-${a.id}`}>
                <Input value={s.code} maxLength={40} onChange={(e) => setS({ ...s, code: e.target.value })} />
              </Field>
            </div>
            <div className="w-[200px]">
              <Field label="Service name" id={`wh-svc-name-${a.id}`}>
                <Input value={s.name} maxLength={80} onChange={(e) => setS({ ...s, name: e.target.value })} />
              </Field>
            </div>
            <div className="w-[140px]">
              <Field label="Level" id={`wh-svc-lvl-${a.id}`}>
                <Select value={s.level} onChange={(e) => setS({ ...s, level: e.target.value })}>
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>{LEVEL_LABEL[l]}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="w-[160px]">
              <Field label="Maximum weight (g)" id={`wh-svc-max-${a.id}`}>
                <Input inputMode="numeric" value={s.max} onChange={(e) => setS({ ...s, max: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
              </Field>
            </div>
            <Checkbox label="Takes batteries" checked={s.battery} onCheckedChange={(v) => setS({ ...s, battery: v })} />
            <Checkbox label="Takes liquids" checked={s.liquid} onCheckedChange={(v) => setS({ ...s, liquid: v })} />
            <Checkbox label="Takes magnets" checked={s.magnet} onCheckedChange={(v) => setS({ ...s, magnet: v })} />
            <Button
              type="submit"
              intent="create"
              appearance="solid"
              iconStart={Plus}
              size="sm"
              disabled={pending || Boolean(why)}
              disabledReason={s.code || s.name ? why : undefined}
              data-testid={`wh-service-submit-${a.id}`}
            >
              Add service
            </Button>
          </form>
        </details>
      ) : null}

      {canManage ? (
        <div>
          <Button variant="link" intent={a.active ? 'warning' : 'success'} appearance="soft" iconStart={a.active ? CirclePause : CircleCheck} size="sm" onClick={toggle} disabled={pending}>
            {a.active ? 'Switch this account off' : 'Switch this account on'}
          </Button>
        </div>
      ) : null}

      <MsgLine msg={msg} testId={`wh-account-row-msg-${a.id}`} />
    </li>
  );
}

function Accounts({ st, staging, credentials }: {
  st: CarrierStation; staging: boolean; credentials: Record<string, boolean>;
}) {
  const wh = st.warehouse_code;
  const { pending, msg, run } = useRun();
  const [f, setF] = useState({ carrier: '4px', name: '', mode: staging ? 'sandbox' : 'live', env: '' });
  const why = !f.name.trim()
    ? 'Give the account a name'
    : f.mode === 'live' && !f.env.trim()
      ? 'Name the server setting that holds the live credentials'
      : undefined;

  return (
    <WhPanel
      title="Carrier accounts"
      subtitle="Credentials never go in the database: a live account names the server setting that holds them. Sandbox accounts make clearly marked test labels and work on staging only."
      testId={`wh-accounts-${wh}`}
    >
      {st.accounts.length === 0 ? (
        <p className="m-0 text-ods-small text-ods-slate">No carrier account yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {st.accounts.map((a) => (
            <AccountRow key={a.id} a={a} wh={wh} canManage={st.can_manage} credentialsOk={credentials[a.id] ?? false} staging={staging} />
          ))}
        </ul>
      )}

      {st.can_manage ? (
        <form
          className="mt-4 flex flex-wrap items-end gap-3 border-t border-ods-line pt-4"
          data-testid={`wh-account-form-${wh}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (!why) {
              run(
                () =>
                  saveCarrierAccountAction({
                    warehouse: wh,
                    id: null,
                    carrier: f.carrier,
                    name: f.name,
                    mode: f.mode,
                    credentialEnv: f.env,
                    active: true,
                  }),
                () => setF({ ...f, name: '', env: '' }),
              );
            }
          }}
        >
          <div className="w-[150px]">
            <Field label="Carrier" id={`wh-acc-carrier-${wh}`}>
              <Select value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })}>
                {CARRIERS.map((c) => (
                  <option key={c} value={c}>{CARRIER_LABEL[c]}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="w-[220px]">
            <Field label="Account name" id={`wh-acc-name-${wh}`}>
              <Input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
          </div>
          <div className="w-[200px]">
            <Field label="Mode" id={`wh-acc-mode-${wh}`}>
              <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
                {staging ? <option value="sandbox">Sandbox (test labels)</option> : null}
                <option value="live">Live</option>
              </Select>
            </Field>
          </div>
          <div className="w-[200px]">
            <Field
              label="Credentials setting name"
              id={`wh-acc-env-${wh}`}
              hint="Prefix of the server settings: _APP_KEY + _APP_SECRET (4PX), _APP_ID + _APP_SECRET (YunExpress)"
            >
              <Input value={f.env} placeholder="FOURPX_FS01" maxLength={41} onChange={(e) => setF({ ...f, env: e.target.value.toUpperCase() })} />
            </Field>
          </div>
          <Button
            type="submit"
            intent="create"
            appearance="solid"
            iconStart={Plus}
            size="sm"
            disabled={pending || Boolean(why)}
            disabledReason={f.name ? why : undefined}
            data-testid={`wh-account-submit-${wh}`}
          >
            Add account
          </Button>
          <div className="w-full"><MsgLine msg={msg} testId={`wh-account-msg-${wh}`} /></div>
        </form>
      ) : null}
    </WhPanel>
  );
}

function RulesTable({ v, label }: { v: RuleVersion; label: string }) {
  return (
    <WhScrollRegion label={label}>
      <table className="ds-tbl min-w-[640px]">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Countries</th>
            <th scope="col">Product type</th>
            <th scope="col">Weight</th>
            <th scope="col">Service</th>
          </tr>
        </thead>
        <tbody>
          {v.rules.map((r) => (
            <tr key={r.seq}>
              <td className="font-mono">{r.seq}</td>
              <td>{r.countries.length ? r.countries.join(', ') : 'Any country'}</td>
              <td>{PRODUCT_TYPE_LABEL[r.product_type]}</td>
              <td>
                {r.min_weight_g == null && r.max_weight_g == null
                  ? 'Any weight'
                  : `${r.min_weight_g == null ? '0' : grams(r.min_weight_g)} – ${r.max_weight_g == null ? 'any' : grams(r.max_weight_g)}`}
              </td>
              <td>
                {r.service_name} <span className="text-ods-slate">· {CARRIER_LABEL[r.carrier]}</span>
              </td>
            </tr>
          ))}
          <tr>
            <td>—</td>
            <td colSpan={3} className="font-semibold text-ods-navy">
              Fallback (nothing above matched or could carry it)
            </td>
            <td>
              {v.fallback ? (
                <>
                  {v.fallback.name} <span className="text-ods-slate">· {CARRIER_LABEL[v.fallback.carrier]}</span>
                </>
              ) : (
                '—'
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </WhScrollRegion>
  );
}

function Tester({ rules, fallbackId, services, staging, testId }: {
  rules: RuleDraft[]; fallbackId: string | null; services: ServiceForRules[]; staging: boolean; testId: string;
}) {
  const [t, setT] = useState({ country: '', weight: '', battery: false, liquid: false, magnet: false });
  const ready = /^[A-Za-z]{2}$/.test(t.country.trim());
  const res = ready
    ? pickService({
        rules,
        fallbackId,
        services,
        country: t.country,
        dg: [...(t.battery ? ['battery'] : []), ...(t.liquid ? ['liquid'] : []), ...(t.magnet ? ['magnet'] : [])],
        weightG: t.weight ? Number(t.weight) : null,
        staging,
      })
    : null;

  return (
    <div className="mt-4 border-t border-ods-line pt-4" data-testid={testId}>
      <h3 className="m-0 text-ods-body font-bold text-ods-navy">Try the rules</h3>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <div className="w-[110px]">
          <Field label="Country" id={`${testId}-ctry`}>
            <Input value={t.country} maxLength={2} placeholder="DE" onChange={(e) => setT({ ...t, country: e.target.value.toUpperCase() })} />
          </Field>
        </div>
        <div className="w-[130px]">
          <Field label="Weight (g)" id={`${testId}-wt`}>
            <Input inputMode="numeric" value={t.weight} onChange={(e) => setT({ ...t, weight: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
          </Field>
        </div>
        <Checkbox label="Battery" checked={t.battery} onCheckedChange={(v) => setT({ ...t, battery: v })} />
        <Checkbox label="Liquid" checked={t.liquid} onCheckedChange={(v) => setT({ ...t, liquid: v })} />
        <Checkbox label="Magnet" checked={t.magnet} onCheckedChange={(v) => setT({ ...t, magnet: v })} />
      </div>
      <p role="status" className={`mt-2 mb-0 text-ods-body ${res && !res.ok ? 'font-semibold text-ods-danger' : 'text-ods-text'}`} data-testid={`${testId}-result`}>
        {res ? res.reason : 'Enter a two-letter country code to see which service a parcel gets.'}
      </p>
    </div>
  );
}

const asDrafts = (v: RuleVersion | null): RuleDraft[] =>
  (v?.rules ?? []).map((r) => ({
    seq: r.seq,
    countries: r.countries,
    product_type: r.product_type,
    min_weight_g: r.min_weight_g,
    max_weight_g: r.max_weight_g,
    service_id: r.service_id,
  }));

function ActiveRules({ st, services, staging }: { st: CarrierStation; services: ServiceForRules[]; staging: boolean }) {
  const v = st.active;

  return (
    <WhPanel
      title={v ? `Rules in use · version ${v.version}` : 'Rules in use'}
      subtitle={
        v
          ? `Proposed by ${v.proposed_by_name ?? 'staff'} ${fmtWh(v.proposed_at)} · approved by ${v.approved_by_name ?? 'an admin'} ${fmtWh(v.approved_at)}${
              v.note ? ` · ${v.note}` : ''
            }`
          : 'The first rule that matches the parcel and whose service can carry it is used; otherwise the fallback.'
      }
      testId={`wh-rules-active-${st.warehouse_code}`}
    >
      {v ? (
        <RulesTable v={v} label={`Rules in use at ${st.name}`} />
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">
          No approved rules yet, so parcels can’t be labelled here. A warehouse admin proposes rules below; a different admin approves them.
        </p>
      )}
      {v ? <Tester rules={asDrafts(v)} fallbackId={v.fallback?.id ?? null} services={services} staging={staging} testId={`wh-rules-try-${st.warehouse_code}`} /> : null}
    </WhPanel>
  );
}

function Pending({ v, me, canDecide, wh }: { v: RuleVersion; me: string; canDecide: boolean; wh: string }) {
  const { pending, msg, run } = useRun({ holdAs: `wh-rules-decide-msg-${wh}` });
  const [reason, setReason] = useState('');
  const mine = v.proposed_by === me;

  return (
    <WhPanel
      title={`Waiting for approval · version ${v.version}`}
      subtitle={`Proposed by ${v.proposed_by_name ?? 'staff'} ${fmtWh(v.proposed_at)}${v.note ? ` · “${v.note}”` : ''}. Not used until a different admin approves it.`}
      testId={`wh-rules-pending-${wh}`}
    >
      <RulesTable v={v} label={`Proposed rules version ${v.version}`} />
      {canDecide ? (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Button
            intent="success"
            appearance="solid"
            iconStart={CircleCheck}
            size="sm"
            disabled={pending || mine}
            disabledReason={mine ? 'You proposed these rules; a different admin approves them.' : undefined}
            data-testid={`wh-rules-approve-${wh}`}
            onClick={() => run(() => decideRulesAction(v.id, 'approve', ''))}
          >
            Approve version {v.version}
          </Button>
          <div className="w-[260px]">
            <Field label="Reason to reject" id={`wh-rules-rej-${wh}`}>
              <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
          <Button
            variant="secondary"
            intent="destructive"
            appearance="outline"
            iconStart={CircleX}
            size="sm"
            disabled={pending || !reason.trim()}
            data-testid={`wh-rules-reject-${wh}`}
            onClick={() => run(() => decideRulesAction(v.id, 'reject', reason), () => setReason(''))}
          >
            {mine ? 'Withdraw' : 'Reject'}
          </Button>
        </div>
      ) : (
        <p className="mt-3 mb-0 text-ods-small text-ods-slate">A warehouse admin approves or rejects it.</p>
      )}
      <div className="mt-2"><MsgLine msg={msg} testId={`wh-rules-decide-msg-${wh}`} /></div>
    </WhPanel>
  );
}

type Draft = { countries: string; productType: ProductType; minG: string; maxG: string; serviceId: string };
const toDraft = (v: RuleVersion | null): Draft[] =>
  (v?.rules ?? []).map((r) => ({
    countries: r.countries.join(', '),
    productType: r.product_type,
    minG: r.min_weight_g == null ? '' : String(r.min_weight_g),
    maxG: r.max_weight_g == null ? '' : String(r.max_weight_g),
    serviceId: r.service_id,
  }));

function Propose({ st, services, staging }: { st: CarrierStation; services: ServiceForRules[]; staging: boolean }) {
  const wh = st.warehouse_code;
  const usable = services.filter((s) => s.active && s.accountActive);
  const { pending, msg, run } = useRun({ holdAs: `wh-rules-msg-${wh}` });
  const [rows, setRows] = useState<Draft[]>(toDraft(st.active));
  const [fallback, setFallback] = useState(st.active?.fallback?.id ?? '');
  const [note, setNote] = useState('');
  const set = (i: number, p: Partial<Draft>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const x = [...rs];
      const [r] = x.splice(i, 1);
      x.splice(i + d, 0, r);
      return x;
    });
  const bad = rows.findIndex(
    (r) => parseCountries(r.countries) === null || !r.serviceId || (r.minG !== '' && r.maxG !== '' && Number(r.minG) > Number(r.maxG)),
  );
  const why = usable.length === 0
    ? 'Add a carrier account and a service first'
    : !fallback
      ? 'Choose the fallback service'
      : bad >= 0
        ? `Rule ${bad + 1}: check the countries (two letters, commas), weights and service`
        : undefined;
  const drafts: RuleDraft[] = rows.map((r, i) => ({
    seq: i + 1,
    countries: parseCountries(r.countries) ?? [],
    product_type: r.productType,
    min_weight_g: r.minG === '' ? null : Number(r.minG),
    max_weight_g: r.maxG === '' ? null : Number(r.maxG),
    service_id: r.serviceId,
  }));

  return (
    <WhPanel
      title="Propose new rules"
      subtitle="Rules are checked top to bottom. Leave countries empty for any country and weights empty for any weight. Product type comes from the dangerous goods in the parcel."
      testId={`wh-rules-editor-${wh}`}
    >
      {rows.length === 0 ? (
        <p className="m-0 mb-3 text-ods-small text-ods-slate">No rules yet — with only a fallback, every parcel gets the fallback service.</p>
      ) : null}

      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((r, i) => (
          <li
            key={i}
            className="flex flex-wrap items-end gap-3 rounded-ods-card border border-ods-line bg-ods-canvas p-3"
            data-testid={`wh-rule-row-${wh}-${i + 1}`}
          >
            <span className="flex h-ods-control items-center font-mono font-semibold text-ods-navy" aria-hidden="true">
              {i + 1}
            </span>
            <div className="w-[180px]">
              <Field label={`Rule ${i + 1} countries`} id={`wh-rl-ct-${wh}-${i}`}>
                <Input value={r.countries} placeholder="Any country" onChange={(e) => set(i, { countries: e.target.value.toUpperCase() })} />
              </Field>
            </div>
            <div className="w-[190px]">
              <Field label={`Rule ${i + 1} product type`} id={`wh-rl-pt-${wh}-${i}`}>
                <Select value={r.productType} onChange={(e) => set(i, { productType: e.target.value as ProductType })}>
                  {PRODUCT_TYPES.map((p) => (
                    <option key={p} value={p}>{PRODUCT_TYPE_LABEL[p]}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="w-[120px]">
              <Field label={`Rule ${i + 1} from (g)`} id={`wh-rl-min-${wh}-${i}`}>
                <Input inputMode="numeric" value={r.minG} onChange={(e) => set(i, { minG: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
              </Field>
            </div>
            <div className="w-[120px]">
              <Field label={`Rule ${i + 1} up to (g)`} id={`wh-rl-max-${wh}-${i}`}>
                <Input inputMode="numeric" value={r.maxG} onChange={(e) => set(i, { maxG: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
              </Field>
            </div>
            <div className="w-[240px]">
              <Field label={`Rule ${i + 1} service`} id={`wh-rl-svc-${wh}-${i}`}>
                <Select value={r.serviceId} onChange={(e) => set(i, { serviceId: e.target.value })}>
                  <option value="">Choose a service</option>
                  {usable.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="flex gap-1">
              <Button variant="secondary" intent="secondary" appearance="soft" iconStart={ArrowUp} size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
                Up<span className="sr-only"> rule {i + 1}</span>
              </Button>
              <Button variant="secondary" intent="secondary" appearance="soft" iconStart={ArrowDown} size="sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                Down<span className="sr-only"> rule {i + 1}</span>
              </Button>
              <Button variant="secondary" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                Remove<span className="sr-only"> rule {i + 1}</span>
              </Button>
            </div>
            {parseCountries(r.countries) ? (
              <span className="basis-full text-ods-small text-ods-slate">
                {ruleText(parseCountries(r.countries)!, r.productType, r.minG === '' ? null : Number(r.minG), r.maxG === '' ? null : Number(r.maxG))}
              </span>
            ) : null}
          </li>
        ))}
      </ol>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Button
          variant="secondary"
          intent="create"
          appearance="outline"
          iconStart={Plus}
          size="sm"
          disabled={rows.length >= 50}
          data-testid={`wh-rule-add-${wh}`}
          onClick={() => setRows((rs) => [...rs, { countries: '', productType: 'any', minG: '', maxG: '', serviceId: '' }])}
        >
          Add a rule
        </Button>
        <div className="w-[260px]">
          <Field label="Fallback service" id={`wh-rl-fb-${wh}`}>
            <Select value={fallback} onChange={(e) => setFallback(e.target.value)}>
              <option value="">Choose the fallback</option>
              {usable.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      <div className="mt-3 max-w-[640px]">
        <Field label="Note for the approver" id={`wh-rl-note-${wh}`}>
          <Textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <Tester rules={drafts} fallbackId={fallback || null} services={services} staging={staging} testId={`wh-rules-preview-${wh}`} />

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          intent="create"
          appearance="solid"
          iconStart={Send}
          size="sm"
          disabled={pending || Boolean(why)}
          disabledReason={why}
          data-testid={`wh-rules-propose-${wh}`}
          onClick={() =>
            run(
              () =>
                proposeRulesAction({
                  warehouse: wh,
                  rules: rows.map<RuleInput>((r) => ({
                    countries: r.countries,
                    productType: r.productType,
                    minG: r.minG,
                    maxG: r.maxG,
                    serviceId: r.serviceId,
                  })),
                  fallbackId: fallback,
                  note,
                }),
              () => setNote(''),
            )
          }
        >
          Propose for approval
        </Button>
        <MsgLine msg={msg} testId={`wh-rules-msg-${wh}`} />
      </div>
    </WhPanel>
  );
}

function History({ versions, wh }: { versions: RuleVersion[]; wh: string }) {
  return (
    <WhPanel title="Earlier versions" noPadding testId={`wh-rules-history-${wh}`}>
      <WhScrollRegion label="Earlier carrier rule versions">
        <table className="ds-tbl min-w-[620px]">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">State</th>
              <th scope="col">Rules</th>
              <th scope="col">Proposed</th>
              <th scope="col">Decided</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => {
              const [label, tone] = VERSION_STATUS[v.status];
              return (
                <tr key={v.id}>
                  <td className="font-mono">v{v.version}</td>
                  <td>
                    <WhStatus tone={tone}>{label}</WhStatus>
                    {v.reject_reason ? <span className="mt-1 block text-ods-small text-ods-slate">{v.reject_reason}</span> : null}
                  </td>
                  <td>{v.rules.length} + fallback {v.fallback?.name ?? ''}</td>
                  <td>{v.proposed_by_name ?? 'staff'} · {fmtWh(v.proposed_at)}</td>
                  <td>{v.approved_by_name ?? v.rejected_by_name ?? '—'} · {fmtWh(v.decided_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </WhScrollRegion>
    </WhPanel>
  );
}

function Station({ st, me, staging, credentials, multi }: {
  st: CarrierStation; me: string; staging: boolean; credentials: Record<string, boolean>; multi: boolean;
}) {
  const services = useMemo(() => servicesOf(st), [st]);
  const wh = st.warehouse_code;

  return (
    <HeldResults>
      <section className="flex flex-col gap-5" aria-label={`${st.name} carriers`} data-testid={`wh-carriers-${wh}`}>
        {multi ? (
          <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">
            {st.name} <span className="font-normal text-ods-slate">· {wh}</span>
          </h2>
        ) : null}
        <Accounts st={st} staging={staging} credentials={credentials} />
        <ActiveRules st={st} services={services} staging={staging} />
        <HeldResultsList testId={`wh-rules-results-${wh}`} />
        {st.pending ? <Pending v={st.pending} me={me} canDecide={st.can_manage} wh={wh} /> : null}
        {st.can_manage && !st.pending ? <Propose st={st} services={services} staging={staging} /> : null}
        {st.history.length > 0 ? <History versions={st.history} wh={wh} /> : null}
      </section>
    </HeldResults>
  );
}

export function CarriersScreen({ board, credentials }: { board: CarriersBoard; credentials: Record<string, boolean> }) {
  if (board.stations.length === 0) {
    return (
      <WhPanel>
        <p className="m-0 text-ods-body text-ods-slate">You don’t work at a warehouse here.</p>
      </WhPanel>
    );
  }
  return (
    <div className="grid min-w-0 gap-8">
      {board.stations.map((st) => (
        <Station
          key={st.warehouse_code}
          st={st}
          me={board.me}
          staging={board.staging}
          credentials={credentials}
          multi={board.stations.length > 1}
        />
      ))}
    </div>
  );
}

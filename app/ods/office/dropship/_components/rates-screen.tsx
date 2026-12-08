'use client';
// ODS T9 · Dropship shipping rates, CSV price-list import, approval & test quote (StaffRateCards.html).
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { ArrowLeft, ArrowRight, CircleCheck, CirclePause, CirclePlus, CircleX, Download, FileInput, FilePenLine, Pencil, Play, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { FilterPills } from '@octopus/ui/components/filter-pills';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Stepper } from '@octopus/ui/components/stepper';
import { buttonClass } from '@octopus/ui/styles';
import { fmtDate, money } from '@/lib/format';
import {
  approveRateImportAction,
  deactivateRateCardAction,
  deleteRateDraftAction,
  previewRatesAction,
  rejectRateImportAction,
  saveRateImportAction,
  testQuoteAction,
  type ErrorRow,
  type PreviewRow,
  type RateRow,
  type TestQuoteRow,
} from '@/app/office/shipping/rates/actions';
import type { RateCard, RateImport, RatesAccess } from '@/app/office/shipping/rates/rates-client';
import { countryName } from '../_lib/dropship-core';
import { DsFeedback, DsScrollRegion, InlineNotice, KeyValueList, SalesPageHead } from './ds-ods-ui';

type Msg = { ok: boolean; text: string } | null;
const METHOD_LABEL: Record<string, string> = { economy: 'Economy', standard: 'Standard', express: 'Express' };
const restricted = (r: { allows_battery?: unknown; allows_liquid?: unknown; allows_magnet?: unknown; allows_powder?: unknown }) =>
  [r.allows_battery && 'Battery', r.allows_liquid && 'Liquid', r.allows_magnet && 'Magnet', r.allows_powder && 'Powder'].filter(Boolean).join(', ') || '—';
const n = (v: unknown) => (v == null || v === '' ? null : Number(v));

function cardPrice(c: { base_cents: unknown; per_100g_cents: unknown; step_g: unknown; fuel_surcharge_bp: unknown }, grams: number): number | null {
  const base = n(c.base_cents);
  const per = n(c.per_100g_cents);
  const step = n(c.step_g) ?? 100;
  const fuel = n(c.fuel_surcharge_bp) ?? 0;
  if (base == null || per == null || !step) return null;
  return Math.round(((base + Math.ceil(grams / step) * per) * (10000 + fuel)) / 10000);
}

function priceText(c: { base_cents: unknown; per_100g_cents: unknown; step_g: unknown; fuel_surcharge_bp: unknown; remote_area_fee_cents?: unknown }) {
  const base = n(c.base_cents);
  const per = n(c.per_100g_cents);
  if (base == null || per == null) return 'Not set';
  const fuel = (n(c.fuel_surcharge_bp) ?? 0) / 100;
  const remote = n(c.remote_area_fee_cents);
  return `${money(base, 'USD')} + ${money(per, 'USD')}/${n(c.step_g) ?? 100} g + ${fuel.toFixed(fuel % 1 ? 2 : 0)}% fuel${remote != null ? ` · remote area ${money(remote, 'USD')} may apply` : ''}`;
}

const FIELDS: { key: string; label: string; required: boolean }[] = [
  { key: 'carrier_code', label: 'Carrier code', required: true },
  { key: 'method', label: 'Method (economy, standard, express)', required: true },
  { key: 'carrier_service_code', label: 'Service code', required: true },
  { key: 'service_label', label: 'Service name', required: false },
  { key: 'country', label: 'Country (2-letter code)', required: true },
  { key: 'base_usd', label: 'Base price (US$)', required: true },
  { key: 'per_100g_usd', label: 'Price per weight step (US$)', required: true },
  { key: 'step_g', label: 'Weight step (g, default 100)', required: false },
  { key: 'max_weight_g', label: 'Max weight (g)', required: false },
  { key: 'volumetric_divisor', label: 'Box-size divisor (default 5000)', required: false },
  { key: 'days_min', label: 'Delivery days, minimum', required: true },
  { key: 'days_max', label: 'Delivery days, maximum', required: true },
  { key: 'battery', label: 'Battery allowed (yes/no)', required: false },
  { key: 'liquid', label: 'Liquid allowed (yes/no)', required: false },
  { key: 'magnet', label: 'Magnet allowed (yes/no)', required: false },
  { key: 'powder', label: 'Powder allowed (yes/no)', required: false },
  { key: 'fuel_pct', label: 'Fuel surcharge (%)', required: false },
  { key: 'remote_area_fee_usd', label: 'Remote-area fee (US$)', required: false },
];
const CSV_HEADER = FIELDS.map((f) => f.key).join(',');
const CSV_EXAMPLE = 'yunexpress,express,THPHR,Express,AE,5.00,0.80,100,30000,5000,3,6,no,no,no,no,0,';

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
const usdToCents = (v: string) => {
  const s = v.trim();
  if (s === '') return null;
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : s;
};
const yes = (v: string) => /^(y|yes|true|1)$/i.test(v.trim());
const pctToBp = (v: string) => (v.trim() === '' ? 0 : /^\d+(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v.trim()) * 100) : v.trim());

function toRow(raw: Record<string, string>): RateRow {
  return {
    carrier_code: raw.carrier_code ?? '',
    method: (raw.method ?? '').toLowerCase(),
    carrier_service_code: raw.carrier_service_code ?? '',
    service_label: raw.service_label || null,
    country: (raw.country ?? '').toUpperCase(),
    base_cents: usdToCents(raw.base_usd ?? ''),
    per_100g_cents: usdToCents(raw.per_100g_usd ?? ''),
    step_g: raw.step_g || null,
    max_weight_g: raw.max_weight_g || null,
    volumetric_divisor: raw.volumetric_divisor || null,
    days_min: raw.days_min || null,
    days_max: raw.days_max || null,
    allows_battery: yes(raw.battery ?? ''),
    allows_liquid: yes(raw.liquid ?? ''),
    allows_magnet: yes(raw.magnet ?? ''),
    allows_powder: yes(raw.powder ?? ''),
    fuel_surcharge_bp: pctToBp(raw.fuel_pct ?? ''),
    remote_area_fee_cents: usdToCents(raw.remote_area_fee_usd ?? ''),
  };
}
const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

type Draft = { source: 'csv' | 'manual'; fileName: string | null; raws: Record<string, string>[]; map: Record<string, string>; id?: string | null };

function Importer({ cards, onDone, seed, fixture = false }: { cards: RateCard[]; onDone: (m: Msg) => void; seed: Draft | null; fixture?: boolean }) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(seed ? 3 : 1);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(seed?.fileName ?? null);
  const [grid, setGrid] = useState<string[][]>([]);
  const [map, setMap] = useState<Record<string, string>>(seed?.map ?? {});
  const [draft, setDraft] = useState<Draft | null>(seed);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const headers = grid[0] ?? [];
  const active = useMemo(() => new Map(cards.filter((c) => c.active).map((c) => [`${c.carrier_code}|${c.method}|${c.country}`, c])), [cards]);

  const runCheck = (d: Draft) => {
    if (fixture) {
      setDraft(d);
      setPreview(
        d.raws.map((r, i) => ({
          row_no: i + 1,
          action: 'new',
          rate_key: `${r.carrier_code}|${r.method}|${r.country}`,
          current_version: null,
          changes: {},
          normalized: toRow(r) as RateRow,
          reason: null,
        })),
      );
      setStep(3);
      return;
    }
    start(async () => {
      const res = await previewRatesAction(d.raws.map(toRow));
      if (!res.ok) { setMsg({ ok: false, text: res.error ?? 'Could not check the rows.' }); return; }
      setDraft(d); setPreview(res.data ?? []); setTicked(new Set()); setMsg(null); setStep(3);
    });
  };

  const seededRef = useRef(false);
  useEffect(() => {
    if (!seed || seededRef.current) return;
    seededRef.current = true;
    runCheck(seed);
  });

  const invalid = preview?.filter((p) => p.action === 'invalid') ?? [];
  const changed = preview?.filter((p) => p.action === 'changed') ?? [];
  const fresh = preview?.filter((p) => p.action === 'new') ?? [];
  const keep = preview?.filter((p) => p.action !== 'invalid') ?? [];
  const errors: ErrorRow[] = invalid.map((p) => ({ row_no: p.row_no, reason: p.reason ?? 'Invalid', raw: draft?.raws[p.row_no - 1] ?? {} }));
  const untickedCount = changed.filter((c) => !ticked.has(c.rate_key)).length;
  const sendReason = !preview ? 'Check the rows first'
    : keep.length === 0 ? 'Every row has an error'
    : fresh.length + changed.length === 0 ? 'Every row matches the active cards'
    : untickedCount > 0 ? `Tick the ${untickedCount} card${untickedCount === 1 ? '' : 's'} to replace, or leave ${untickedCount === 1 ? 'it' : 'them'} out of the file`
    : undefined;
  const errorsCsv = `data:text/csv;charset=utf-8,${encodeURIComponent(
    ['row,reason,' + FIELDS.map((f) => f.key).join(','),
      ...errors.map((e) => [e.row_no, csvCell(e.reason), ...FIELDS.map((f) => csvCell(e.raw[f.key]))].join(','))].join('\n') + '\n',
  )}`;

  const save = (submit: boolean) => {
    if (!draft || !preview) return;
    if (fixture) {
      setStep(4);
      onDone({ ok: true, text: 'Sent for approval (sample — nothing saved).' });
      return;
    }
    start(async () => {
      const res = await saveRateImportAction({
        id: draft.id ?? null, source: draft.source, fileName: draft.fileName, columnMap: draft.map,
        rows: keep.map((p) => toRow(draft.raws[p.row_no - 1])), errors, replaceKeys: [...ticked],
        rowsInFile: draft.raws.length, submit,
      });
      if (!res.ok) { setMsg({ ok: false, text: res.error ?? 'Could not save.' }); return; }
      setStep(4); setMsg(null); onDone({ ok: true, text: res.message ?? 'Saved.' });
    });
  };

  return (
    <div className="grid gap-4" data-testid="rate-importer">
      <Stepper
        label="Import steps"
        current={step - 1}
        steps={[
          { id: 'upload', label: 'Upload' },
          { id: 'map', label: 'Map columns' },
          { id: 'check', label: 'Check' },
          { id: 'send', label: 'Send for approval' },
        ]}
      />

      {step === 1 ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-3 text-ods-small">
            <a
              href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${CSV_HEADER}\n${CSV_EXAMPLE}\n`)}`}
              download="rate-cards-template.csv"
              className="inline-flex min-h-11 items-center font-semibold text-ods-info underline ods-tablet:min-h-0"
            >
              Download the template
            </a>
            <label className="flex items-center gap-2">
              <span>Choose a CSV file</span>
              <input
                type="file"
                accept=".csv,text/csv"
                aria-label="CSV file"
                data-testid="rate-csv-file"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) { setFileName(f.name); setText(await f.text()); }
                }}
              />
            </label>
          </div>
          <Field label="Or paste the CSV (header row first)" hint="Excel files: use File › Save as › CSV first.">
            <Textarea
              value={text}
              rows={6}
              className="font-mono text-ods-small"
              data-testid="rate-csv-text"
              onChange={(e) => setText(e.target.value)}
              placeholder={`${CSV_HEADER}\n${CSV_EXAMPLE}`}
            />
          </Field>
          <div>
            <Button
              size="sm"
              intent="create"
              appearance="solid"
              iconStart={ArrowRight}
              disabled={!text.trim()}
              disabledReason={!text.trim() ? 'Choose a file or paste the CSV' : undefined}
              data-testid="rate-next-map"
              onClick={() => {
                const g = parseCsv(text);
                if (g.length < 2) { setMsg({ ok: false, text: 'The file needs a header row and at least one rate row.' }); return; }
                const head = g[0].map((h) => h.trim().toLowerCase());
                const auto: Record<string, string> = {};
                for (const f of FIELDS) { const i = head.indexOf(f.key); if (i >= 0) auto[f.key] = String(i); }
                setGrid(g); setMap(auto); setMsg(null); setStep(2);
              }}
            >
              Next: map columns
            </Button>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="grid gap-3">
          <p className="m-0 text-ods-small text-ods-slate">
            {grid.length - 1} rows in {fileName ?? 'the pasted text'}. Match each field to a column in the file. Columns with the template names are matched already.
          </p>
          <div className="grid gap-3 ods-tablet:grid-cols-3">
            {FIELDS.map((f) => (
              <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`}>
                <Select value={map[f.key] ?? ''} data-testid={`map-${f.key}`} onChange={(e) => setMap({ ...map, [f.key]: e.target.value })}>
                  <option value="">{f.required ? 'Choose a column' : 'Not in this file'}</option>
                  {headers.map((h, i) => <option key={i} value={String(i)}>{h || `Column ${i + 1}`}</option>)}
                </Select>
              </Field>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" intent="secondary" appearance="outline" iconStart={ArrowLeft} size="sm" onClick={() => setStep(1)}>Back</Button>
            {(() => {
              const missing = FIELDS.filter((f) => f.required && !map[f.key]).map((f) => f.label);
              return (
                <Button
                  size="sm"
                  intent="create"
                  appearance="solid"
                  iconStart={ArrowRight}
                  data-testid="rate-next-check"
                  disabled={pending || missing.length > 0}
                  disabledReason={missing.length ? `Map: ${missing.join(', ')}` : undefined}
                  onClick={() => {
                    const raws = grid.slice(1).map((r) => Object.fromEntries(FIELDS.map((f) => [f.key, map[f.key] ? (r[Number(map[f.key])] ?? '').trim() : ''])));
                    const named = Object.fromEntries(Object.entries(map).filter(([, v]) => v !== '').map(([k, v]) => [k, headers[Number(v)] ?? v]));
                    runCheck({ source: 'csv', fileName, raws, map: named });
                  }}
                >
                  Next: check
                </Button>
              );
            })()}
          </div>
        </div>
      ) : null}

      {step === 3 && preview && draft ? (
        <div className="grid gap-3" data-testid="rate-check">
          <dl className="m-0 grid grid-cols-2 gap-3 ods-tablet:grid-cols-4">
            {[['Rows in file', draft.raws.length], ['New', fresh.length], ['Changed', changed.length], ['Errors', invalid.length]].map(([k, v]) => (
              <div key={k as string} className="rounded-ods-control border border-ods-line bg-ods-canvas px-3 py-2">
                <dt className="text-ods-small text-ods-slate">{k}</dt>
                <dd className="m-0 text-ods-h2 font-bold text-ods-navy" data-testid={`check-${String(k).toLowerCase().replace(/ /g, '-')}`}>{v}</dd>
              </div>
            ))}
          </dl>
          <DsScrollRegion label="Rate card import preview">
            <table className="ds-tbl min-w-[860px]" data-testid="rate-import-preview">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Country</th>
                  <th scope="col">Carrier · service</th>
                  <th scope="col">Method</th>
                  <th scope="col">Current</th>
                  <th scope="col">New</th>
                  <th scope="col">Change (500 g parcel)</th>
                  <th scope="col">Replace?</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((p) => {
                  const r = p.normalized;
                  const cur = active.get(p.rate_key);
                  const curP = cur ? cardPrice(cur, 500) : null;
                  const newP = p.action === 'invalid' ? null : cardPrice(r as never, 500);
                  const pct = curP && newP != null ? Math.round(((newP - curP) / curP) * 1000) / 10 : null;
                  return (
                    <tr key={p.row_no} data-testid={`preview-row-${p.row_no}`}>
                      <td>{p.row_no}</td>
                      <td>{r.country ? countryName(String(r.country)) : '—'}</td>
                      <td>{String(r.carrier_code || '—')} · <span className="font-mono">{String(r.carrier_service_code || '—')}</span></td>
                      <td>{METHOD_LABEL[String(r.method)] ?? String(r.method || '—')}</td>
                      <td className="text-ods-small">{cur ? <>{priceText(cur)} <span className="text-ods-slate">· v{cur.version}</span></> : '—'}</td>
                      <td className="text-ods-small">{p.action === 'invalid' ? '—' : priceText(r as never)}</td>
                      <td>
                        {p.action === 'invalid' ? <StatusPill tone="danger">{p.reason ?? 'Error'}</StatusPill> : null}
                        {p.action === 'new' ? <StatusPill tone="info">New</StatusPill> : null}
                        {p.action === 'unchanged' ? <StatusPill tone="neutral">No change</StatusPill> : null}
                        {p.action === 'changed' ? (
                          <StatusPill tone="warning">{pct == null ? 'Changed' : `${pct > 0 ? '+' : ''}${pct}%`}{p.reason ? ` · ${p.reason}` : ''}</StatusPill>
                        ) : null}
                      </td>
                      <td>
                        {p.action === 'changed' ? (
                          <Checkbox
                            label={<span className="sr-only">Replace {p.rate_key}</span>}
                            checked={ticked.has(p.rate_key)}
                            data-testid={`tick-${p.rate_key}`}
                            onCheckedChange={(ch) => {
                              const s = new Set(ticked);
                              if (ch) s.add(p.rate_key); else s.delete(p.rate_key);
                              setTicked(s);
                            }}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
          <InlineNotice tone="info">
            <b>Nothing replaces an active card until a second person approves.</b>{' '}
            {invalid.length > 0 ? 'Rows with errors are left out. Download the error list to send back to the carrier.' : 'Paid orders keep the card they were quoted with.'}
          </InlineNotice>
          <div className="flex flex-wrap items-start gap-2">
            <Button size="sm" intent="create" appearance="solid" iconStart={Send} data-testid="rate-send-approval" disabled={pending || Boolean(sendReason)} disabledReason={sendReason} onClick={() => save(true)}>
              Send for approval
            </Button>
            {invalid.length > 0 ? (
              <a className={buttonClass('secondary', 'sm', false, 'utility', 'outline')} href={errorsCsv} download="rate-card-errors.csv" data-testid="rate-download-errors">
                <Download className="act-i" aria-hidden="true" />
                Download errors
              </a>
            ) : null}
            <Button variant="secondary" intent="secondary" appearance="outline" iconStart={FilePenLine} size="sm" disabled={pending || keep.length === 0} disabledReason={keep.length === 0 ? 'Every row has an error' : undefined} data-testid="rate-save-draft" onClick={() => save(false)}>
              Save as draft
            </Button>
            <Button variant="link" intent="secondary" appearance="outline" iconStart={ArrowLeft} size="sm" onClick={() => { setPreview(null); setStep(draft.source === 'csv' ? 2 : 1); }}>Back</Button>
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="grid gap-2">
          <p className="m-0 text-ods-body">Done. Nothing changes until a second person approves it under &ldquo;Waiting for approval&rdquo;.</p>
          <div>
            <Button variant="secondary" intent="utility" appearance="outline" iconStart={FileInput} size="sm" onClick={() => { setStep(1); setText(''); setPreview(null); setDraft(null); setFileName(null); }}>
              Import another price list
            </Button>
          </div>
        </div>
      ) : null}

      <DsFeedback msg={msg} testId="rate-import-msg" />
    </div>
  );
}

function NewCardForm({ onCheck }: { onCheck: (d: Draft) => void }) {
  return (
    <form
      className="grid gap-3 ods-tablet:grid-cols-4"
      data-testid="new-rate-card-form"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const raw: Record<string, string> = {};
        for (const f of FIELDS) raw[f.key] = String(fd.get(f.key) ?? '').trim();
        for (const k of ['battery', 'liquid', 'magnet', 'powder']) raw[k] = fd.get(k) ? 'yes' : 'no';
        onCheck({ source: 'manual', fileName: null, raws: [raw], map: {} });
      }}
    >
      <Field label="Carrier code" required><Input name="carrier_code" placeholder="yunexpress" /></Field>
      <Field label="Method" required>
        <Select name="method" defaultValue="">
          <option value="" disabled>Choose</option>
          <option value="economy">Economy</option>
          <option value="standard">Standard</option>
          <option value="express">Express</option>
        </Select>
      </Field>
      <Field label="Service code" required><Input name="carrier_service_code" /></Field>
      <Field label="Service name"><Input name="service_label" /></Field>
      <Field label="Country (2 letters)" required><Input name="country" maxLength={2} /></Field>
      <Field label="Base price (US$)" required><Input name="base_usd" inputMode="decimal" /></Field>
      <Field label="Per weight step (US$)" required><Input name="per_100g_usd" inputMode="decimal" /></Field>
      <Field label="Weight step (g)"><Input name="step_g" inputMode="numeric" defaultValue="100" /></Field>
      <Field label="Max weight (g)"><Input name="max_weight_g" inputMode="numeric" defaultValue="30000" /></Field>
      <Field label="Box-size divisor"><Input name="volumetric_divisor" inputMode="numeric" defaultValue="5000" /></Field>
      <Field label="Delivery days, min" required><Input name="days_min" inputMode="numeric" /></Field>
      <Field label="Delivery days, max" required><Input name="days_max" inputMode="numeric" /></Field>
      <Field label="Fuel surcharge (%)"><Input name="fuel_pct" inputMode="decimal" defaultValue="0" /></Field>
      <Field label="Remote-area fee (US$)" hint="Leave empty if none"><Input name="remote_area_fee_usd" inputMode="decimal" /></Field>
      <fieldset className="m-0 flex flex-wrap items-center gap-4 border-0 p-0 ods-tablet:col-span-2">
        <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Restricted goods allowed</legend>
        <Checkbox label="Battery" name="battery" />
        <Checkbox label="Liquid" name="liquid" />
        <Checkbox label="Magnet" name="magnet" />
        <Checkbox label="Powder" name="powder" />
      </fieldset>
      <div className="ods-tablet:col-span-4">
        <Button type="submit" intent="verify" appearance="solid" iconStart={ShieldCheck} size="sm" data-testid="new-rate-card-check">Check</Button>
      </div>
    </form>
  );
}

function TestQuote({ countries, fixture = false, cards }: { countries: string[]; fixture?: boolean; cards: RateCard[] }) {
  const [res, setRes] = useState<{ rows: TestQuoteRow[]; dims: string | null; weight: number } | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();

  return (
    <div className="grid gap-3" data-testid="test-quote">
      <form
        className="grid grid-cols-2 items-end gap-3 ods-tablet:grid-cols-6"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const l = n(fd.get('l'));
          const w = n(fd.get('w'));
          const h = n(fd.get('h'));
          const weight = Number(fd.get('weight'));
          const country = String(fd.get('country') ?? '');
          const method = String(fd.get('method') ?? '');
          if (fixture) {
            const match = cards.filter((c) => c.active && c.country === country && c.method === method);
            const rows: TestQuoteRow[] = match.map((c) => {
              const boxG = l && w && h ? Math.ceil(((l * w * h) / (c.volumetric_divisor || 5000)) * 1000) : null;
              const billed = Math.ceil(Math.max(weight, boxG ?? 0) / (c.step_g || 100)) * (c.step_g || 100);
              const priceCents = cardPrice(c, billed) ?? 0;
              return {
                rate_card_id: c.id,
                carrier_code: c.carrier_code,
                carrier_name: c.carrier_name,
                method: c.method,
                carrier_service_code: c.carrier_service_code,
                version: c.version,
                box_weight_g: boxG,
                volumetric_divisor: c.volumetric_divisor,
                billed_weight_g: billed,
                over_max: billed > c.max_weight_g,
                max_weight_g: c.max_weight_g,
                fuel_surcharge_bp: c.fuel_surcharge_bp,
                days_min: c.days_min,
                days_max: c.days_max,
                price_cents: priceCents,
                remote_area_fee_may_apply: c.remote_area_fee_cents != null,
              };
            });
            setMsg(null);
            setRes({ rows, dims: l && w && h ? `${l}×${w}×${h}` : null, weight });
            return;
          }
          start(async () => {
            const r = await testQuoteAction({ country, method, weightG: weight, l, w, h });
            if (!r.ok) { setMsg({ ok: false, text: r.error ?? 'Could not quote.' }); setRes(null); return; }
            setMsg(null); setRes({ rows: r.data ?? [], dims: l && w && h ? `${l}×${w}×${h}` : null, weight });
          });
        }}
      >
        <Field label="Country" required className="col-span-2 ods-tablet:col-span-1">
          <Select name="country" defaultValue={countries[0] ?? ''}>
            {countries.length === 0 ? <option value="">No active cards</option> : null}
            {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
          </Select>
        </Field>
        <Field label="Method">
          <Select name="method" defaultValue="economy">
            <option value="economy">Economy</option>
            <option value="standard">Standard</option>
            <option value="express">Express</option>
          </Select>
        </Field>
        <Field label="Actual weight (g)" required><Input name="weight" inputMode="numeric" defaultValue="500" /></Field>
        <Field label="Box L (cm)"><Input name="l" inputMode="decimal" /></Field>
        <Field label="W (cm)"><Input name="w" inputMode="decimal" /></Field>
        <Field label="H (cm)"><Input name="h" inputMode="decimal" /></Field>
        <div className="col-span-2 ods-tablet:col-span-6">
          <Button type="submit" variant="secondary" intent="utility" appearance="solid" iconStart={Play} size="sm" disabled={pending || countries.length === 0} disabledReason={countries.length === 0 ? 'Publish a rate card first' : undefined} data-testid="test-quote-run">
            Quote
          </Button>
        </div>
      </form>
      {res ? (
        res.rows.length === 0 ? (
          <p className="m-0 text-ods-small text-ods-slate" data-testid="test-quote-none">No active card for this country and method. Merchants see &ldquo;No rate set&rdquo; — never 0.</p>
        ) : (
          res.rows.map((r) => (
            <KeyValueList
              key={r.rate_card_id}
              testId="test-quote-result"
              columns={1}
              rows={[
                ['Card', <span key="c">{r.carrier_name ?? r.carrier_code} · <span className="font-mono">{r.carrier_service_code}</span> · v{r.version}</span>],
                ['Box-size weight', res.dims && r.box_weight_g != null ? `${res.dims} ÷ ${r.volumetric_divisor} = ${(r.box_weight_g / 1000).toFixed(2)} kg` : 'No box size entered'],
                ['Billed weight', `${(r.billed_weight_g / 1000).toFixed(1)} kg (higher of the two, rounded up to 100 g)`],
                ['Shipping cost', r.over_max ? `Over the card\u2019s ${(r.max_weight_g / 1000).toLocaleString('en-US')} kg limit` : `${money(r.price_cents, 'USD')} · card v${r.version}${r.remote_area_fee_may_apply ? ' · remote-area fee may apply' : ''}`],
              ]}
            />
          ))
        )
      ) : null}
      <DsFeedback msg={msg} />
    </div>
  );
}

type Filter = 'all' | 'active' | 'pending' | 'draft' | 'deactivated';
type TableRow =
  | { kind: 'card'; card: RateCard; status: 'active' | 'deactivated' }
  | { kind: 'proposal'; imp: RateImport; row: RateRow; status: 'pending' | 'draft' };

export function RatesScreen({ cards, imports, access, fixture = false }: { cards: RateCard[]; imports: RateImport[]; access: RatesAccess; fixture?: boolean }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [msg, setMsg] = useState<Msg>(null);
  const [seed, setSeed] = useState<Draft | null>(null);
  const [importerKey, setImporterKey] = useState(0);
  const [deactId, setDeactId] = useState<string | null>(null);
  const [deactReason, setDeactReason] = useState('');
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [pending, start] = useTransition();

  const userId = access.userId;
  const rows = useMemo<TableRow[]>(() => {
    const latest = new Map<string, number>();
    for (const c of cards) {
      const k = `${c.carrier_code}|${c.method}|${c.country}`;
      latest.set(k, Math.max(latest.get(k) ?? 0, c.version));
    }
    const out: TableRow[] = [];
    for (const c of cards) {
      if (c.active) out.push({ kind: 'card', card: c, status: 'active' });
      else if (latest.get(`${c.carrier_code}|${c.method}|${c.country}`) === c.version) out.push({ kind: 'card', card: c, status: 'deactivated' });
    }
    for (const imp of imports) {
      if (imp.status !== 'pending_approval' && !(imp.status === 'draft' && imp.proposed_by === userId)) continue;
      for (const r of imp.rows) out.push({ kind: 'proposal', imp, row: r, status: imp.status === 'draft' ? 'draft' : 'pending' });
    }
    return out;
  }, [cards, imports, userId]);

  const count = (f: Filter) => (f === 'all' ? rows.length : rows.filter((r) => r.status === f).length);
  const shown = filter === 'all' ? rows : rows.filter((r) => r.status === filter);
  const waiting = imports.filter((i) => i.status === 'pending_approval');
  const drafts = imports.filter((i) => i.status === 'draft' && i.proposed_by === access.userId);
  const countries = useMemo(() => [...new Set(cards.filter((c) => c.active).map((c) => c.country))].sort(), [cards]);

  const act = (p: Promise<{ ok: boolean; message?: string; error?: string }>) => {
    if (fixture) {
      setMsg({ ok: true, text: 'Action saved (sample — nothing saved).' });
      return;
    }
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
    });
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-rates-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Shipping rates' }]}
        title="Shipping rates"
        subtitle="Carrier rate cards by country and service. A published card is never edited: publish a new version."
        meta={!access.canEditRates ? <StatusPill tone="neutral">Read only</StatusPill> : undefined}
        actions={
          access.canEditRates ? (
            <>
              <Button variant="secondary" intent="utility" appearance="outline" iconStart={FileInput} size="sm" href="#import">Import price list</Button>
              <Button intent="create" appearance="solid" iconStart={CirclePlus} size="sm" href="#new-card">New rate card</Button>
            </>
          ) : undefined
        }
      />

      <KpiStrip
        variant="strip"
        label="Shipping rate summary"
        items={[
          { label: 'Active rate cards', value: count('active') },
          { label: 'Waiting for approval', value: waiting.length },
          { label: 'Your drafts', value: drafts.length },
          { label: 'Countries covered', value: countries.length },
        ]}
      />

      <FilterPills
        label="Filter rate cards"
        mode="single"
        allowEmpty={false}
        value={[filter]}
        onChange={(ids) => setFilter((ids[0] as Filter) ?? 'all')}
        resultText={`${shown.length} rate card${shown.length === 1 ? '' : 's'}`}
        items={([['all', 'All'], ['active', 'Active'], ['pending', 'Waiting for approval'], ['draft', 'Draft'], ['deactivated', 'Deactivated']] as const).map(([f, label]) => ({
          id: f,
          label,
          count: count(f),
          testId: `rate-filter-${f}`,
        }))}
      />

      <Panel
        title="Rate cards"
        description="Prices are the carrier\u2019s cost to Octopus. Merchants only ever see the shipping line in their landed cost. Box-size divisor is set per card (default 5000)."
        headingLevel={2}
        bodyClassName="p-0"
        data-testid="rate-cards"
      >
        {shown.length === 0 ? (
          <EmptyState
            title={rows.length === 0 ? 'No rate cards yet' : 'Nothing in this view'}
            description={rows.length === 0 ? 'Import the carrier\u2019s price list or add a card. Until a card is active, merchants see “No rate set” for that country.' : 'Choose another filter.'}
            headingLevel={3}
          />
        ) : (
          <DsScrollRegion label="Rate cards">
            <table className="ds-tbl min-w-[980px]" data-testid="rate-card-table">
              <thead>
                <tr>
                  <th scope="col">Carrier · service</th>
                  <th scope="col">Method</th>
                  <th scope="col">Country</th>
                  <th scope="col">Price</th>
                  <th scope="col">Max weight</th>
                  <th scope="col">Restricted OK</th>
                  <th scope="col">Status</th>
                  {access.canEditRates ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  if (r.kind === 'card') {
                    const c = r.card;
                    return (
                      <tr key={c.id} data-testid={`rate-card-${c.carrier_code}-${c.method}-${c.country}`}>
                        <td>{c.carrier_name ?? c.carrier_code} · <span className="font-mono">{c.carrier_service_code}</span></td>
                        <td>{METHOD_LABEL[c.method] ?? c.method}</td>
                        <td>{countryName(c.country)}</td>
                        <td className="text-ods-small">{priceText(c)}</td>
                        <td>{(c.max_weight_g / 1000).toLocaleString('en-US')} kg</td>
                        <td>{restricted(c)}</td>
                        <td>
                          <StatusPill tone={r.status === 'active' ? 'success' : 'neutral'}>{r.status === 'active' ? 'Active' : 'Deactivated'}</StatusPill>{' '}
                          <span className="font-mono text-ods-small text-ods-slate">v{c.version}</span>
                        </td>
                        {access.canEditRates ? (
                          <td>
                            {r.status === 'active' ? (
                              deactId === c.id ? (
                                <form
                                  className="flex flex-wrap items-end gap-2"
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    act(deactivateRateCardAction(c.id, deactReason).then((x) => { if (x.ok) setDeactId(null); return x; }));
                                  }}
                                >
                                  <Field label="Reason" required className="min-w-[160px]">
                                    <Input value={deactReason} onChange={(e) => setDeactReason(e.target.value)} autoFocus />
                                  </Field>
                                  <Button type="submit" variant="danger" intent="warning" appearance="soft" iconStart={CirclePause} size="sm" disabled={pending || !deactReason.trim()} disabledReason={!deactReason.trim() ? 'Enter a reason' : undefined}>
                                    Deactivate
                                  </Button>
                                  <Button variant="link" intent="secondary" appearance="soft" iconStart={X} size="sm" onClick={() => setDeactId(null)}>Cancel</Button>
                                </form>
                              ) : (
                                <Button variant="secondary" intent="warning" appearance="soft" iconStart={CirclePause} size="sm" onClick={() => { setDeactId(c.id); setDeactReason(''); }} data-testid={`deactivate-${c.id}`}>
                                  Deactivate
                                </Button>
                              )
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    );
                  }
                  const x = r.row;
                  return (
                    <tr key={`${r.imp.id}-${String(x.carrier_code)}-${String(x.method)}-${String(x.country)}`}>
                      <td>{String(x.carrier_code)} · <span className="font-mono">{String(x.carrier_service_code)}</span></td>
                      <td>{METHOD_LABEL[String(x.method)] ?? String(x.method)}</td>
                      <td>{countryName(String(x.country))}</td>
                      <td className="text-ods-small">{priceText(x as never)}</td>
                      <td>{x.max_weight_g ? `${(Number(x.max_weight_g) / 1000).toLocaleString('en-US')} kg` : '30 kg'}</td>
                      <td>{restricted(x)}</td>
                      <td><StatusPill tone={r.status === 'pending' ? 'warning' : 'info'}>{r.status === 'pending' ? 'Waiting for approval' : 'Draft'}</StatusPill></td>
                      {access.canEditRates ? <td /> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>

      <DsFeedback msg={msg} testId="rates-msg" />

      <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-[1.5fr_1fr]">
        <div className="grid min-w-0 gap-ods-gap">
          {access.canEditRates ? (
            <Panel id="import" title="Import a carrier price list" description="CSV from the carrier. Preview first, nothing changes until approved." headingLevel={2}>
              <Importer key={importerKey} cards={cards} seed={seed} onDone={(m) => setMsg(m)} fixture={fixture} />
            </Panel>
          ) : null}
          {access.canEditRates ? (
            <Panel id="new-card" title="New rate card" description="One card, checked and approved the same way as a price list." headingLevel={2}>
              <NewCardForm
                onCheck={(d) => {
                  setSeed(d);
                  setImporterKey((k) => k + 1);
                  document.getElementById('import')?.scrollIntoView({ behavior: 'smooth' });
                }}
              />
            </Panel>
          ) : null}
        </div>

        <div className="grid min-w-0 gap-ods-gap">
          <Panel title={`Waiting for approval (${waiting.length})`} headingLevel={2} data-testid="rate-waiting">
            {waiting.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">Nothing is waiting.</p>
            ) : (
              <div className="grid gap-4">
                {waiting.map((w) => {
                  const mine = w.proposed_by === access.userId;
                  const keys = w.counts.keys ?? [];
                  return (
                    <div key={w.id} className="grid gap-2 border-b border-ods-line pb-3 last:border-0 last:pb-0" data-testid={`rate-waiting-${w.id}`}>
                      <KeyValueList
                        columns={1}
                        rows={[
                          ['Change', <span key="chg">{w.file_name ?? 'New rate card'} · {w.counts.new ?? 0} new, {w.counts.changed ?? 0} changed{keys.length > 0 ? <span className="block font-mono text-ods-small text-ods-slate">{keys.slice(0, 4).join(', ')}{keys.length > 4 ? ` +${keys.length - 4} more` : ''}</span> : null}</span>],
                          ['Proposed by', `${w.proposed_by_name ?? 'Staff'} · ${fmtDate(w.submitted_at ?? w.created_at, true)}`],
                          ['Effective from', 'When approved'],
                          ['Orders already paid', 'Keep the card they were quoted with'],
                        ]}
                      />
                      {access.canEditRates ? (
                        rejectId === w.id ? (
                          <form
                            className="flex flex-wrap items-end gap-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              act(rejectRateImportAction(w.id, rejectReason).then((x) => { if (x.ok) setRejectId(null); return x; }));
                            }}
                          >
                            <Field label="Why is it rejected?" required className="min-w-[180px]">
                              <Input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} autoFocus />
                            </Field>
                            <Button type="submit" variant="danger" intent="destructive" appearance="soft" iconStart={CircleX} size="sm" disabled={pending || !rejectReason.trim()} disabledReason={!rejectReason.trim() ? 'Enter a reason' : undefined}>
                              Reject
                            </Button>
                            <Button variant="link" intent="secondary" appearance="soft" iconStart={X} size="sm" onClick={() => setRejectId(null)}>Cancel</Button>
                          </form>
                        ) : (
                          <div className="flex flex-wrap items-start gap-2">
                            <Button
                              size="sm"
                              intent="success"
                              appearance="soft"
                              iconStart={CircleCheck}
                              disabled={pending || mine}
                              disabledReason={mine ? 'You can\u2019t approve a change you proposed.' : undefined}
                              data-testid={`rate-approve-${w.id}`}
                              onClick={() => act(approveRateImportAction(w.id))}
                            >
                              Approve
                            </Button>
                            <Button variant="secondary" intent="destructive" appearance="soft" iconStart={CircleX} size="sm" disabled={pending} data-testid={`rate-reject-${w.id}`} onClick={() => { setRejectId(w.id); setRejectReason(''); }}>
                              Reject
                            </Button>
                          </div>
                        )
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>

          {drafts.length > 0 ? (
            <Panel title="Your drafts" headingLevel={2} data-testid="rate-drafts">
              <div className="grid gap-3">
                {drafts.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-ods-small">
                    <span>
                      {d.file_name ?? 'New rate card'} · {d.counts.new ?? 0} new, {d.counts.changed ?? 0} changed, {d.counts.errors ?? 0} left out · {fmtDate(d.created_at)}
                    </span>
                    <span className="flex gap-2">
                      <Button
                        variant="secondary"
                        intent="edit"
                        appearance="soft"
                        iconStart={Pencil}
                        size="sm"
                        onClick={() => {
                          const raws = d.rows.map((r) => ({
                            carrier_code: String(r.carrier_code ?? ''),
                            method: String(r.method ?? ''),
                            carrier_service_code: String(r.carrier_service_code ?? ''),
                            service_label: String(r.service_label ?? ''),
                            country: String(r.country ?? ''),
                            base_usd: r.base_cents == null ? '' : (Number(r.base_cents) / 100).toFixed(2),
                            per_100g_usd: r.per_100g_cents == null ? '' : (Number(r.per_100g_cents) / 100).toFixed(2),
                            step_g: String(r.step_g ?? ''),
                            max_weight_g: String(r.max_weight_g ?? ''),
                            volumetric_divisor: String(r.volumetric_divisor ?? ''),
                            days_min: String(r.days_min ?? ''),
                            days_max: String(r.days_max ?? ''),
                            battery: r.allows_battery ? 'yes' : 'no',
                            liquid: r.allows_liquid ? 'yes' : 'no',
                            magnet: r.allows_magnet ? 'yes' : 'no',
                            powder: r.allows_powder ? 'yes' : 'no',
                            fuel_pct: r.fuel_surcharge_bp == null ? '' : String(Number(r.fuel_surcharge_bp) / 100),
                            remote_area_fee_usd: r.remote_area_fee_cents == null ? '' : (Number(r.remote_area_fee_cents) / 100).toFixed(2),
                          }));
                          setSeed({ source: d.source, fileName: d.file_name, raws, map: {}, id: d.id });
                          setImporterKey((k) => k + 1);
                          document.getElementById('import')?.scrollIntoView({ behavior: 'smooth' });
                        }}
                      >
                        Open
                      </Button>
                      <Button variant="link" intent="destructive" appearance="soft" iconStart={Trash2} size="sm" disabled={pending} onClick={() => act(deleteRateDraftAction(d.id))}>Delete draft</Button>
                    </span>
                  </div>
                ))}
              </div>
            </Panel>
          ) : null}

          <Panel title="Test a quote" headingLevel={2}>
            <TestQuote countries={countries} fixture={fixture} cards={cards} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

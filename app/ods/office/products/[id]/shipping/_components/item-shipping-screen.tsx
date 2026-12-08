'use client';
// Item-master shipping and customs data editor. Free text in ("285G", "23.5kg", "70*80*175mm", "63个/箱"), numbers stored.
// "Check" shows the parsed figures, the arithmetic problems and which dropship products change; Save needs a reason and, when
// the carton looks too heavy, an explicit confirmation. The change history is underneath.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Save, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { attestItemHsAction, checkItemShippingAction, saveItemShippingAction, type CheckResult, type ItemInput } from '@/app/office/products/item-shipping-actions';

type Key = keyof ItemInput;
export type ItemShippingData = {
  productId: string; itemId: string; sku: string | null; title: string;
  current: Record<Key, string>;
  supplierText: Partial<Record<Key, string | null>>;
  /** 302: the tariff check of the CURRENT HS code (a new code is a new declaration) */
  tariff: { checked: boolean; by: string | null; at: string | null };
  currentProblems: string[]; currentWarnings: string[];
  affected: { id: string; model_no: string | null; title: string; status: string }[];
  history: { id: string; field: string; old: string | null; new: string | null; raw: string | null; reason: string; affected: number; by: string; at: string }[];
};

const FIELDS: { key: Key; label: string; hint: string }[] = [
  { key: 'net_weight', label: 'Net weight (one unit)', hint: 'e.g. 285g or 0.285kg' },
  { key: 'product_size', label: 'Product size', hint: 'e.g. 70*80*175mm or 7*8*17.5cm' },
  { key: 'retail_box', label: 'Retail box size', hint: 'the box one unit ships in, e.g. 68*63*175mm' },
  { key: 'carton_size', label: 'Carton size', hint: 'outer carton, e.g. 565*339*380mm' },
  { key: 'qty_per_carton', label: 'Units per carton', hint: 'e.g. 75, 75pcs/CTN or 63个/箱' },
  { key: 'gross_weight', label: 'Carton gross weight', hint: 'the full carton, e.g. 23.5kg' },
  { key: 'origin_country', label: 'Origin', hint: '2-letter country code, e.g. CN' },
  { key: 'hs_code', label: 'HS code', hint: '6+ digits to be declarable; changing it unticks "HS checked"' },
  { key: 'moq', label: 'MOQ', hint: 'minimum factory order, e.g. 3000' },
];
const FIELD_LABEL: Record<string, string> = {
  net_weight_g: 'Net weight (g)', gross_weight_g: 'Carton gross (g)', qty_per_carton: 'Units per carton', moq: 'MOQ', hs_code: 'HS code',
  origin_country: 'Origin', product_size_cm: 'Product size (cm)', retail_box_cm: 'Retail box (cm)', carton_size_cm: 'Carton size (cm)',
};
const fmt = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ItemShippingScreen({ data }: { data: ItemShippingData }) {
  const router = useRouter();
  const [form, setForm] = useState<Record<Key, string>>(data.current);
  const [reason, setReason] = useState('');
  const [accept, setAccept] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  // only the fields that differ from what is stored are sent (an emptied field clears it)
  const changed = (): ItemInput => Object.fromEntries(FIELDS.filter((f) => form[f.key].trim() !== data.current[f.key].trim()).map((f) => [f.key, form[f.key]]));
  const dirty = Object.keys(changed()).length > 0;

  const runCheck = () => start(async () => {
    setMsg(null);
    setCheck(await checkItemShippingAction(data.itemId, changed()));
  });
  const save = () => start(async () => {
    setMsg(null);
    const r = await saveItemShippingAction(data.itemId, data.productId, changed(), reason, accept);
    if (!r.ok) {
      setCheck({ ok: false, errors: r.errors, warnings: r.warnings, affected_products: check?.affected_products });
      setMsg({ ok: false, text: r.needs_confirmation ? 'Confirm the warning below, then save again.' : 'Not saved — fix the problems below.' });
      return;
    }
    setMsg({ ok: true, text: r.unchanged ? 'Nothing changed.' : `Saved. ${r.changes.length} figure(s) corrected; ${r.affected} dropship product(s) updated${r.routes_recomputed ? `, ${r.routes_recomputed} shipping estimate(s) recomputed` : ''}.` });
    setReason(''); setAccept(false); setCheck(null);
    router.refresh();
  });

  const shown = check ?? { ok: data.currentProblems.length === 0, errors: data.currentProblems, warnings: data.currentWarnings, affected_products: data.affected };
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="m-0 text-ods-h2 font-bold text-ods-navy">Shipping and customs data</h1>
        <p className="m-0 mt-1 text-ods-body text-ods-slate"><span className="font-mono">{data.sku ?? '—'}</span> · {data.title}</p>
        <p className="m-0 mt-1 text-ods-small text-ods-slate">These figures drive freight pricing and customs declarations for every dropship product linked to this item.</p>
      </header>

      <section className="rounded-ods-card border border-ods-line bg-white p-4" data-testid="item-shipping-form">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={`${f.hint}${data.supplierText[f.key] ? ` · supplier sheet: ${data.supplierText[f.key]}` : ''}`}>
              <Input value={form[f.key]} onChange={(e) => { setForm((s) => ({ ...s, [f.key]: e.target.value })); setCheck(null); }} autoComplete="off" data-testid={`im-${f.key}`} />
            </Field>
          ))}
        </div>
      </section>

      <section className="rounded-ods-card border border-ods-line bg-white p-4 grid gap-2" data-testid="item-hs-tariff">
        <h2 className="m-0 text-ods-h3 font-bold text-ods-navy">HS code check</h2>
        {data.tariff.checked ? (
          <p className="m-0 text-ods-small text-ods-success" data-testid="item-hs-checked">
            {data.current.hs_code} checked against the tariff{data.tariff.by ? ` by ${data.tariff.by}` : ''}{data.tariff.at ? ` on ${fmt(data.tariff.at)}` : ''}. Every dropship product using this code inherits it — no second tick.
          </p>
        ) : (
          <div className="grid gap-2">
            <p className="m-0 text-ods-small text-ods-slate">
              {data.current.hs_code ? `${data.current.hs_code} is not yet checked against the tariff. Linked dropship products can’t be published until it is (or each checks it itself).` : 'No HS code yet.'}
            </p>
            {data.current.hs_code && data.current.hs_code.replace(/\D/g, '').length >= 6 ? (
              <div>
                <Button variant="secondary" intent="verify" appearance="outline" iconStart={ShieldCheck} disabled={pending || form.hs_code.trim() !== data.current.hs_code.trim()} data-testid="item-hs-attest"
                  onClick={() => start(async () => {
                    const r = await attestItemHsAction(data.itemId, data.productId, data.current.hs_code);
                    setMsg(r.ok ? { ok: true, text: 'HS code checked against the tariff.' } : { ok: false, text: r.error ?? 'Not saved.' });
                    if (r.ok) router.refresh();
                  })}>
                  I checked this HS code against the tariff
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      <section className="rounded-ods-card border border-ods-line bg-white p-4 grid gap-2" data-testid="item-shipping-check" aria-live="polite">
        {shown.errors.length ? (
          <div className="rounded-ods-control border border-ods-danger/40 bg-ods-danger/5 p-3 text-ods-danger" role="alert" data-testid="im-errors">
            <strong>{check ? 'Can’t save:' : 'The figures on file don’t add up:'}</strong>
            <ul className="m-0 mt-1 ps-5">{shown.errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        ) : null}
        {shown.warnings.length ? (
          <div className="rounded-ods-control border border-ods-warning/40 bg-ods-warning/5 p-3" data-testid="im-warnings">
            <strong>Check this:</strong>
            <ul className="m-0 mt-1 ps-5">{shown.warnings.map((e) => <li key={e}>{e}</li>)}</ul>
            <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} data-testid="im-accept" /> The figures are right — save anyway</label>
          </div>
        ) : null}
        <p className="m-0 text-ods-small" data-testid="im-affected">
          {(shown.affected_products ?? []).length
            ? <>Saving changes {(shown.affected_products ?? []).length} linked dropship product(s): {(shown.affected_products ?? []).map((p, i) => (
                <span key={p.id}>{i ? ', ' : ''}<Link className="underline" href={`/office/dropship/${p.id}`}>{p.model_no ?? p.title}</Link></span>))}. Their billed weight and shipping estimates are recomputed and their owners are told.</>
            : 'No dropship product is linked to this item.'}
        </p>
        <Field label="Reason for the correction" required hint="kept with every change — e.g. “supplier re-measured the carton (email 5 Dec)”">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} data-testid="im-reason" />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" intent="verify" appearance="outline" iconStart={ShieldCheck} onClick={runCheck} disabled={pending || !dirty} data-testid="im-check">Check</Button>
          <Button intent="success" appearance="solid" iconStart={Save} onClick={save} disabled={pending || !dirty || reason.trim().length < 5} data-testid="im-save">Save corrections</Button>
        </div>
        {msg ? <p className={`m-0 text-ods-small ${msg.ok ? 'text-ods-success' : 'text-ods-danger'}`} role={msg.ok ? 'status' : 'alert'} data-testid="im-msg">{msg.text}</p> : null}
      </section>

      <section className="rounded-ods-card border border-ods-line bg-white p-4" data-testid="im-history">
        <h2 className="m-0 mb-2 text-ods-h3 font-bold text-ods-navy">Change history</h2>
        {data.history.length === 0 ? <p className="m-0 text-ods-small text-ods-slate">No corrections yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-ods-small">
              <thead><tr className="text-start"><th className="text-start">When</th><th className="text-start">Field</th><th className="text-start">Old → new</th><th className="text-start">Typed</th><th className="text-start">Who</th><th className="text-start">Reason</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id} className="border-t border-ods-line align-top">
                    <td className="whitespace-nowrap">{fmt(h.at)}</td>
                    <td>{FIELD_LABEL[h.field] ?? h.field}</td>
                    <td className="font-mono">{h.old ?? '—'} → {h.new ?? '—'}</td>
                    <td className="font-mono">{h.raw ?? '—'}</td>
                    <td>{h.by}</td>
                    <td>{h.reason}{h.affected ? ` (${h.affected} dropship product(s))` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

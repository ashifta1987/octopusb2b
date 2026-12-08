'use client';
// Stock flow · blind count (/office/warehouse/inbound/[id]/count). The page data has NO expected quantity and no earlier
// count's figure (wh_count_sheet); the database compares. Equal → released lot + stock on hand. Different → recount by
// someone else, then a blocked lot until a supervisor approves. Who counted, and when, is shown.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Textarea } from '@octopus/ui/components/input';
import { Segmented } from '@octopus/ui/components/segmented';
import { countLineAction } from '@/app/office/warehouse/inbound-actions';
import { ASN_STATUS, LINE_STATUS, fmtDay, fmtWh, itemText, type ItemLabel } from '@/lib/warehouse-inbound';
import { InlineNotice } from '../../_components/sales-bits';
import { KeyValueList, WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, type Msg } from './wh-ods';
import { optionsText } from './receive-stock-form';

export type CountSheet = {
  me: string;
  asn: {
    id: string; code: string; warehouse_code: string; status: string; supplier_ref: string | null; expected_date: string;
    cartons: number | null; pallets: number | null; owner: string;
  };
  lines: {
    id: string; item: ItemLabel; cartons: number | null; status: string; needs: 'count' | 'recount' | null;
    product: { model_no: string; title: string | null; options: Record<string, string> | null } | null;
    counts: { pass: 1 | 2; by: string | null; by_name: string | null; at: string }[];
    lot: { code: string; status: string } | null;
  }[];
};
type SheetLine = CountSheet['lines'][number];

export function lineTitle(l: Pick<SheetLine, 'item' | 'product'>) {
  if (l.product) return [l.product.model_no, l.product.title].filter(Boolean).join(' · ');
  return itemText(l.item);
}

/** Codes a scan may match for this line: the client barcode / SKU, or our model no. */
function scanCodes(l: SheetLine) {
  return [l.item?.barcode, l.item?.sku, l.product?.model_no].filter((c): c is string => Boolean(c)).map((c) => c.trim().toUpperCase());
}

function BlindCountForm({ code, line, pass, blockedReason }: { code: string; line: SheetLine; pass: 1 | 2; blockedReason?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [scan, setScan] = useState('');
  const [units, setUnits] = useState('');
  const [condition, setCondition] = useState<'good' | 'damaged'>('good');
  const [damaged, setDamaged] = useState('');
  const [note, setNote] = useState('');
  const codes = scanCodes(line);
  const scanned = scan.trim().toUpperCase();
  const scanState = !scanned ? null : codes.includes(scanned) ? 'match' : codes.length ? 'mismatch' : 'unknown';
  const dmg = condition === 'damaged' ? damaged : '0';
  const why = blockedReason
    ?? (!/^\d+$/.test(units) ? 'Enter the units you counted'
      : condition === 'damaged' && !/^\d+$/.test(damaged) ? 'Enter the damaged units'
      : scanState === 'mismatch' ? 'The scanned code is not this product — check the carton'
      : undefined);

  return (
    <form
      className="flex flex-col gap-3"
      data-testid={`wh-blind-form-${pass}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (why) return;
        start(async () => {
          const r = await countLineAction(code, line.id, Number(units), Number(dmg), note);
          setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : (r.error ?? 'Something went wrong.') });
          if (r.ok) router.refresh();
        });
      }}
    >
      <Field
        label="Scan"
        optional
        id={`wh-blind-scan-${line.id}`}
        hint={scanState === 'match' ? 'Matches this product.' : scanState === 'unknown' ? 'This product has no barcode on file; check the label by eye.' : 'Scan a carton or unit label to check it is this product.'}
        error={scanState === 'mismatch' ? 'This code is not this product. Check the carton before counting.' : undefined}
      >
        <Input value={scan} onChange={(e) => setScan(e.target.value)} autoComplete="off" className="font-mono" disabled={Boolean(blockedReason)} data-testid="wh-blind-scan" />
      </Field>
      <Field label={pass === 1 ? 'Units counted (good)' : 'Units counted (good) — recount'} required id={`wh-blind-units-${line.id}`}>
        <Input
          inputMode="numeric"
          pattern="[0-9]*"
          value={units}
          onChange={(e) => setUnits(e.target.value.replace(/\D/g, ''))}
          className="min-h-[64px] text-[28px] font-bold tabular-nums"
          disabled={Boolean(blockedReason)}
          data-testid="wh-blind-units"
        />
      </Field>
      <div className="flex flex-col gap-1">
        <span className="text-ods-label font-semibold text-ods-navy" aria-hidden="true">Condition</span>
        <Segmented
          label="Condition"
          value={condition}
          onChange={(v) => setCondition(v as 'good' | 'damaged')}
          options={[
            { value: 'good', label: 'All good', testId: 'wh-blind-cond-good' },
            { value: 'damaged', label: 'Some damaged', testId: 'wh-blind-cond-damaged' },
          ]}
        />
      </div>
      {condition === 'damaged' ? (
        <Field label="Damaged units" required id={`wh-blind-dmg-${line.id}`} hint="Counted separately; damaged units are never put on hand as good stock.">
          <Input inputMode="numeric" value={damaged} onChange={(e) => setDamaged(e.target.value.replace(/\D/g, ''))} className="min-h-[52px] text-[20px]" data-testid="wh-blind-damaged" />
        </Field>
      ) : null}
      <Field label="Note" optional id={`wh-blind-note-${line.id}`}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} disabled={Boolean(blockedReason)} />
      </Field>
      <div>
        <Button type="submit" intent="success" appearance="solid" iconStart={Save} disabled={pending || Boolean(why)} disabledReason={why} loading={pending} className="min-h-[52px] w-full sm:w-auto" data-testid={`wh-blind-submit-${pass}`}>
          {pass === 1 ? 'Save count' : 'Save recount'}
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-blind-msg" />
    </form>
  );
}

function LineCard({ sheet, line, open }: { sheet: CountSheet; line: SheetLine; open: boolean }) {
  const [label, tone] = LINE_STATUS[line.status] ?? [line.status, 'neutral'];
  const first = line.counts.find((c) => c.pass === 1);
  const who = (c: { by: string | null; by_name: string | null }) => (c.by === sheet.me ? 'you' : (c.by_name ?? 'staff'));
  const rows = [
    ...(line.cartons ? [{ label: 'Cartons', value: String(line.cartons) }] : []),
    ...line.counts.map((c) => ({ label: c.pass === 1 ? 'Counted' : 'Recounted', value: `by ${who(c)} · ${fmtWh(c.at)} China time` })),
    ...(line.lot ? [{ label: 'Lot', value: <span className="font-mono">{line.lot.code} · {line.lot.status === 'blocked' ? 'blocked' : 'on hand'}</span> }] : []),
  ];
  return (
    <WhPanel title={lineTitle(line)} subtitle={line.product?.options ? optionsText(line.product.options) : undefined} testId={`wh-blind-line-${line.product?.model_no ?? line.item?.sku ?? line.id}`} actions={<WhStatus tone={tone}>{label}</WhStatus>}>
      {rows.length > 0 ? <KeyValueList rows={rows} /> : null}
      {open && line.needs === 'count' ? (
        <div className={rows.length ? 'mt-4 border-t border-ods-line pt-3' : ''}><BlindCountForm code={sheet.asn.code} line={line} pass={1} /></div>
      ) : null}
      {open && line.needs === 'recount' ? (
        <div className="mt-4 flex flex-col gap-3 border-t border-ods-line pt-3">
          <InlineNotice tone="warning" role="status">
            <strong className="text-ods-navy">Recount needed.</strong> The first count didn’t match the notice. Count again without
            looking at the first count; a different person must do it.
          </InlineNotice>
          <BlindCountForm
            code={sheet.asn.code}
            line={line}
            pass={2}
            blockedReason={first?.by === sheet.me ? 'You did the first count; a different person must recount' : undefined}
          />
        </div>
      ) : null}
      {line.status === 'blocked' ? (
        <div className="mt-4">
          <InlineNotice tone="danger" role="status">
            <strong className="text-ods-navy">Waiting for a supervisor.</strong> Both counts differ from the notice; the lot is not on
            hand until approved on <WhInlineLink href="/office/warehouse/counts">Counts and lots</WhInlineLink>.
          </InlineNotice>
        </div>
      ) : null}
    </WhPanel>
  );
}

export function BlindCountScreen({ sheet }: { sheet: CountSheet }) {
  const a = sheet.asn;
  const [label, tone] = ASN_STATUS[a.status] ?? [a.status, 'neutral'];
  const open = a.status === 'arrived' || a.status === 'receiving';
  const left = sheet.lines.filter((l) => l.needs).length;
  return (
    <div className="flex max-w-[760px] flex-col gap-4" data-testid="wh-blind-count">
      <WhPanel title={<span className="font-mono">{a.code}</span>} actions={<WhStatus tone={tone}>{label}</WhStatus>} testId="wh-blind-head">
        <KeyValueList
          rows={[
            { label: 'Owner', value: a.owner },
            ...(a.supplier_ref ? [{ label: 'Supplier ref', value: a.supplier_ref }] : []),
            { label: 'Arrives', value: fmtDay(a.expected_date) },
            { label: 'Lines to count', value: `${left} of ${sheet.lines.length}` },
          ]}
        />
        <div className="mt-3">
          {open ? (
            <InlineNotice tone="info" role="status">
              <strong className="text-ods-navy">Blind count.</strong> Count what is physically here. The expected quantity is not shown;
              the system compares it for you.
            </InlineNotice>
          ) : a.status === 'submitted' || a.status === 'booked' ? (
            <InlineNotice tone="info" role="status">
              <strong className="text-ods-navy">Not checked in yet.</strong> Counting opens once the delivery is checked in at the{' '}
              <WhInlineLink href="/office/warehouse/dock">dock</WhInlineLink>.
            </InlineNotice>
          ) : null}
        </div>
      </WhPanel>
      {sheet.lines.map((l) => <LineCard key={l.id} sheet={sheet} line={l} open={open} />)}
    </div>
  );
}

'use client';
// ODS T9 · Warehouse OS Reports targets and retention settings panel (Part B).
import { useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { saveServiceSettingsAction } from '@/app/office/warehouse/w6-actions';
import type { RetentionRow } from '@/lib/warehouse-w6';
import { MsgLine, WhPanel, useRun } from './wh-ods';

function Row({ r }: { r: RetentionRow }) {
  const save = useRun();
  const [d, setD] = useState(r.dock_to_shelf_target_hours?.toString() ?? '');
  const [h, setH] = useState(r.handoff_target_hours?.toString() ?? '');
  const [days, setDays] = useState(r.return_photo_retention_days?.toString() ?? '');
  const id = r.warehouse_code;

  return (
    <section
      className="flex flex-col gap-3 rounded-ods-card border border-ods-line bg-ods-canvas p-4"
      data-testid={`wh-set-${id}`}
      aria-labelledby={`wh-set-h-${id}`}
    >
      <h3 id={`wh-set-h-${id}`} className="m-0 text-ods-body font-bold text-ods-navy">
        {r.warehouse} ({id})
      </h3>
      <ul className="m-0 flex flex-col gap-0.5 pl-4 text-ods-small text-ods-slate">
        <li>
          Packing photos are kept {r.evidence_retention_days} days (Packing station settings), then deleted by the nightly job:{' '}
          {r.evidence_due} waiting, {r.evidence_purged} deleted so far.
        </li>
        <li>
          Return photos:{' '}
          {r.return_photo_retention_days == null
            ? 'kept (no retention set)'
            : `kept ${r.return_photo_retention_days} days after the return is finished`}{' '}
          — {r.return_photos_due} waiting, {r.return_photos_purged} deleted so far.
        </li>
        <li>Product photos and label files no record points at are deleted after 30 days.</li>
      </ul>

      {r.can_edit ? (
        <form
          className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.run(() => saveServiceSettingsAction({ warehouse: id, dockToShelf: d, handoff: h, returnPhotoDays: days }));
          }}
        >
          <Field label="Dock-to-shelf target (hours)" id={`wh-set-d2s-${id}`}>
            <Input inputMode="numeric" value={d} onChange={(e) => setD(e.target.value)} placeholder="No target" />
          </Field>
          <Field label="Order-to-handoff target (hours)" id={`wh-set-ho-${id}`}>
            <Input inputMode="numeric" value={h} onChange={(e) => setH(e.target.value)} placeholder="No target" />
          </Field>
          <Field label="Keep return photos (days)" id={`wh-set-rp-${id}`}>
            <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="Keep" />
          </Field>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
            <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={Save} size="sm" loading={save.pending} disabled={save.pending} data-testid={`wh-set-save-${id}`}>
              Save targets and retention
            </Button>
            <MsgLine msg={save.msg} testId={`wh-set-msg-${id}`} />
          </div>
        </form>
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">
          Targets: dock to shelf {r.dock_to_shelf_target_hours == null ? 'not set' : `${r.dock_to_shelf_target_hours} h`}, order to handoff{' '}
          {r.handoff_target_hours == null ? 'not set' : `${r.handoff_target_hours} h`}. A warehouse admin changes them.
        </p>
      )}
    </section>
  );
}

export function SettingsCard({ rows }: { rows: RetentionRow[] }) {
  return (
    <WhPanel
      title="Targets and retention"
      subtitle="No target means no bar — a bar is only drawn against a target someone set. Deleted photo files cannot be restored; the records stay."
      testId="wh-rep-settings"
    >
      {rows.length === 0 ? (
        <p className="m-0 text-ods-body text-ods-slate">No warehouse to show.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((r) => (
            <Row key={r.warehouse_code} r={r} />
          ))}
        </div>
      )}
    </WhPanel>
  );
}

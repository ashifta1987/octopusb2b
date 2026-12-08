'use client';
// Entry point 3 — bulk "Add images from Sourcing" on the Dropship products list. Always a DRY RUN first: the report
// (per product: Sourcing photos, images it would gain, duplicates skipped, bytes) is shown, and nothing is written until
// a person presses "Copy images" on that report.
import { useState, useTransition } from 'react';
import { Copy, Plus, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { bulkImagesFromSourcingAction } from '@/app/office/dropship/sourcing-image-actions';
import type { ImageRunResult } from '@/lib/dropship-sourcing-images';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

export function BulkSourcingImages({ formId }: { formId: string }) {
  const [pending, start] = useTransition();
  const [report, setReport] = useState<{ ids: string[]; rows: ImageRunResult[]; applied: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const selectedIds = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>(`#${formId} input[name="ids"]:checked`)).map((i) => i.value);

  const dryRun = () => {
    const ids = selectedIds();
    setErr(null);
    if (!ids.length) { setErr('Select at least one product first.'); return; }
    start(async () => {
      const r = await bulkImagesFromSourcingAction(ids, true);
      if (r.ok) setReport({ ids, rows: r.results, applied: false });
      else setErr(r.error);
    });
  };
  const apply = () => {
    if (!report) return;
    start(async () => {
      const r = await bulkImagesFromSourcingAction(report.ids, false);
      if (r.ok) setReport({ ids: report.ids, rows: r.results, applied: true });
      else setErr(r.error);
    });
  };
  const totals = report?.rows.reduce((t, r) => ({ add: t.add + r.added, dup: t.dup + r.alreadyPresent, bytes: t.bytes + r.bytes }), { add: 0, dup: 0, bytes: 0 });

  return (
    <>
      <Button type="button" variant="secondary" intent="create" appearance="outline" iconStart={Plus} size="sm" onClick={dryRun} loading={pending && !report} data-testid="bulk-sourcing-images-btn">
        Add images from Sourcing
      </Button>
      {err ? <span role="alert" className="text-ods-small text-ods-danger">{err}</span> : null}
      {report ? (
        <div role="dialog" aria-modal="true" aria-label="Add images from Sourcing" className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" data-testid="bulk-sourcing-images-report">
          <div className="max-h-[85vh] w-full max-w-[860px] overflow-auto rounded-ods-card bg-ods-surface p-5 shadow-ods-card">
            <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">
              {report.applied ? 'Images copied from Sourcing' : 'Dry run — nothing has been written yet'}
            </h2>
            <p className="m-0 mt-1 text-ods-small text-ods-slate">
              {report.applied
                ? 'Each copied image needs a brand review on its product before it can be published.'
                : `Would add ${totals!.add} image(s) · ${totals!.dup} already present · ${kb(totals!.bytes)} in total. Copied images are appended, never replace existing ones, and start “needs brand review”.`}
            </p>
            <table className="ds-tbl mt-3 w-full">
              <thead>
                <tr><th scope="col">Product</th><th scope="col">Sourcing photos</th><th scope="col">{report.applied ? 'Added' : 'Would add'}</th><th scope="col">Already present</th><th scope="col">Size</th><th scope="col">Notes</th></tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.productId}>
                    <td className="font-mono">{r.modelNo ?? r.productId.slice(0, 8)}</td>
                    <td>{r.linked ? r.sourcePhotos : 'No Sourcing link'}</td>
                    <td>{r.added}</td>
                    <td>{r.alreadyPresent}</td>
                    <td>{r.bytes ? kb(r.bytes) : '—'}</td>
                    <td className="text-ods-small">{r.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-4 flex flex-wrap gap-2">
              {!report.applied && totals!.add > 0 ? (
                <Button type="button" intent="success" appearance="solid" iconStart={Copy} onClick={apply} loading={pending} data-testid="bulk-sourcing-images-apply">
                  Copy {totals!.add} image{totals!.add === 1 ? '' : 's'}
                </Button>
              ) : null}
              <Button type="button" variant="secondary" intent="secondary" appearance="outline" iconStart={X} onClick={() => { setReport(null); if (report.applied) window.location.reload(); }}>
                {report.applied ? 'Done' : 'Cancel'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

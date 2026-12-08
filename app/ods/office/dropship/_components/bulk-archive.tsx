'use client';
// "Archive selected": never archives straight away. Opens the archive dialog, which evaluates every selected product
// (reserved stock blocks, on-hand stock needs a reason with "Pause instead" first, open inbound notices and blocked lots
// are listed) and reports per product what was archived and what was skipped and why.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Archive } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { ArchiveDialog } from '@/app/office/dropship/archive-dialog';

export function BulkArchive({ formId }: { formId: string }) {
  const router = useRouter();
  const [ids, setIds] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const open = () => {
    const sel = Array.from(document.querySelectorAll<HTMLInputElement>(`#${formId} input[name="ids"]:checked`)).map((i) => i.value);
    setErr(sel.length ? null : 'Select at least one product first.');
    if (sel.length) setIds(sel);
  };
  return (
    <>
      <Button type="button" variant="secondary" intent="warning" appearance="outline" iconStart={Archive} size="sm" onClick={open} data-testid="bulk-archive-btn">Archive selected</Button>
      {err ? <span role="alert" className="text-ods-small text-ods-danger">{err}</span> : null}
      {ids ? <ArchiveDialog productIds={ids} onClose={() => { setIds(null); router.refresh(); }} /> : null}
    </>
  );
}

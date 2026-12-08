'use client';

import { Input } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';

/** Shared dynamically-loaded "Save as view" dialog for Back Office list screens (removes Modal + Input from initial bundles). */
export function SaveViewModal({
  open,
  onClose,
  description,
  value,
  onChange,
  onConfirm,
  placeholder,
  error,
}: {
  open: boolean;
  onClose: () => void;
  description: string;
  value: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  placeholder?: string;
  error?: string | null;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Save as view" description={description} confirmLabel="Save view" confirmIntent="success" onConfirm={onConfirm}>
      <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
        View name
        <Input value={value} onChange={(e) => onChange(e.target.value)} maxLength={60} placeholder={placeholder} />
      </label>
      {error ? <p className="mt-2 text-ods-small text-ods-danger">{error}</p> : null}
    </Modal>
  );
}

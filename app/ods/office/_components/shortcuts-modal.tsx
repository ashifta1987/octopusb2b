'use client';

import { Modal } from '@octopus/ui/components/modal';
import { ShortcutsList, type ShortcutItem } from '@octopus/ui/components/shortcuts-list';

export function OfficeShortcutsModal({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: ShortcutItem[];
}) {
  return (
    <Modal open={open} onClose={onClose} title="Keyboard shortcuts" size="md" data-testid="shortcuts-dialog">
      {/* focusable list: on phones the dialog body scrolls, and a scroll region needs keyboard access (axe) */}
      <div tabIndex={0} role="group" aria-label="Shortcut list" className="rounded-ods-control">
        <ShortcutsList items={items} caption="On a Mac, Ctrl also works as ⌘." />
      </div>
    </Modal>
  );
}

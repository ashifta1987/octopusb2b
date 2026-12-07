import type { ReactNode } from 'react';

/** Stock flow · the blind count is a floor screen (scanner / handheld): COMFORTABLE density inside the compact frame, like Receive. */
export default function OdsBlindCountLayout({ children }: { children: ReactNode }) {
  return (
    <div data-density="comfortable" data-testid="ods-comfortable-area">
      {children}
    </div>
  );
}

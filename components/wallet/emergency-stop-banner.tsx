import { getCustomerBillingControlsStatus } from '@/lib/core/wallet-customer';
import { getStaffBillingControls } from '@/lib/core/wallet-staff';

export function EmergencyStopBanner({
  theme = 'classic',
  reason,
}: {
  theme?: 'classic' | 'ods';
  reason?: string | null;
}) {
  if (theme === 'ods') {
    return (
      <div
        role="alert"
        data-testid="emergency-stop-banner"
        className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-ods-card border border-ods-danger bg-ods-danger-tint px-4 py-3 text-ods-body font-semibold text-ods-danger"
      >
        <span>
          New debits paused — refunds and history unaffected
          {reason ? <span className="ms-2 font-normal">({reason})</span> : null}
        </span>
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid="emergency-stop-banner"
      className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-bad/40 bg-bad-bg px-4 py-3 text-sm font-semibold text-bad"
    >
      <span>
        New debits paused — refunds and history unaffected
        {reason ? <span className="ml-2 font-normal">({reason})</span> : null}
      </span>
    </div>
  );
}

export async function CustomerEmergencyStopBanner({ theme = 'classic' }: { theme?: 'classic' | 'ods' }) {
  const controls = await getCustomerBillingControlsStatus();
  if (controls.newDebitsEnabled) return null;
  return <EmergencyStopBanner theme={theme} />;
}

export async function StaffEmergencyStopBanner({ theme = 'classic' }: { theme?: 'classic' | 'ods' }) {
  const controls = await getStaffBillingControls();
  if (!controls || controls.newDebitsEnabled) return null;
  return <EmergencyStopBanner theme={theme} reason={controls.emergencyStopReason} />;
}

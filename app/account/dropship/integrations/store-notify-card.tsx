'use client';

import { useState, useTransition } from 'react';
import { DsCard, DsNotice, DsSwitch } from '@/components/dropship-ui';
import type { StoreNotifySettings } from '@/lib/dropship-store-notify';
import { setStoreNotifyAction, type NotifyResult } from './notify-actions';

/**
 * 364 · Shipping emails to buyers, per connected Shopify store. Off by default. The switch saves at once (owner / manager only;
 * the database checks the role again). When buyer emails are switched off for this environment the choice is still saved but
 * nothing is sent — the notice says so.
 */
export function StoreNotifyCard({ settings, envOn }: { settings: StoreNotifySettings | null; envOn: boolean }) {
  const [on, setOn] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((settings?.stores ?? []).map((s) => [s.id, s.notify_customer_on_fulfilment])));
  const [msg, setMsg] = useState<NotifyResult | null>(null);
  const [pending, start] = useTransition();
  if (!settings || !settings.stores.length) return null;
  const live = settings.available && envOn;
  const change = (id: string, next: boolean) => start(async () => {
    const r = await setStoreNotifyAction(id, next);
    setMsg(r);
    if (r.ok) setOn((m) => ({ ...m, [id]: r.on }));
  });
  return (
    <DsCard title="Shipping emails to your buyers" icon="bell" testId="store-notify"
      subtitle="When we send tracking to your store, Shopify can email your buyer its shipping confirmation.">
      <div className="flex flex-col gap-2">
        {!live && (
          <DsNotice tone="info" title="Buyer emails are switched off for now" testId="store-notify-off">
            Your choice is saved, but Shopify is not asked to email buyers until we switch this on.
          </DsNotice>
        )}
        {settings.stores.map((s) => (
          <DsSwitch key={s.id} label={s.shop} checked={Boolean(on[s.id])} onChange={(next) => change(s.id, next)}
            hint={on[s.id] ? 'Shopify emails the buyer when tracking is sent.' : 'No email from Shopify. Tracking is still sent.'}
            disabled={!settings.can_edit || pending}
            disabledReason={!settings.can_edit ? 'Only the account owner or a manager can change this.' : undefined}
            testId={`store-notify-${s.id}`} />
        ))}
        {msg && <div role={msg.ok ? 'status' : 'alert'} className={`text-[13px] ${msg.ok ? 'text-ok' : 'text-bad'}`} data-testid="store-notify-msg">{msg.message}</div>}
      </div>
    </DsCard>
  );
}

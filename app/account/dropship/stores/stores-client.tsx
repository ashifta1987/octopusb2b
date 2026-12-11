'use client';

import { useState } from 'react';
import { DsNotice } from '@/components/dropship-ui';
import { YourStoresCard } from '../integrations/your-stores-card';
import type { C1Result } from '../integrations/c1-actions';
import type { ChannelsPage } from '@/lib/dropship-ds14';

type Conn = NonNullable<ChannelsPage['connections']>[number] & { currency?: string | null; domain?: string | null };

/** Stores page body: the existing "Your stores" card (same component as Integrations), with the disconnect result kept here. */
export function StoresClient({ connections }: { connections: Conn[] }) {
  const [msg, setMsg] = useState<C1Result | null>(null);
  return (
    <>
      {msg && (
        <DsNotice tone={msg.ok ? 'ok' : 'bad'} title={msg.ok ? 'Done' : 'Not done'} testId="stores-msg">{msg.message}</DsNotice>
      )}
      <YourStoresCard connections={connections} onResult={setMsg} />
    </>
  );
}

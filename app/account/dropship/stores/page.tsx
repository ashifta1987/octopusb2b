import { Suspense } from 'react';
import { DsLinkButton, DsNotice, DsPageHeader, DsSkeleton } from '@/components/dropship-ui';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { getMyStores, type MyStore } from '@/lib/dropship-stores';
import { StoresClient } from './stores-client';

export const metadata = { title: 'Stores · Octopus Dropship' };

/**
 * Stores: the merchant's own connected stores (store_connections, read in the merchant session; RLS = own organisation),
 * shown with the same "Your stores" card as Integrations. Connecting a Shopify store starts in the Octopus Dropship app in
 * the Shopify admin (receipt flow → /account/dropship/stores/finish); other platforms connect on Integrations.
 */
async function Guarded() {
  const { session } = await requireDropshipV2Merchant('/account/dropship/stores');
  const org = session.org!;
  let stores: MyStore[] | null = null;
  try { stores = await getMyStores(org.id); } catch { stores = null; }
  const header = <DsPageHeader title="Stores" subtitle="Connect and manage your Shopify or WooCommerce stores." icon="store" />;
  if (!stores) {
    return (
      <div className="flex flex-col gap-5" data-testid="stores-page">
        {header}
        <DsNotice tone="bad" title="Stores could not be loaded" testId="stores-error" action={<DsLinkButton href="/account/dropship/stores" variant="secondary" icon="refresh">Try again</DsLinkButton>}>
          Please try again in a moment.
        </DsNotice>
      </div>
    );
  }
  const connections = stores.map((s) => ({
    id: s.id, platform: s.platform, shop: s.shop_name?.trim() || s.shop_domain, domain: s.shop_domain, store_url: null,
    status: s.status, last_error: s.last_error, last_sync_at: s.last_sync_at, connected_at: s.connected_at, currency: s.shop_currency,
  }));
  return (
    <div className="flex flex-col gap-5" data-testid="stores-page">
      {header}
      {connections.length === 0 ? (
        <DsNotice tone="info" title="No store connected yet" testId="stores-empty"
          action={<DsLinkButton href="/account/dropship/integrations" variant="secondary" icon="link">Integrations</DsLinkButton>}>
          To connect Shopify, install the Octopus Dropship app in your Shopify admin and click Connect to Octopus. Other platforms connect on Integrations.
        </DsNotice>
      ) : (
        <>
          <StoresClient connections={connections} />
          <div><DsLinkButton href="/account/dropship/integrations" variant="secondary" icon="link">Connect another platform</DsLinkButton></div>
        </>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<div className="ds-card"><DsSkeleton immediate /></div>}>
      <Guarded />
    </Suspense>
  );
}

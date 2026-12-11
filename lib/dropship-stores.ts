import 'server-only';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';

/**
 * The merchant's own store connections, read in the merchant's session: store_connections RLS (ds6_own_read: org_id in
 * my_org_ids()) plus an explicit org filter, so another organisation's stores can never appear. Never a key or token:
 * store_connections holds none (Shopify tokens stay in the Shopify app; other platforms' keys are in store_credentials).
 */
export type MyStore = {
  id: string;
  platform: string;
  shop_domain: string;
  shop_name: string | null;
  status: string;
  shop_currency: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  connected_at: string | null;
};

export const getMyStores = cache(async (orgId: string): Promise<MyStore[]> => {
  const sb = await createClient();
  const { data, error } = await sb
    .from('store_connections')
    .select('id, platform, shop_domain, shop_name, status, shop_currency, last_sync_at, last_error, connected_at')
    .eq('org_id', orgId)
    .neq('status', 'disconnected')
    .order('connected_at', { ascending: true, nullsFirst: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as MyStore[];
});

/** Sidebar / header label: the store's name when one is connected, a count when several are, null when none. */
export function storeSwitcherLabel(stores: Pick<MyStore, 'status' | 'shop_name' | 'shop_domain'>[]): string | null {
  const active = stores.filter((s) => s.status === 'active');
  if (active.length === 0) return null;
  if (active.length === 1) return active[0].shop_name?.trim() || active[0].shop_domain;
  return `${active.length} stores connected`;
}

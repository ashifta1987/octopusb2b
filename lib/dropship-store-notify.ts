import 'server-only';
import { createClient } from '@/lib/supabase/server';

/** 364 · per-store "email the buyer" setting of the signed-in merchant (ds_store_notify_settings: own organisation only). */
export type StoreNotifySettings = {
  can_edit: boolean;
  /** false when switched off site-wide or on staging (database side) */
  available: boolean;
  stores: { id: string; shop: string; status: string; notify_customer_on_fulfilment: boolean }[];
};

/** null when it cannot be read (e.g. before migration 364) — the page then simply hides the card. */
export async function getStoreNotifySettings(): Promise<StoreNotifySettings | null> {
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_store_notify_settings');
  if (error || !data) return null;
  return data as StoreNotifySettings;
}

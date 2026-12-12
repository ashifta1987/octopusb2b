import 'server-only';
import { createClient } from '@/lib/supabase/server';
import type { SalesOffer } from '../_components/sales-review';

/** Scope and role checks also run inside the RPC. The record page remains read-only. */
export async function loadSalesReview(rfq: string, isAdmin: boolean) {
  const sb = await createClient();
  const { data, error } = await sb.rpc('ops_v1_sales_quote', { p_rfq: rfq, p_action: 'read' });
  const managed = !error && !!data;
  const offer = managed && !data.restricted && isAdmin ? data as SalesOffer : null;
  return { managed, offer };
}

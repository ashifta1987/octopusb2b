'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { rpcMessage } from '@/lib/dropship-ds6';

/**
 * 364 · "Email my buyer when tracking is sent" per Shopify store. Runs as the signed-in user: ds_store_notify_set checks the
 * 'stores' feature, that the store belongs to the merchant's organisation (else NOT_FOUND) and the setup role (owner / manager;
 * support is refused with ROLE_FORBIDDEN). Server Functions are reachable by direct POST, so the session is checked again here.
 */
export type NotifyResult = { ok: true; on: boolean; message: string } | { ok: false; message: string };
const PATH = '/account/dropship/integrations';
const Input = z.object({ id: z.string().uuid(), on: z.boolean() });

export async function setStoreNotifyAction(id: string, on: boolean): Promise<NotifyResult> {
  await requireDropshipV2Merchant(PATH);
  const p = Input.safeParse({ id, on });
  if (!p.success) return { ok: false, message: 'Store not found.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_store_notify_set', { p_id: p.data.id, p_on: p.data.on });
  if (error) return { ok: false, message: rpcMessage(error) };
  revalidatePath(PATH);
  revalidatePath(`/ods${PATH}`);
  const now = Boolean((data as { notify_customer_on_fulfilment?: boolean } | null)?.notify_customer_on_fulfilment);
  return {
    ok: true,
    on: now,
    message: now ? 'Shopify will email your buyer when we send tracking.' : 'Shopify will not email your buyer when we send tracking.',
  };
}

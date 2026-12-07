'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { poolError } from '@/lib/core/private-pools';

/** 298 · the merchant accepts a private stock quote: pp_accept_quote issues the stock purchase invoice (paid from Invoices). */
export async function acceptPrivateQuoteAction(poolId: string): Promise<{ ok: boolean; invoiceNumber?: string | null; error?: string }> {
  const s = await getSession();
  if (!s || s.isStaff || !s.org) return { ok: false, error: 'Please sign in again.' };
  if (!/^[0-9a-f-]{36}$/i.test(poolId)) return { ok: false, error: 'This request was not found.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('pp_accept_quote', { p_pool: poolId });
  if (error) return { ok: false, error: poolError(error.message) };
  revalidatePath('/account/dropship/private-stock');
  revalidatePath('/account/invoices');
  return { ok: true, invoiceNumber: (data as { invoice_number?: string | null } | null)?.invoice_number ?? null };
}

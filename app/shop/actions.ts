'use server';
import { z } from 'zod';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth';
import { toCents } from '@/lib/format';
import { shopError, shopCan, type ShopRole } from '@/lib/shop/shared';
import { poolError } from '@/lib/core/private-pools';

/**
 * CH-1 + Product Page v2 Shop actions. Every rule is enforced again in Postgres (shop_guard: signed-in customer,
 * live company, owner/buyer; MOQ; ship-to; fee from settings) — these validate shape and translate errors into plain language.
 */
type Fail = { ok: false; error: string; field?: string };
const uuid = z.string().uuid();
const idem = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const country = z.string().trim().regex(/^[A-Z]{2}$/, 'Ship to: choose a country.');
const money = z.string().trim().regex(/^(\d+(\.\d{1,2})?)?$/, 'Target price: enter an amount like 1.85, or leave it empty.');
const incotermEnum = z.enum(['EXW', 'FOB', 'CIF', 'DDP']);

async function signedIn() {
  const s = await getSession();
  return !!s && !s.isStaff && !!s.org;
}

/** owner / buyer of the signed-in company (the same rule as shop_member_can() in the database) */
async function memberCanAct(): Promise<boolean> {
  const s = await getSession();
  if (!s?.org || s.isStaff) return false;
  const sb = await createClient();
  const { data } = await sb.from('org_members').select('member_role').eq('org_id', s.org.id).eq('user_id', s.userId).maybeSingle();
  return shopCan((data?.member_role as ShopRole | undefined) ?? null);
}

/** Primary sourcing account manager display name (server-side only; never leaks IDs/emails). */
async function resolveManagerName(orgId: string | null | undefined): Promise<string | null> {
  if (!orgId) return null;
  try {
    const admin = createAdminClient();
    const { data: am } = await admin
      .from('account_managers')
      .select('staff_user_id')
      .eq('org_id', orgId)
      .order('is_primary', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!am?.staff_user_id) return null;
    const { data: prof } = await admin.from('profiles').select('full_name').eq('id', am.staff_user_id as string).maybeSingle();
    const name = typeof prof?.full_name === 'string' ? prof.full_name.trim() : '';
    return name || null;
  } catch {
    return null;
  }
}

export async function addToQuoteList(productId: string, quantity?: number): Promise<{ ok: true; count: number } | Fail> {
  if (!uuid.safeParse(productId).success) return { ok: false, error: 'This product is no longer available.' };
  if (!(await signedIn())) return { ok: false, error: 'Please sign in again.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('quote_list_add', { p_product: productId, p_quantity: quantity ?? null, p_notes: null });
  if (error) return { ok: false, error: shopError(error) };
  return { ok: true, count: Number((data as { count: number }).count) };
}

export async function updateQuoteItem(id: string, quantity: number, notes: string): Promise<{ ok: true; count: number } | Fail> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Item not found.' };
  if (!Number.isInteger(quantity) || quantity <= 0) return { ok: false, error: 'Quantity: enter a whole number above 0.', field: 'quantity' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('quote_list_update', { p_item: id, p_quantity: quantity, p_notes: notes.slice(0, 1000) || null });
  if (error) return { ok: false, error: shopError(error) };
  return { ok: true, count: Number((data as { count: number }).count) };
}

export async function removeQuoteItem(id: string): Promise<{ ok: true; count: number } | Fail> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Item not found.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('quote_list_remove', { p_item: id });
  if (error) return { ok: false, error: shopError(error) };
  return { ok: true, count: Number((data as { count: number }).count) };
}

const ListSend = z.object({ country, city: z.string().trim().max(80), notes: z.string().trim().max(2000), idem });
export async function sendQuoteList(input: z.input<typeof ListSend>): Promise<{ ok: true; id: string; code: string; lines: number } | Fail> {
  const p = ListSend.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Please check the form.', field: String(p.error.issues[0]?.path[0] ?? '') };
  const sb = await createClient();
  const { data, error } = await sb.rpc('quote_list_submit', {
    p_destination_country: p.data.country, p_destination_city: p.data.city || null, p_notes: p.data.notes || null, p_idem: p.data.idem,
  });
  if (error) return { ok: false, error: shopError(error) };
  const d = data as { id: string; code: string; lines: number };
  return { ok: true, id: d.id, code: d.code, lines: d.lines };
}

const Rfq = z.object({
  productId: uuid,
  quantity: z.coerce.number().int('Quantity: enter a whole number.').positive('Quantity: enter a whole number above 0.'),
  targetPrice: money,
  incoterm: incotermEnum.optional(),
  country,
  city: z.string().trim().max(80),
  certifications: z.array(z.string().trim().max(40)).max(10).optional(),
  customisation: z.array(z.string().trim().max(60)).max(8),
  notes: z.string().trim().max(2000),
  idem,
});
export async function submitShopRfq(input: z.input<typeof Rfq>): Promise<{ ok: true; id: string; code: string; managerName: string | null } | Fail> {
  const p = Rfq.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Please check the form.', field: String(p.error.issues[0]?.path[0] ?? '') };
  const s = await getSession();
  const v = p.data;
  const sb = await createClient();
  const certLine = v.certifications?.length ? `Certifications required: ${v.certifications.join(', ')}` : '';
  const mergedNotes = [certLine, v.notes].filter(Boolean).join('\n\n').slice(0, 2000) || null;
  const baseArgs = {
    p_product: v.productId,
    p_quantity: v.quantity,
    p_destination_country: v.country,
    p_destination_city: v.city || null,
    p_target_price_cents: v.targetPrice ? toCents(v.targetPrice) : null,
    p_customisation: v.customisation,
    p_notes: mergedNotes,
    p_idem: v.idem,
  };
  let res = await sb.rpc('shop_submit_rfq', v.incoterm ? { ...baseArgs, p_incoterm: v.incoterm } : baseArgs);
  if (res.error && v.incoterm && /PGRST202|could not find the function/i.test(`${res.error.code ?? ''} ${res.error.message}`)) {
    const withTermNotes = [`Incoterm: ${v.incoterm}`, mergedNotes].filter(Boolean).join('\n\n').slice(0, 2000) || null;
    res = await sb.rpc('shop_submit_rfq', { ...baseArgs, p_notes: withTermNotes });
  }
  if (res.error) {
    const msg = shopError(res.error);
    return {
      ok: false,
      error: msg,
      field: /BELOW_MOQ|INVALID_QUANTITY/.test(res.error.message) ? 'quantity' : /SHIP_TO/.test(res.error.message) ? 'country' : undefined,
    };
  }
  const d = res.data as { id: string; code: string };
  const managerName = await resolveManagerName(s?.org?.id);
  return { ok: true, id: d.id, code: d.code, managerName };
}

const Sample = z.object({
  productId: uuid,
  productTitle: z.string().trim().min(1).max(300),
  quantity: z.coerce.number().int().min(1, 'Number of samples: 1 to 5.').max(5, 'Number of samples: 1 to 5.'),
  sampleType: z.enum(['standard', 'branded']).optional(),
  courier: z.string().trim().max(40).optional(),
  courierBilling: z.enum(['wallet', 'buyer_account']).optional(),
  courierAccount: z.string().trim().max(80).optional(),
  addressLine: z.string().trim().max(240).optional(),
  country,
  city: z.string().trim().max(80),
  notes: z.string().trim().max(2000),
  idem,
});
/** "Order a sample" → existing sample service request (code SRV-<n>, sample fee from settings, charged in RPC). */
export async function submitSample(input: z.input<typeof Sample>): Promise<{ ok: true; id: string; code: string | null; managerName: string | null } | Fail> {
  const p = Sample.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Please check the form.', field: String(p.error.issues[0]?.path[0] ?? '') };
  if (!(await signedIn())) return { ok: false, error: 'Please sign in again.' };
  if (!(await memberCanAct())) return { ok: false, error: shopError({ message: 'ROLE_NOT_ALLOWED' }) };
  const s = await getSession();
  const v = p.data;
  const sb = await createClient();
  const details = Object.fromEntries(
    Object.entries({
      product: v.productTitle,
      quantity: String(v.quantity),
      sample_type: v.sampleType ?? 'standard',
      courier: v.courier ?? '',
      courier_billing: v.courierBilling ?? 'wallet',
      courier_account: v.courierBilling === 'buyer_account' ? (v.courierAccount ?? '') : '',
      delivery_address: v.addressLine ?? '',
      destination_country: v.country,
      destination_city: v.city,
      notes: v.notes,
      source: 'shop',
    }).filter(([, x]) => x !== ''),
  );
  const { data: id, error } = await sb.rpc('request_service', {
    p_service: 'sample',
    p_details: details,
    p_product: v.productId,
    p_idem: `svc:${v.idem}`,
  });
  if (error) return { ok: false, error: shopError(error) };
  const [{ data: row }, managerName] = await Promise.all([
    sb.from('service_requests').select('code').eq('id', id as string).maybeSingle(),
    resolveManagerName(s?.org?.id),
  ]);
  return { ok: true, id: id as string, code: (row?.code as string | undefined) ?? null, managerName };
}

const DropshipReq = z.object({
  productId: uuid,
  productTitle: z.string().trim().min(1).max(300),
  salesChannel: z.enum(['shopify', 'woocommerce', 'wix', 'amazon', 'ebay', 'tiktok', 'other']),
  storeUrl: z
    .string()
    .trim()
    .min(3, 'Enter your store URL.')
    .max(300, 'Store URL is too long.')
    .refine((u) => /^(https?:\/\/)?[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(u), 'Enter a valid store URL (e.g. https://mystore.com).'),
  ordersPerMonth: z.string().trim().min(1, 'Choose or enter estimated monthly orders.').max(40),
  parcelBranding: z.enum(['neutral', 'brand_label_insert', 'make_my_brand']),
  retailPriceRule: z.string().trim().max(120).optional(),
  carrierPreference: z.enum(['cheapest', 'yunexpress', '4px', 'express']),
  notes: z.string().trim().max(1500).optional(),
  idem,
});
/**
 * "Request dropshipping" (Open Access 267 + service_requests): ensures self-serve Dropship activation
 * via activate_my_dropship() (never calls deprecated dropship access approval queues), and writes
 * a tracked dropship service request (SRV-xxxx) with channel/store/carrier preferences.
 */
export async function submitDropshipProductRequest(
  input: z.input<typeof DropshipReq>,
): Promise<{ ok: true; id: string; code: string | null; managerName: string | null } | Fail> {
  const p = DropshipReq.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Please check the form.', field: String(p.error.issues[0]?.path[0] ?? '') };
  if (!(await signedIn())) return { ok: false, error: 'Please sign in again.' };
  if (!(await memberCanAct())) return { ok: false, error: shopError({ message: 'ROLE_NOT_ALLOWED' }) };
  const s = await getSession();
  const sb = await createClient();
  const act = await sb.rpc('activate_my_dropship');
  if (act.error && !/PGRST202/i.test(`${act.error.code ?? ''} ${act.error.message}`)) {
    if (/DROPSHIP_PAUSED/i.test(act.error.message)) {
      return { ok: false, error: 'Dropshipping is currently paused or closed for your company. Contact support to reopen.' };
    }
    return { ok: false, error: shopError(act.error) };
  }
  const v = p.data;
  const details = Object.fromEntries(
    Object.entries({
      product: v.productTitle,
      sales_channel: v.salesChannel,
      store_url: /^https?:\/\//i.test(v.storeUrl) ? v.storeUrl : `https://${v.storeUrl}`,
      orders_per_month: v.ordersPerMonth,
      parcel_branding: v.parcelBranding,
      retail_price_rule: v.retailPriceRule ?? '',
      carrier_preference: v.carrierPreference,
      notes: v.notes ?? '',
      source: 'product_page',
    }).filter(([, x]) => x !== ''),
  );
  const { data: id, error } = await sb.rpc('request_service', {
    p_service: 'dropship',
    p_details: details,
    p_product: v.productId,
    p_idem: `svc:${v.idem}`,
  });
  if (error) return { ok: false, error: shopError(error) };
  const [{ data: row }, managerName] = await Promise.all([
    sb.from('service_requests').select('code').eq('id', id as string).maybeSingle(),
    resolveManagerName(s?.org?.id),
  ]);
  return { ok: true, id: id as string, code: (row?.code as string | undefined) ?? null, managerName };
}

const PrivatePoolReq = z.object({
  productId: uuid,
  quantity: z.number().int('Quantity: enter a whole number.').min(1, 'Quantity: enter 1 or more.').max(1_000_000, 'Quantity: enter at most 1,000,000.'),
  branding: z.boolean(),
  market: z.string().trim().regex(/^[A-Z]{2}$/, 'Target market: choose the country you will sell in.'),
  notes: z.string().trim().max(2000, 'Note: keep it under 2,000 characters.').optional(),
});
/**
 * 298 · "Request private dropshipping": a merchant approved for dropshipping asks for their own stock of this product
 * (pp_request, user's session: the database checks the company is approved and returns the PP- code).
 */
export async function submitPrivatePoolRequest(
  input: z.input<typeof PrivatePoolReq>,
): Promise<{ ok: true; id: string; code: string } | Fail> {
  const p = PrivatePoolReq.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Please check the form.', field: String(p.error.issues[0]?.path[0] ?? '') };
  if (!(await signedIn())) return { ok: false, error: 'Please sign in again.' };
  if (!(await memberCanAct())) return { ok: false, error: shopError({ message: 'ROLE_NOT_ALLOWED' }) };
  const v = p.data;
  const sb = await createClient();
  const { data, error } = await sb.rpc('pp_request', {
    p_sourcing_product: v.productId,
    p_qty: v.quantity,
    p_branding: v.branding,
    p_market: v.market,
    p_note: v.notes || null,
  });
  if (error) return { ok: false, error: poolError(error.message) };
  const d = data as { id: string; code: string };
  return { ok: true, id: d.id, code: d.code };
}

/** Recently viewed: called from the product page after it is shown (never during render or prefetch). */
export async function recordView(productId: string): Promise<void> {
  if (!uuid.safeParse(productId).success) return;
  const sb = await createClient();
  await sb.rpc('shop_record_view', { p_product: productId });
}

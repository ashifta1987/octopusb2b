'use server';
import crypto from 'node:crypto';
import { revalidatePath, revalidateTag } from 'next/cache';
import { z } from 'zod';
import { can } from '@/lib/auth';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getCarrier, type RateQuote } from '@/lib/adapters';
import { toCents, money, mapDbError } from '@/lib/format';
import { ddpShipmentGateError, isOrderBlIncoterm, validateOrderBl } from '@/lib/orders/gates';
import { actionSession, fail, ok, type Result } from '@/components/backoffice/server-utils';
import { markStaffApprovalExecuted, requestStaffApproval, staffApprovalReady } from '@/lib/office/approvals';
import { runTwoPersonPayment } from '@/app/ods/office/accounts/invoices/_lib/invoice-core';
import { kycMessageRequired, kycMessageRequiredText } from '@/lib/kyc-message';
import { B2B_SHIPMENTS_PATH } from '@/lib/warehouse-retire';

/* ───────── KYC ───────── */
/** customerMessage is shown to the customer (required when rejecting or asking for more information, migration 196);
 *  internalNote is staff only (migration 195). */
export async function reviewKyc(
  submissionId: string, to: 'in_review' | 'verified' | 'rejected' | 'more_info',
  input: { customerMessage?: string; internalNote?: string } = {},
): Promise<Result> {
  const g = await actionSession('customers', 'approve');
  if ('error' in g) return fail(g.error);
  const customerMessage = (input.customerMessage ?? '').trim();
  const internalNote = (input.internalNote ?? '').trim();
  if (kycMessageRequired(to) && !customerMessage) return fail(kycMessageRequiredText(to));
  const sb = await createClient();
  const { error } = await sb.rpc('review_kyc', {
    p_submission: submissionId, p_to: to, p_note: internalNote || null, p_customer_message: customerMessage || null,
  });
  if (error) {
    if (/KYC_MESSAGE_REQUIRED/.test(error.message)) return fail(kycMessageRequiredText(to));
    if (/FORBIDDEN/.test(error.message)) return fail('You do not have permission to approve KYC submissions.');
    return fail(error);
  }
  revalidatePath('/office/kyc'); revalidatePath(`/office/kyc/${submissionId}`); revalidatePath('/office');
  return ok(undefined, 'KYC updated');
}

/* ───────── Supplier applications (ADDON-36 C5) ───────── */
export async function reviewSupplierApplication(id: string, to: 'in_review' | 'approved' | 'rejected', note: string): Promise<Result> {
  const g = await actionSession('suppliers', 'approve');
  if ('error' in g) return fail(g.error);
  if (to === 'rejected' && !note.trim()) return fail('Add a reason for the rejection.');
  const sb = await createClient();
  const { error } = await sb.rpc('review_supplier_application', { p_id: id, p_status: to, p_note: note.trim() || null });
  if (error) {
    if (/FORBIDDEN/.test(error.message)) return fail('You do not have permission to review supplier applications.');
    // DS16: two different people approve a new supplier (enforced in the database)
    if (/SECOND_PERSON_REQUIRED/.test(error.message)) return fail('You gave the first approval. A different colleague must give the second approval.');
    return fail(error);
  }
  revalidatePath('/office/kyc'); revalidatePath(`/office/kyc/supplier/${id}`);
  if (to === 'approved') {
    const { data: a } = await sb.from('supplier_applications').select('status').eq('id', id).maybeSingle();
    if (a?.status !== 'approved') return ok(undefined, 'First approval recorded. A second colleague must approve it before the supplier is approved.');
  }
  return ok(undefined, to === 'approved' ? 'Application approved by two people. Create the supplier in Admin → Suppliers.' : to === 'rejected' ? 'Application rejected' : 'Review started');
}

/* ───────── Products ───────── */
export async function moderateProduct(productId: string, to: 'in_review' | 'live' | 'rejected', reason: string): Promise<Result> {
  const g = await actionSession('products', 'approve');
  if ('error' in g) return fail(g.error);
  if (to === 'rejected' && !reason.trim()) return fail('A rejection reason is required.');
  const sb = await createClient();
  const { error } = await sb.rpc('transition_product', { p_product: productId, p_to: to, p_reason: reason.trim() || null });
  if (error) {
    const m = /^(SUBMIT_BLOCKED|IMPORT_PUBLISH_BLOCKED|MODERATION_HOLD): (.*)$/.exec(error.message);
    return fail(m ? m[2].charAt(0).toUpperCase() + m[2].slice(1) + '.' : error);
  }
  revalidatePath('/office/products'); revalidatePath('/office');
  revalidateTag('products', 'max');
  return ok(undefined, to === 'live' ? 'Published' : to === 'rejected' ? 'Rejected' : 'In review');
}

/* ───────── Service requests ───────── */
export async function transitionService(id: string, to: string, reason: string): Promise<Result> {
  const g = await actionSession();
  if ('error' in g) return fail(g.error);
  if (to === 'rejected' && !reason.trim()) return fail('A reason is required to reject.');
  const sb = await createClient();
  const { error } = await sb.rpc('transition_service_request', { p_id: id, p_to: to, p_reason: reason.trim() || null });
  if (error) return fail(error);
  revalidatePath('/office/services'); revalidatePath('/office');
  return ok();
}

/* ───────── Orders ───────── */
export async function transitionOrder(orderId: string, to: string, reason: string): Promise<Result> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  if ((to === 'cancelled' || to === 'disputed') && !reason.trim()) return fail('A reason is required.');
  const sb = await createClient();
  const { error } = await sb.rpc('transition_order', { p_order: orderId, p_to: to, p_reason: reason.trim() || null });
  if (error) return fail(mapDbError(error));
  revalidatePath('/office/orders'); revalidatePath(`/office/orders/${orderId}`); revalidatePath(B2B_SHIPMENTS_PATH);
  return ok(undefined, 'Order updated');
}

/* ───────── Order QC / Inspection & Defects (migration 271) ───────── */
const ALLOWED_QC_MIME = new Map<string, string>([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

export async function saveOrderQcReport(orderId: string, fd: FormData): Promise<Result<{ documentId: string; number: string }>> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  const summary = String(fd.get('summary') ?? '').trim();
  const result = String(fd.get('result') ?? 'pass').trim();
  const issueNow = String(fd.get('issue_now') ?? 'true') !== 'false';
  const fileEntry = fd.get('file');
  const file = fileEntry instanceof File && fileEntry.size > 0 ? fileEntry : null;

  if (!['pass', 'pass_with_remarks', 'fail'].includes(result)) return fail('Choose a QC outcome.');
  if (summary.length < 3 && !file) return fail('Enter a QC summary or attach a QC report file.');
  if (summary.length > 4000) return fail('Summary must be 4,000 characters or fewer.');

  const sb = await createClient();
  let filePath: string | null = null;
  let fileName: string | null = null;
  let mimeType: string | null = null;
  let sizeBytes: number | null = null;

  if (file) {
    const ext = ALLOWED_QC_MIME.get(file.type);
    if (!ext) return fail('QC report files must be PDF, JPG, PNG, or WEBP.');
    if (file.size > 20 * 1024 * 1024) return fail('QC report file must be 20 MB or smaller.');
    // Verify the staff caller can read/edit this order under RLS/division before touching Storage
    const { data: ord } = await sb.from('orders').select('id').eq('id', orderId).maybeSingle();
    if (!ord) return fail('Order not found or outside your division.');
    const path = `orders/${orderId}/qc/${crypto.randomUUID()}.${ext}`;
    const admin = createAdminClient();
    const { error: upErr } = await admin.storage.from('documents').upload(path, file, { contentType: file.type, upsert: false });
    if (upErr) return fail(`Could not upload QC report file: ${upErr.message}`);
    filePath = path;
    fileName = file.name.slice(0, 200);
    mimeType = file.type;
    sizeBytes = file.size;
  }

  const { data, error } = await sb.rpc('save_order_qc_report', {
    p_order: orderId,
    p_summary: summary,
    p_result: result,
    p_file_path: filePath,
    p_file_name: fileName,
    p_mime_type: mimeType,
    p_size_bytes: sizeBytes,
    p_issue_now: issueNow,
  });
  if (error) {
    if (filePath) await createAdminClient().storage.from('documents').remove([filePath]);
    return fail(mapDbError(error));
  }
  const out = data as { document_id: string; number: string };
  revalidatePath(`/office/orders/${orderId}`);
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath('/account/orders');
  return ok(
    { documentId: out.document_id, number: out.number },
    issueNow ? `QC report ${out.number} issued to buyer` : `QC report ${out.number} saved as draft`,
  );
}

export async function issueOrderQcReport(orderId: string, documentId?: string | null): Promise<Result> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  const sb = await createClient();
  const { error } = await sb.rpc('issue_order_qc_report', {
    p_order: orderId,
    p_document_id: documentId ?? null,
  });
  if (error) return fail(mapDbError(error));
  revalidatePath(`/office/orders/${orderId}`);
  revalidatePath(`/account/orders/${orderId}`);
  return ok(undefined, 'QC report issued to buyer — inspection window started');
}

export async function resolveOrderDefect(
  orderId: string,
  resolution: string,
  action: 'resume_window' | 'reset_window' | 'due_now' = 'resume_window',
): Promise<Result> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  const clean = (resolution ?? '').trim();
  if (clean.length < 3) return fail('Explain how the defect was resolved.');
  const sb = await createClient();
  const { error } = await sb.rpc('resolve_order_inspection_defect', {
    p_order: orderId,
    p_resolution: clean.slice(0, 2000),
    p_action: action,
  });
  if (error) return fail(mapDbError(error));
  revalidatePath(`/office/orders/${orderId}`);
  revalidatePath(`/account/orders/${orderId}`);
  return ok(undefined, action === 'due_now' ? 'Defect resolved — balance is now due' : 'Defect resolved — inspection window resumed');
}

export async function updateShipmentBl(
  shipmentId: string,
  input: { blType?: string; blNumber?: string; blConsignee?: string; orderId?: string },
): Promise<Result> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  const sb = await createClient();
  const { error } = await sb.rpc('update_shipment_bl', {
    p_shipment: shipmentId,
    p_bl_type: input.blType?.trim() || null,
    p_bl_number: input.blNumber?.trim() || null,
    p_bl_consignee: input.blConsignee?.trim() || null,
  });
  if (error) return fail(mapDbError(error));
  if (input.orderId) revalidatePath(`/office/orders/${input.orderId}`);
  revalidatePath(B2B_SHIPMENTS_PATH);
  return ok(undefined, 'Bill of Lading updated');
}

export async function releaseShipmentBl(
  shipmentId: string,
  input: { releaseState: 'released' | 'telex_released' | 'surrendered'; blNumber?: string; reason?: string; orderId?: string },
): Promise<Result> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) {
    const fin = await actionSession('finance', 'approve');
    if ('error' in fin) return fail(g.error);
  }
  const sb = await createClient();
  const { error } = await sb.rpc('release_shipment_bl', {
    p_shipment: shipmentId,
    p_release_state: input.releaseState,
    p_bl_number: input.blNumber?.trim() || null,
    p_reason: input.reason?.trim() || null,
  });
  if (error) return fail(mapDbError(error));
  if (input.orderId) {
    revalidatePath(`/office/orders/${input.orderId}`);
    revalidatePath(`/account/orders/${input.orderId}`);
  }
  revalidatePath(B2B_SHIPMENTS_PATH);
  return ok(undefined, input.releaseState === 'telex_released' ? 'Telex release issued' : input.releaseState === 'surrendered' ? 'Bill of Lading surrendered' : 'Bill of Lading released');
}

const Payment = z.object({ amount: z.string().min(1), method: z.enum(['bank_transfer', 'card', 'other']), reference: z.string().trim().min(3, 'Bank reference required').max(120) });
export async function recordPayment(orderId: string, fd: FormData): Promise<Result> {
  const g = await actionSession('finance', 'approve');
  if ('error' in g) return fail(g.error);
  const p = Payment.safeParse(Object.fromEntries(fd));
  if (!p.success) return fail(p.error.issues[0]?.message ?? 'Check the form');
  const cents = toCents(p.data.amount);
  if (!Number.isFinite(cents) || cents <= 0) return fail('Amount must be greater than 0.');
  const sb = await createClient();
  const { data: o } = await sb.from('orders').select('id, code, org_id, currency').eq('id', orderId).maybeSingle();
  if (!o) return fail('Order not found.');
  const currency = String(o.currency ?? 'USD').trim() || 'USD';
  const outcome = await runTwoPersonPayment({
    ready: () => staffApprovalReady({ kind: 'payment', refType: 'order', refId: orderId, amountMinor: cents }),
    request: () => requestStaffApproval({
      kind: 'payment', amountMinor: cents, currency, refType: 'order', refId: orderId, orgId: o.org_id as string | null,
      reason: `Record payment on order ${o.code ?? orderId} · bank reference ${p.data.reference}`,
      details: { order_id: orderId, order_code: o.code ?? null, method: p.data.method, reference: p.data.reference, amount_minor: cents },
    }),
    execute: async () => {
      const { error } = await sb.rpc('record_payment', { p_order: orderId, p_amount: cents, p_method: p.data.method, p_reference: p.data.reference, p_provider_event: null });
      return error ? { ok: false, error: error.message } : { ok: true, message: 'Payment recorded' };
    },
    markExecuted: (a) => markStaffApprovalExecuted(a),
  });
  revalidatePath(`/office/orders/${orderId}`); revalidatePath('/office/orders'); revalidatePath(B2B_SHIPMENTS_PATH);
  if (outcome.kind === 'saved') return ok(undefined, outcome.message);
  if (outcome.kind === 'step-up') return fail('STEP_UP_REQUIRED');
  return fail(outcome.message);
}

/* ───────── B2B shipping (YunExpress via CarrierAdapter) — Warehouse OS › B2B shipments (W7) ─────────
 * W7 (owner, 26 Nov 2026): the staging-only simulated-tracking action is deleted with the legacy Shipping screen;
 * tracking comes from the YunExpress webhook / hourly cron (Warehouse OS parcels have their own sandbox events, W4). */
/** CarrierAdapter rates (RateQuote.priceCents) are quoted in USD; shipments.currency records it (SPEC §15.1). */
const CARRIER_RATE_CURRENCY = 'USD';
export async function priceTrial(input: { toCountry: string; fromCountry: string; weightKg: number; parcels: number }): Promise<Result<RateQuote[]>> {
  const g = await actionSession('orders', 'view');
  if ('error' in g) return fail(g.error);
  if (!(g.s.isAdmin || can(g.s, 'orders', 'edit') || can(g.s, 'finance', 'view'))) {
    return fail('Forbidden');
  }
  if (!(input.weightKg > 0) || !(input.parcels > 0)) return fail('Enter the weight and number of pieces.');
  try {
    const rates = await getCarrier().priceTrial({ fromCountry: input.fromCountry || 'CN', toCountry: input.toCountry || 'US', weightKg: input.weightKg, parcels: Math.round(input.parcels) });
    return ok(rates);
  } catch (e) {
    const msg = (e as Error).message;
    return fail(msg === 'Carrier not connected' ? 'Carrier not connected' : msg);
  }
}

export async function createShipment(
  orderId: string,
  input: { service: string; rateCents: number; weightKg: number; parcels: number; days?: string; blType?: string; blNumber?: string; blConsignee?: string },
): Promise<Result<{ trackingNo: string; labelUrl: string }>> {
  const g = await actionSession('orders', 'edit');
  if ('error' in g) return fail(g.error);
  const sb = await createClient();
  const { data: o } = await sb
    .from('orders')
    .select('id, code, org_id, status, incoterm, total_cents, paid_cents, balance_cleared_at, inspection_status, organizations(name, city, country)')
    .eq('id', orderId)
    .maybeSingle();
  if (!o) return fail('Order not found');
  const org = (Array.isArray(o.organizations) ? o.organizations[0] : o.organizations) as { name?: string | null; city: string | null; country: string | null } | null;

  // Enforce DDP pre-shipment payment gate and FOB/CIF Order BL validation BEFORE committing freight with the carrier
  const gateErr = ddpShipmentGateError({
    incoterm: (o.incoterm as string | null) ?? null,
    totalCents: Number(o.total_cents ?? 0),
    paidCents: Number(o.paid_cents ?? 0),
    balanceClearedAt: (o.balance_cleared_at as string | null) ?? null,
    inspectionStatus: (o.inspection_status as string | null) ?? null,
  });
  if (gateErr) return fail(gateErr);

  const isOrderBl = isOrderBlIncoterm((o.incoterm as string | null) ?? null);
  const blType = input.blType ?? (isOrderBl ? 'order' : undefined);
  const blConsignee = input.blConsignee ?? (isOrderBl ? 'To order' : undefined);
  const blErr = validateOrderBl({
    incoterm: (o.incoterm as string | null) ?? null,
    blType,
    blConsignee,
    buyerName: org?.name ?? null,
  });
  if (blErr) return fail(blErr);

  const allowedStatus = o.status === 'ready_to_ship' || o.status === 'balance_paid' || (isOrderBl && o.status === 'balance_pending');
  if (!allowedStatus) return fail('Only orders in “ready to ship” can be shipped.');

  const carrier = getCarrier();
  let res;
  try {
    res = await carrier.createShipment({ orderCode: o.code, toCountry: org?.country ?? 'US', toCity: org?.city ?? undefined, weightKg: input.weightKg, parcels: input.parcels, service: input.service });
  } catch (e) {
    const msg = (e as Error).message;
    return fail(msg === 'Carrier not connected' ? 'Carrier not connected' : `YunExpress: ${msg}`);
  }

  const { error } = await sb.rpc('create_b2b_shipment', {
    p_order: o.id,
    p_carrier_code: carrier.code,
    p_service_code: input.service,
    p_tracking_no: res.trackingNo,
    p_label_url: res.labelUrl,
    p_weight_kg: input.weightKg,
    p_parcels: input.parcels,
    p_rate_cents: Math.round(input.rateCents),
    p_currency: CARRIER_RATE_CURRENCY,
    p_bl_type: blType ?? null,
    p_bl_number: input.blNumber?.trim() || null,
    p_bl_consignee: blConsignee ?? null,
  });
  if (error) return fail(mapDbError(error));
  try { await carrier.subscribeTracking(res.trackingNo); } catch { /* cron fallback picks it up */ }
  revalidatePath(B2B_SHIPMENTS_PATH); revalidatePath(`/office/orders/${o.id}`);
  return ok({ trackingNo: res.trackingNo, labelUrl: res.labelUrl }, 'Shipment created');
}

/* ───────── Support desk ───────── */
const TICKET_STATUSES = ['new', 'open', 'waiting_customer', 'waiting_internal', 'resolved', 'closed', 'reopened'];
export async function replyTicket(ticketId: string, fd: FormData): Promise<Result> {
  const g = await actionSession('support', 'edit');
  if ('error' in g) return fail(g.error);
  const body = String(fd.get('body') ?? '').trim();
  const internal = fd.get('internal') === 'on';
  const status = String(fd.get('status') ?? '');
  if (!body) return fail('Write a reply or note first.');
  const sb = await createClient();
  const { error } = await sb.rpc('reply_ticket', { p_ticket: ticketId, p_body: body, p_internal: internal, p_status: TICKET_STATUSES.includes(status) ? status : null });
  if (error) return fail(error);
  revalidatePath('/office/support');
  return ok(undefined, internal ? 'Internal note added' : 'Reply sent');
}

export async function setTicketStatus(ticketId: string, status: string): Promise<Result> {
  const g = await actionSession('support', 'edit');
  if ('error' in g) return fail(g.error);
  if (!TICKET_STATUSES.includes(status)) return fail('Unknown status');
  const sb = await createClient();
  const { error } = await sb.rpc('reply_ticket', { p_ticket: ticketId, p_body: `Status changed to ${status.replace(/_/g, ' ')}.`, p_internal: true, p_status: status });
  if (error) return fail(error);
  revalidatePath('/office/support');
  return ok(undefined, 'Status updated');
}

export async function updateTicket(ticketId: string, fields: { assign_to_me?: boolean; priority?: string }): Promise<Result> {
  const g = await actionSession('support', 'edit');
  if ('error' in g) return fail(g.error);
  const patch: Record<string, unknown> = {};
  if (fields.assign_to_me) patch.assigned_to = g.s.userId;
  if (fields.priority) {
    if (!['low', 'normal', 'high', 'urgent'].includes(fields.priority)) return fail('Unknown priority');
    patch.priority = fields.priority;
  }
  const sb = await createClient();
  const { error, data } = await sb.from('tickets').update(patch).eq('id', ticketId).select('id');
  if (error) return fail(error);
  if (!data?.length) return fail('Ticket not found');
  revalidatePath('/office/support');
  return ok(undefined, 'Ticket updated');
}

export async function saveMacro(fd: FormData): Promise<Result> {
  const g = await actionSession('support', 'edit');
  if ('error' in g) return fail(g.error);
  const title = String(fd.get('title') ?? '').trim();
  const body = String(fd.get('body') ?? '').trim();
  if (title.length < 2 || body.length < 5) return fail('Give the macro a title and some text.');
  const sb = await createClient();
  const { error } = await sb.from('support_macros').insert({ title, body });
  if (error) return fail(error);
  revalidatePath('/office/support');
  return ok(undefined, 'Macro saved');
}

const Escalation = z.object({ kind: z.enum(['refund', 'credit_note']), amount: z.string().min(1), reason: z.string().trim().min(5, 'Explain the reason (5+ characters)') });
export async function escalateToFinance(ticketId: string, orgId: string, orderId: string | null, fd: FormData): Promise<Result> {
  const g = await actionSession();
  if ('error' in g) return fail(g.error);
  const p = Escalation.safeParse(Object.fromEntries(fd));
  if (!p.success) return fail(p.error.issues[0]?.message ?? 'Check the form');
  const cents = toCents(p.data.amount);
  if (!Number.isFinite(cents) || cents <= 0) return fail('Amount must be greater than 0.');
  const sb = await createClient();
  const { data: tk } = await sb.from('tickets').select('code').eq('id', ticketId).maybeSingle();
  // request_finance_approval uses the order currency, else the platform currency (SPEC §15.1)
  const [{ data: ord }, { data: plat }] = await Promise.all([
    orderId ? sb.from('orders').select('currency').eq('id', orderId).maybeSingle() : Promise.resolve({ data: null }),
    sb.rpc('current_platform_currency'),
  ]);
  const cur = (ord?.currency as string | undefined) ?? (plat as string | null) ?? 'USD';
  const { error } = await sb.rpc('request_finance_approval', {
    p_kind: p.data.kind, p_amount: cents, p_reason: `${tk?.code ?? 'Ticket'}: ${p.data.reason}`, p_org: orgId, p_order: orderId, p_supplier: null,
  });
  if (error) return fail(error);
  await sb.rpc('reply_ticket', { p_ticket: ticketId, p_body: `Escalated to finance: ${p.data.kind.replace('_', ' ')} of ${money(cents, cur)} — ${p.data.reason}`, p_internal: true, p_status: 'waiting_internal' });
  revalidatePath('/office/support');
  return ok(undefined, 'Sent to Finance for approval (maker–checker)');
}

export async function ticketStatusForm(ticketId: string, fd: FormData): Promise<Result> {
  return setTicketStatus(ticketId, String(fd.get('status') ?? ''));
}
export async function ticketPriorityForm(ticketId: string, fd: FormData): Promise<Result> {
  return updateTicket(ticketId, { priority: String(fd.get('priority') ?? '') });
}

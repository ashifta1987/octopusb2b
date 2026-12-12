'use server';
import { revalidatePath } from 'next/cache';
import { getSession, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { MAX_LINES, invoiceRef, linesPayload, validateInvoice, type NewInvoiceInput, type NewInvoiceOutcome } from './_lib/new-invoice-core';

const PAGE = '/office/accounts/invoices';

/**
 * "New invoice" drawer → Issue invoice. Manual service proforma, no order needed: the RPC issue_service_proforma
 * (migration 272) does the whole job in one transaction — document number, invoice_lines, UAE VAT for the current
 * legal entity, the receivable journal (post_document_receivable) and the audit row. It allows only Finance
 * (can('finance','create')) and only the four services in new-invoice-core.
 */
export async function createInvoiceAction(input: NewInvoiceInput): Promise<NewInvoiceOutcome> {
  const s = await getSession();
  if (!s) return { kind: 'error', message: 'Please sign in again.' };
  if (!s.isStaff || s.aal !== 'aal2') return { kind: 'error', message: 'Only Octopus staff signed in with their 2-step code can do this.' };
  if (!can(s, 'finance', 'create')) return { kind: 'error', message: 'Only Finance can issue an invoice.' };

  const clean: NewInvoiceInput = {
    orgId: String(input?.orgId ?? '').trim(),
    service: String(input?.service ?? '').trim(),
    title: String(input?.title ?? '').trim(),
    reference: String(input?.reference ?? '').trim(),
    currency: String(input?.currency ?? 'USD').trim(),
    lines: Array.isArray(input?.lines) ? input.lines.slice(0, MAX_LINES).map((l) => ({ description: String(l?.description ?? ''), qty: String(l?.qty ?? ''), unitPrice: String(l?.unitPrice ?? '') })) : [],
  };
  const errs = validateInvoice(clean);
  const first = errs.orgId ?? errs.service ?? errs.title ?? errs.currency ?? errs.form ?? Object.values(errs.lines)[0];
  if (first) return { kind: 'error', message: first };

  const sb = await createClient();
  const { data: docId, error } = await sb.rpc('issue_service_proforma', {
    p_org: clean.orgId,
    p_service: clean.service,
    p_ref_type: 'manual',
    p_ref: invoiceRef(clean),
    p_title: clean.title,
    p_lines: linesPayload(clean.lines),
    p_currency: clean.currency,
  });
  if (error || !docId) {
    const code = String(error?.message ?? '');
    if (code.includes('FORBIDDEN')) return { kind: 'error', message: 'Only Finance can issue an invoice for this customer.' };
    if (code.includes('BAD_SERVICE')) return { kind: 'error', message: 'That service cannot be invoiced from here.' };
    if (code.includes('INVALID_AMOUNT')) return { kind: 'error', message: 'The invoice must come to more than zero.' };
    return { kind: 'error', message: 'We couldn’t issue the invoice. Nothing was saved — please try again.' };
  }

  const { data: doc } = await sb.from('documents').select('number').eq('id', docId as string).maybeSingle();
  revalidatePath(PAGE);
  revalidatePath('/admin/finance');
  return { kind: 'saved', id: docId as string, number: (doc?.number as string | null) ?? null, message: doc?.number ? `Invoice ${doc.number} issued` : 'Invoice issued' };
}

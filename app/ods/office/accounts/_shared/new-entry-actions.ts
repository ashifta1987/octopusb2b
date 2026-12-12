'use server';
import { recordPayment, requestApproval } from '@/app/admin/finance/actions';
import type { EntryResult, EntryValues } from './new-entry-drawer';

const PAYMENTS_PAGE = '/office/accounts/payments';
const CREDIT_NOTES_PAGE = '/office/accounts/credit-notes';

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v ?? '');
  return fd;
};

/**
 * Accounts › Payments → "Record payment". NO new money code: this calls TODAY's Admin › Finance action unchanged
 * (guard finance:approve, its own validation, RPC record_payment(p_order, p_amount, p_method, p_reference), which
 * posts the ledger entries). Only the page it sends the user back to after a 2-step code differs.
 */
export async function recordOrderPaymentEntry(values: EntryValues): Promise<EntryResult> {
  const r = await recordPayment(null, form({ order_id: values.order_id, amount: values.amount, method: values.method, reference: values.reference }));
  if (r.ok) return r;
  return r.error === 'STEP_UP_REQUIRED' ? { ...r, redirect: `/staff/verify?next=${encodeURIComponent(PAYMENTS_PAGE)}` } : r;
}

/**
 * Accounts › Credit notes → "New credit note". Calls TODAY's Admin › Finance action unchanged (guard finance:create,
 * RPC request_finance_approval), so the maker–checker rule still holds: the request waits for a different person to
 * approve it, and anything over the limit needs an Admin. Nothing is credited here.
 */
export async function requestCreditNoteEntry(values: EntryValues): Promise<EntryResult> {
  const r = await requestApproval(null, form({ kind: 'credit_note', amount: values.amount, reason: values.reason, org_id: values.org_id, order_id: values.order_id ?? '' }));
  if (r.ok) return r;
  return r.error === 'STEP_UP_REQUIRED' ? { ...r, redirect: `/staff/verify?next=${encodeURIComponent(CREDIT_NOTES_PAGE)}` } : r;
}

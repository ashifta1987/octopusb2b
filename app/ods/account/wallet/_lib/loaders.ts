import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { requireAccount } from '../../_lib/loaders';
import { createClient } from '@/lib/supabase/server';
import { bankLines } from '@/lib/bank-accounts';
import { getAmountsDue } from '@/lib/core/amounts-due';
import { transferReasonLabel } from '@/lib/core/transfer-reason';
import { nowMs } from '@/components/account/order-utils';
import { loadCustomerWalletData, type CustomerWalletData } from '@/lib/core/wallet-customer';
import { periodRange, transferStatusName, walletHoldStatusName, type WalletPeriod } from './wallet-logic';

export type WalletTxVM = { id: string; at: string; memo: string; journal: string; creditCents: number; debitCents: number; balanceCents: number; currency: string };
export type WalletHoldVM = { id: string; at: string; service: string; ref: string; amountCents: number; statusName: 'Held' | 'Paid' | 'Released'; capturedCents: number; currency?: string };
export type WalletTransferVM = { id: string; at: string; claimedCents: number; receivedCents: number | null; note: string | null; bankRef: string | null; statusName: 'Pending' | 'Paid' | 'Failed'; rejectReason: string | null; currency?: string };
export type WalletDueVM = { totalUsdCents: number; primaryCurrency?: string; primaryTotalCents?: number; otherCurrencies: [string, number][]; items: { id: string; kind: 'order' | 'proforma'; ref: string; cents: number; currency: string; href: string }[] };

export type WalletVM = {
  orgId: string;
  walletEnabled: boolean;
  newDebitsEnabled?: boolean;
  activeCurrency?: string;
  summary: {
    reference: string;
    availableCents: number;
    onHoldCents: number;
    walletHoldsCents?: number;
    escrowHoldsCents?: number;
    totalCents?: number;
    pendingCents: number;
    currency?: string;
  } | null;
  bank: { lines: [string, string][]; notes: string | null } | null;
  bankFailed: boolean;
  transactions: WalletTxVM[] | null;
  holds: WalletHoldVM[] | null;
  transfers: WalletTransferVM[] | null;
  due: WalletDueVM | null;
  range: { from: string; to: string };
  pv2?: CustomerWalletData | null;
};

async function part<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    unstable_rethrow(e);
    return null;
  }
}

export async function loadWallet(
  period: WalletPeriod,
  filters: { currency?: string; from?: string; to?: string; type?: string } = {},
): Promise<WalletVM> {
  const s = await requireAccount('/account/wallet');
  const org = s.org!;
  const sb = await createClient();
  const range = periodRange(period, nowMs());
  const effectiveFrom = filters.from ?? range.from;
  const effectiveTo = filters.to ?? range.to;

  const [pv2, due] = await Promise.all([
    loadCustomerWalletData({
      orgId: org.id,
      userId: s.userId,
      currency: filters.currency,
      from: effectiveFrom,
      to: effectiveTo,
      type: filters.type,
    }),
    part(async () => {
      const d = await getAmountsDue(org.id);
      const orderIds = [...d.orderDue].filter(([, v]) => v > 0).map(([k]) => k);
      const docIds = [...d.docDue].filter(([, v]) => v > 0).map(([k]) => k);
      const [{ data: os }, { data: ds }] = await Promise.all([
        orderIds.length ? sb.from('orders').select('id, code, currency').in('id', orderIds) : Promise.resolve({ data: [] as { id: string; code: string; currency: string }[] }),
        docIds.length ? sb.from('documents').select('id, number, currency').in('id', docIds) : Promise.resolve({ data: [] as { id: string; number: string; currency: string }[] }),
      ]);
      const items: WalletDueVM['items'] = [
        ...(os ?? []).map((o) => ({ id: o.id as string, kind: 'order' as const, ref: o.code as string, cents: d.orderDue.get(o.id as string) ?? 0, currency: (o.currency as string) ?? 'USD', href: `/account/orders/${encodeURIComponent(o.code as string)}#payment` })),
        ...(ds ?? []).map((x) => ({ id: x.id as string, kind: 'proforma' as const, ref: x.number as string, cents: d.docDue.get(x.id as string) ?? 0, currency: (x.currency as string) ?? 'USD', href: '/account/invoices?filter=due' })),
      ];
      return {
        totalUsdCents: Number(d.byCurrency.USD ?? 0),
        otherCurrencies: Object.entries(d.byCurrency).filter(([c, v]) => c !== 'USD' && Number(v) > 0) as [string, number][],
        items,
      };
    }),
  ]);

  const cur = pv2.activeCurrency;
  const activeBal = pv2.balances.find((b) => b.currency === cur) ?? pv2.balances[0];
  const dueForActive = due
    ? (() => {
        const map = new Map<string, number>();
        for (const it of due.items) {
          const c = (it.currency || cur).trim().toUpperCase();
          map.set(c, (map.get(c) ?? 0) + it.cents);
        }
        const primaryTotalCents = map.get(cur) ?? 0;
        const otherCurrencies = [...map.entries()].filter(([c, v]) => c !== cur && v > 0) as [string, number][];
        return {
          ...due,
          primaryCurrency: cur,
          primaryTotalCents,
          otherCurrencies,
        };
      })()
    : null;

  return {
    orgId: org.id,
    walletEnabled: pv2.walletEnabled,
    newDebitsEnabled: pv2.newDebitsEnabled,
    activeCurrency: cur,
    summary: {
      reference: pv2.walletReference,
      availableCents: activeBal.available_minor,
      onHoldCents: activeBal.reserved_minor,
      walletHoldsCents: activeBal.wallet_holds_minor,
      escrowHoldsCents: activeBal.escrow_holds_minor,
      totalCents: activeBal.total_minor,
      pendingCents: activeBal.pending_transfers_minor,
      currency: cur,
    },
    bank: pv2.bank ? { lines: bankLines(pv2.bank), notes: pv2.bank.notes ?? null } : null,
    bankFailed: pv2.bankFailed,
    transactions: pv2.statement.map((r) => ({
      id: String(r.entry_id),
      at: r.occurred_at,
      memo: r.reason ?? r.journal_number,
      journal: r.journal_number,
      creditCents: r.credit_minor,
      debitCents: r.debit_minor,
      balanceCents: r.running_balance_minor,
      currency: r.currency,
    })),
    holds: pv2.walletHolds.map((h) => ({
      id: h.id,
      at: h.created_at,
      service: h.service,
      ref: h.ref_id,
      amountCents: h.amount_minor,
      statusName: walletHoldStatusName(h.status),
      capturedCents: h.captured_minor,
      currency: h.currency,
    })),
    transfers: pv2.transfers.map((t) => ({
      id: t.id,
      at: t.created_at,
      claimedCents: t.amount_cents,
      receivedCents: t.amount_received_cents,
      note: transferReasonLabel(t.received_reason, t.received_reason_text) || null,
      bankRef: t.bank_ref,
      statusName: transferStatusName(t.status),
      rejectReason: t.reject_reason,
      currency: t.currency,
    })),
    due: dueForActive,
    range: { from: effectiveFrom, to: effectiveTo },
    pv2,
  };
}

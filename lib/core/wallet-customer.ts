import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getSettings } from '@/components/account/data';
import { getCompanyBankAccount } from '@/components/account/bank-data';
import type { BankAccount } from '@/lib/bank-accounts';
import {
  AUTO_DEBIT_SERVICES,
  STATEMENT_ENTRY_TYPES,
  needsLegacyDropshipMandateConversion,
  type AutoDebitServiceDescriptor,
  type RecoveryPaymentOption,
  type StatementEntryType,
  type WalletStatementRow,
  type WalletStatementSummaryRow,
} from '@/lib/core/wallet-helpers';

export type WalletBalanceCurrencyRow = {
  currency: string;
  available_minor: number;
  wallet_holds_minor: number;
  escrow_holds_minor: number;
  reserved_minor: number;
  total_minor: number;
  pending_transfers_minor: number;
};

export type WalletBillableEventRow = {
  id: string;
  event_key: string;
  currency: string;
  service_code: string;
  kind: string;
  mode: string;
  amount_minor: number | null;
  refunded_minor: number;
  status: string;
  journal_id: string | null;
  document_id: string | null;
  ref_type: string | null;
  ref_id: string | null;
  memo: string | null;
  created_at: string;
  updated_at: string;
};

export type WalletMandateRow = {
  id: string;
  org_id: string;
  currency: string;
  service_code: string;
  store_connection_id: string | null;
  per_transaction_limit_minor: number | null;
  period_limit_minor: number | null;
  period: string | null;
  expires_at: string | null;
  status: string;
  effective_status: string;
  needs_reconsent: boolean;
  terms_version: string;
  approved_price_version: string | null;
  mandate_version: number;
  accepted_by: string;
  accepted_at: string;
  revoked_by: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
};

export type WalletAlertSettingRow = {
  org_id: string;
  currency: string;
  low_balance_threshold_minor: number | null;
  is_below_threshold: boolean;
  last_alerted_at: string | null;
  last_alerted_balance_minor: number | null;
  last_recovered_at: string | null;
};

export type WalletPaymentOptionsPayload = {
  currency: string;
  available_minor: number;
  needed_minor: number | null;
  shortfall_minor: number | null;
  wallet_enabled: boolean;
  new_debits_enabled: boolean;
  fallback_attempted: boolean;
  options: RecoveryPaymentOption[];
};

export type FailedChargeRow = {
  id: string;
  event_key: string;
  service_code: string;
  currency: string;
  amount_minor: number;
  mode: string;
  ref_type: string | null;
  ref_id: string | null;
  reason_code: string;
  reason_detail: string | null;
  status: string;
  retry_count: number;
  last_retried_at: string | null;
  resolved_at: string | null;
  created_at: string;
  recovery: WalletPaymentOptionsPayload | null;
};

export type CustomerWalletHoldRow = {
  id: string;
  kind: 'wallet_hold' | 'escrow_hold';
  service: string;
  ref_type: string;
  ref_id: string;
  order_id: string | null;
  store_order_id: string | null;
  amount_minor: number;
  remaining_minor: number;
  captured_minor: number;
  refunded_minor: number;
  currency: string;
  status: string;
  expires_at: string | null;
  release_reason: string | null;
  milestone_label: string | null;
  dispute_reason: string | null;
  created_at: string;
  closed_at: string | null;
  can_withdraw_pledge: boolean;
  can_dispute: boolean;
};

export type WalletTransferRow = {
  id: string;
  amount_cents: number;
  amount_received_cents: number | null;
  received_reason: string | null;
  received_reason_text: string | null;
  currency: string;
  method: string;
  reference: string | null;
  bank_ref: string | null;
  status: string;
  reject_reason: string | null;
  created_at: string;
  confirmed_at: string | null;
};

export type AutoDebitServiceOption = {
  code: string;
  label: string;
  description: string;
  enabled: boolean;
};

export type CustomerWalletData = {
  orgId: string;
  memberRole: string;
  canManageControls: boolean;
  walletReference: string;
  walletEnabled: boolean;
  newDebitsEnabled: boolean;
  platformCurrency: string;
  activeCurrency: string;
  balances: WalletBalanceCurrencyRow[];
  bank: BankAccount | null;
  bankFailed: boolean;
  filters: {
    currency: string;
    from: string;
    to: string;
    type: StatementEntryType;
  };
  statement: WalletStatementRow[];
  statementSummary: WalletStatementSummaryRow[];
  billableEvents: WalletBillableEventRow[];
  mandates: WalletMandateRow[];
  legacyDropshipAutoPay: boolean;
  services: AutoDebitServiceOption[];
  termsVersion: string | null;
  storeConnections: { id: string; store_domain: string | null; platform: string }[];
  alertSettings: WalletAlertSettingRow[];
  failedCharges: FailedChargeRow[];
  walletHolds: CustomerWalletHoldRow[];
  escrowHolds: CustomerWalletHoldRow[];
  transfers: WalletTransferRow[];
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function defaultDateRange(nowMs = Date.now()) {
  const to = new Date(nowMs).toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 89 * 864e5).toISOString().slice(0, 10);
  return { from, to };
}

function asBoolSetting(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true';
  return fallback;
}

/** Lightweight customer-safe check for emergency stop banner on non-wallet finance/order/ledger pages. */
export async function getCustomerBillingControlsStatus(): Promise<{ newDebitsEnabled: boolean; walletEnabled: boolean }> {
  try {
    const sb = await createClient();
    const { data, error } = await sb.rpc('my_wallet_payment_options', { p_currency: null, p_needed_minor: 0 });
    if (error || !data) return { newDebitsEnabled: true, walletEnabled: true };
    const p = data as { new_debits_enabled?: boolean; wallet_enabled?: boolean };
    return {
      newDebitsEnabled: p.new_debits_enabled !== false,
      walletEnabled: p.wallet_enabled !== false,
    };
  } catch (e) {
    unstable_rethrow(e);
    return { newDebitsEnabled: true, walletEnabled: true };
  }
}

export async function loadCustomerWalletData(input: {
  orgId: string;
  userId: string;
  currency?: string | null;
  from?: string | null;
  to?: string | null;
  type?: string | null;
}): Promise<CustomerWalletData> {
  const sb = await createClient();
  const def = defaultDateRange();
  const from = input.from && ISO_DATE.test(input.from) ? input.from : def.from;
  const to = input.to && ISO_DATE.test(input.to) ? input.to : def.to;
  const safeFrom = from <= to ? from : to;
  const entryType = (STATEMENT_ENTRY_TYPES as readonly string[]).includes(input.type ?? '')
    ? (input.type as StatementEntryType)
    : 'all';

  const [
    balancesRes,
    platformCurRes,
    orgRes,
    memberRes,
    settings,
    siteFlagsRes,
    servicesRes,
    saasSettingsRes,
    storesRes,
    termsRes,
    mandatesRes,
    alertsRes,
    failedRes,
    billableRes,
    whRes,
    ehRes,
    transfersRes,
    dsOrderSettingsRes,
  ] = await Promise.all([
    sb.rpc('my_wallet_balances'),
    sb.rpc('current_platform_currency'),
    sb.from('organizations').select('wallet_reference').eq('id', input.orgId).maybeSingle(),
    sb.from('org_members').select('member_role').eq('org_id', input.orgId).eq('user_id', input.userId).maybeSingle(),
    getSettings(),
    sb.from('site_settings').select('key, value').in('key', ['ads_enabled', 'pool_enabled', 'dropship_v2_ui', 'turnkey.enabled']),
    sb.from('services').select('code, name, active'),
    sb.from('saas_billing_settings').select('enabled').limit(1).maybeSingle(),
    sb.from('store_connections').select('id, store_domain, platform').eq('org_id', input.orgId).order('created_at', { ascending: false }),
    sb.from('terms_versions').select('id, version').eq('status', 'published').eq('kind', 'general').order('published_at', { ascending: false }).limit(1).maybeSingle(),
    sb.rpc('list_my_mandates', { p_service_code: null, p_status: null, p_org_id: input.orgId }),
    sb.rpc('get_my_wallet_alert_settings', { p_org_id: input.orgId }),
    sb.rpc('list_my_failed_charges', { p_status: 'all' }),
    sb.rpc('list_my_billable_events', { p_limit: 100, p_offset: 0 }),
    sb
      .from('wallet_holds')
      .select('id, amount_cents, currency, service, ref_type, ref_id, status, captured_cents, refunded_cents, expires_at, release_reason, created_at, closed_at')
      .eq('org_id', input.orgId)
      .order('created_at', { ascending: false })
      .limit(50),
    sb
      .from('escrow_holds')
      .select('id, order_id, store_order_id, service, target_type, target_id, amount_cents, released_cents, refunded_cents, currency, release_rule, milestone_label, status, dispute_reason, created_at')
      .eq('org_id', input.orgId)
      .order('created_at', { ascending: false })
      .limit(50),
    sb
      .from('wallet_topups')
      .select('id, amount_cents, amount_received_cents, received_reason, received_reason_text, currency, method, reference, bank_ref, status, reject_reason, created_at, confirmed_at')
      .eq('org_id', input.orgId)
      .order('created_at', { ascending: false })
      .limit(25),
    sb
      .from('dropship_order_settings')
      .select('payment_mode, auto_pay')
      .eq('org_id', input.orgId)
      .maybeSingle(),
  ]);

  const platformCurrency = String(platformCurRes.data ?? 'USD').trim().toUpperCase() || 'USD';
  const rawBalances = (balancesRes.data ?? []) as {
    currency: string;
    available_minor: number;
    wallet_holds_minor: number;
    escrow_holds_minor: number;
    reserved_minor: number;
    total_minor: number;
    pending_transfers_minor: number;
  }[];

  const balances: WalletBalanceCurrencyRow[] =
    rawBalances.length > 0
      ? rawBalances.map((b) => ({
          currency: String(b.currency).trim().toUpperCase(),
          available_minor: Number(b.available_minor ?? 0),
          wallet_holds_minor: Number(b.wallet_holds_minor ?? 0),
          escrow_holds_minor: Number(b.escrow_holds_minor ?? 0),
          reserved_minor: Number(b.reserved_minor ?? 0),
          total_minor: Number(b.total_minor ?? 0),
          pending_transfers_minor: Number(b.pending_transfers_minor ?? 0),
        }))
      : [
          {
            currency: platformCurrency,
            available_minor: 0,
            wallet_holds_minor: 0,
            escrow_holds_minor: 0,
            reserved_minor: 0,
            total_minor: 0,
            pending_transfers_minor: 0,
          },
        ];

  const availableCurrencies = balances.map((b) => b.currency);
  const reqCur = input.currency?.trim().toUpperCase();
  const activeCurrency =
    reqCur && availableCurrencies.includes(reqCur)
      ? reqCur
      : availableCurrencies.includes(platformCurrency)
        ? platformCurrency
        : availableCurrencies[0];

  const stmtCurrency = reqCur === 'ALL' ? null : activeCurrency;
  const fromIso = `${safeFrom}T00:00:00.000Z`;
  const toIso = `${to}T23:59:59.999Z`;

  const failedList = (failedRes.data ?? []) as {
    id: string;
    event_key: string;
    service_code: string;
    currency: string;
    amount_minor: number;
    mode: string;
    ref_type: string | null;
    ref_id: string | null;
    reason_code: string;
    reason_detail: string | null;
    status: string;
    retry_count: number;
    last_retried_at: string | null;
    resolved_at: string | null;
    created_at: string;
  }[];

  const openFailedPairs = new Map<string, { currency: string; needed: number }>();
  for (const fc of failedList) {
    if (fc.status !== 'open') continue;
    const c = String(fc.currency).trim().toUpperCase();
    const k = `${c}:${Number(fc.amount_minor)}`;
    if (!openFailedPairs.has(k)) openFailedPairs.set(k, { currency: c, needed: Number(fc.amount_minor) });
  }

  const pledgeIds = new Set<string>();
  for (const h of whRes.data ?? []) {
    if (h.status === 'open' && h.ref_type === 'pool_pledge' && /^[0-9a-f-]{36}$/i.test(String(h.ref_id))) {
      pledgeIds.add(String(h.ref_id));
    }
  }
  for (const h of ehRes.data ?? []) {
    if (['held', 'partially_released', 'disputed'].includes(String(h.status)) && h.target_type === 'pool_pledge' && h.target_id) {
      pledgeIds.add(String(h.target_id));
    }
  }

  const [stmtRes, stmtSummaryRes, baseOptionsRes, bankRes, pledgesRes, ...recoveryRes] = await Promise.all([
    sb.rpc('my_wallet_statement', {
      p_currency: stmtCurrency,
      p_from: fromIso,
      p_to: toIso,
      p_type: entryType === 'all' ? null : entryType,
      p_limit: 200,
      p_offset: 0,
    }),
    sb.rpc('my_wallet_statement_summary', {
      p_currency: stmtCurrency,
      p_from: fromIso,
      p_to: toIso,
    }),
    sb.rpc('my_wallet_payment_options', { p_currency: activeCurrency, p_needed_minor: 0 }),
    getCompanyBankAccount(activeCurrency).then(
      (b) => ({ ok: true as const, bank: b }),
      () => ({ ok: false as const, bank: null }),
    ),
    pledgeIds.size
      ? sb.from('pool_pledges').select('id, status, pools(status)').in('id', [...pledgeIds])
      : Promise.resolve({ data: [] as { id: string; status: string; pools: { status: string } | null }[] }),
    ...[...openFailedPairs.entries()].map(async ([k, pair]) => {
      const { data } = await sb.rpc('my_wallet_payment_options', {
        p_currency: pair.currency,
        p_needed_minor: pair.needed,
      });
      return [k, (data as WalletPaymentOptionsPayload | null) ?? null] as const;
    }),
  ]);

  const recoveryMap = new Map<string, WalletPaymentOptionsPayload | null>(recoveryRes);
  const withdrawablePledges = new Set<string>();
  for (const pl of pledgesRes.data ?? []) {
    const pool = (Array.isArray(pl.pools) ? pl.pools[0] : pl.pools) as { status?: string } | null;
    if (['pending', 'paid'].includes(String(pl.status)) && pool?.status === 'open') {
      withdrawablePledges.add(String(pl.id));
    }
  }

  const baseOptions = (baseOptionsRes.data as WalletPaymentOptionsPayload | null) ?? null;
  const newDebitsEnabled = baseOptions ? baseOptions.new_debits_enabled !== false : true;
  const walletEnabled = Boolean(settings.wallet_enabled);

  const siteFlags = new Map((siteFlagsRes.data ?? []).map((r) => [r.key as string, r.value]));
  const svcActive = new Map((servicesRes.data ?? []).map((r) => [String(r.code), Boolean(r.active)]));
  const saasEnabled = Boolean(saasSettingsRes.data?.enabled);

  const serviceEnablement: Record<AutoDebitServiceDescriptor['enabledKey'], boolean> = {
    dropship: asBoolSetting(siteFlags.get('dropship_v2_ui'), false) && (svcActive.get('dropship') ?? true),
    saas: saasEnabled,
    ads: asBoolSetting(siteFlags.get('ads_enabled'), false),
    rfq: svcActive.get('rfq') ?? false,
    sample: svcActive.get('sample') ?? false,
    qc: svcActive.get('qc') ?? false,
    factory_audit: svcActive.get('factory_audit') ?? false,
    certification: svcActive.get('certification') ?? false,
    '3pl': svcActive.get('3pl') ?? false,
    dropship_request: svcActive.get('dropship_request') ?? false,
  };

  const services: AutoDebitServiceOption[] = AUTO_DEBIT_SERVICES.map((svc) => ({
    code: svc.code,
    label: svc.label,
    description: svc.description,
    enabled: walletEnabled && serviceEnablement[svc.enabledKey],
  }));

  const memberRole = String(memberRes.data?.member_role ?? 'buyer');

  const statement: WalletStatementRow[] = ((stmtRes.data ?? []) as WalletStatementRow[]).map((r) => ({
    ...r,
    entry_id: Number(r.entry_id),
    currency: String(r.currency).trim().toUpperCase(),
    debit_minor: Number(r.debit_minor ?? 0),
    credit_minor: Number(r.credit_minor ?? 0),
    running_balance_minor: Number(r.running_balance_minor ?? 0),
  }));

  const statementSummary: WalletStatementSummaryRow[] = ((stmtSummaryRes.data ?? []) as WalletStatementSummaryRow[]).map((s) => ({
    currency: String(s.currency).trim().toUpperCase(),
    opening_balance_minor: Number(s.opening_balance_minor ?? 0),
    debits_minor: Number(s.debits_minor ?? 0),
    credits_minor: Number(s.credits_minor ?? 0),
    closing_balance_minor: Number(s.closing_balance_minor ?? 0),
    entry_count: Number(s.entry_count ?? 0),
  }));

  const failedCharges: FailedChargeRow[] = failedList.map((fc) => {
    const c = String(fc.currency).trim().toUpperCase();
    const k = `${c}:${Number(fc.amount_minor)}`;
    return {
      ...fc,
      currency: c,
      amount_minor: Number(fc.amount_minor),
      retry_count: Number(fc.retry_count ?? 0),
      recovery: recoveryMap.get(k) ?? null,
    };
  });

  const walletHolds: CustomerWalletHoldRow[] = (whRes.data ?? []).map((h) => {
    const amt = Number(h.amount_cents ?? 0);
    const cap = Number(h.captured_cents ?? 0);
    const ref = Number(h.refunded_cents ?? 0);
    const open = h.status === 'open';
    const refId = String(h.ref_id ?? '');
    return {
      id: String(h.id),
      kind: 'wallet_hold',
      service: String(h.service ?? ''),
      ref_type: String(h.ref_type ?? ''),
      ref_id: refId,
      order_id: null,
      store_order_id: null,
      amount_minor: amt,
      remaining_minor: open ? amt : 0,
      captured_minor: cap,
      refunded_minor: ref,
      currency: String(h.currency ?? platformCurrency).trim().toUpperCase(),
      status: String(h.status ?? 'open'),
      expires_at: (h.expires_at as string | null) ?? null,
      release_reason: (h.release_reason as string | null) ?? null,
      milestone_label: null,
      dispute_reason: null,
      created_at: String(h.created_at),
      closed_at: (h.closed_at as string | null) ?? null,
      can_withdraw_pledge: open && h.ref_type === 'pool_pledge' && withdrawablePledges.has(refId),
      can_dispute: false,
    };
  });

  const escrowHolds: CustomerWalletHoldRow[] = (ehRes.data ?? []).map((h) => {
    const amt = Number(h.amount_cents ?? 0);
    const rel = Number(h.released_cents ?? 0);
    const ref = Number(h.refunded_cents ?? 0);
    const rem = Math.max(0, amt - rel - ref);
    const st = String(h.status ?? 'held');
    const targetId = String(h.target_id ?? '');
    return {
      id: String(h.id),
      kind: 'escrow_hold',
      service: String(h.service ?? ''),
      ref_type: String(h.target_type ?? ''),
      ref_id: targetId,
      order_id: (h.order_id as string | null) ?? null,
      store_order_id: (h.store_order_id as string | null) ?? null,
      amount_minor: amt,
      remaining_minor: ['held', 'partially_released', 'disputed'].includes(st) ? rem : 0,
      captured_minor: rel,
      refunded_minor: ref,
      currency: String(h.currency ?? platformCurrency).trim().toUpperCase(),
      status: st,
      expires_at: null,
      release_reason: null,
      milestone_label: (h.milestone_label as string | null) ?? null,
      dispute_reason: (h.dispute_reason as string | null) ?? null,
      created_at: String(h.created_at),
      closed_at: null,
      can_withdraw_pledge: h.target_type === 'pool_pledge' && withdrawablePledges.has(targetId),
      can_dispute: (st === 'held' || st === 'partially_released') && rem > 0,
    };
  });

  const mappedMandates: WalletMandateRow[] = ((mandatesRes.data ?? []) as WalletMandateRow[]).map((m) => ({
    ...m,
    currency: String(m.currency).trim().toUpperCase(),
    per_transaction_limit_minor: m.per_transaction_limit_minor == null ? null : Number(m.per_transaction_limit_minor),
    period_limit_minor: m.period_limit_minor == null ? null : Number(m.period_limit_minor),
  }));
  const hasActiveDropshipMandate = mappedMandates.some(
    (m) => m.service_code === 'dropship' && m.effective_status === 'active' && !m.needs_reconsent,
  );
  const legacyDropshipAutoPay = needsLegacyDropshipMandateConversion({
    legacyAutoPay: dsOrderSettingsRes.data?.auto_pay === true,
    hasActiveDropshipMandate,
  });

  return {
    orgId: input.orgId,
    memberRole,
    canManageControls: memberRole === 'owner' || memberRole === 'admin',
    walletReference: String(orgRes.data?.wallet_reference ?? ''),
    walletEnabled,
    newDebitsEnabled,
    platformCurrency,
    activeCurrency,
    balances,
    bank: bankRes.bank,
    bankFailed: !bankRes.ok,
    filters: {
      currency: reqCur === 'ALL' ? 'all' : activeCurrency,
      from: safeFrom,
      to,
      type: entryType,
    },
    statement,
    statementSummary,
    billableEvents: ((billableRes.data ?? []) as WalletBillableEventRow[]).map((e) => ({
      ...e,
      currency: String(e.currency).trim().toUpperCase(),
      amount_minor: e.amount_minor == null ? null : Number(e.amount_minor),
      refunded_minor: Number(e.refunded_minor ?? 0),
    })),
    mandates: mappedMandates,
    legacyDropshipAutoPay,
    services,
    termsVersion: (termsRes.data?.version as string | null) ?? 'v1.0',
    storeConnections: (storesRes.data ?? []) as { id: string; store_domain: string | null; platform: string }[],
    alertSettings: ((alertsRes.data ?? []) as WalletAlertSettingRow[]).map((a) => ({
      ...a,
      currency: String(a.currency).trim().toUpperCase(),
      low_balance_threshold_minor: a.low_balance_threshold_minor == null ? null : Number(a.low_balance_threshold_minor),
      last_alerted_balance_minor: a.last_alerted_balance_minor == null ? null : Number(a.last_alerted_balance_minor),
    })),
    failedCharges,
    walletHolds,
    escrowHolds,
    transfers: ((transfersRes.data ?? []) as WalletTransferRow[]).map((t) => ({
      ...t,
      currency: String(t.currency ?? platformCurrency).trim().toUpperCase(),
      amount_cents: Number(t.amount_cents ?? 0),
      amount_received_cents: t.amount_received_cents == null ? null : Number(t.amount_received_cents),
    })),
  };
}

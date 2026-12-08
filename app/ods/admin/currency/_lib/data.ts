import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { withHiddenColumns } from '@/components/backoffice/hidden-columns';
import { asCurrency, type Currency } from '@/lib/format';
import type { FxRow, SwitchRow } from '../../_website/website-core';
import { parseAllowSelfApproval, parseMaxChangePct, parseWarnPct, type FxChangeRow } from '@/app/admin/currency/fx-review';

/**
 * Currency — TODAY's reads (app/admin/currency/page.tsx), unchanged: settings, fx_rates (+ set_by / source / note via the
 * service role after requireStaff, migration 195), switch requests, services, staff names. Owner spec §5: the full rate
 * history (manual + ECB reference) and the reference warning threshold (site_settings 'fx.reference_warn_pct').
 */
export type CurrencyData = {
  current: Currency;
  banner: { from: string; to: string; rate: number; applied_at: string; wallet_option: string } | null;
  rates: FxRow[];
  requests: SwitchRow[];
  names: Record<string, string>;
  serviceNames: Record<string, string>;
  nowIso: string;
  /** percent; the manual rate is flagged when it differs from the latest reference by more than this (default 2) */
  warnPct?: number;
  /** rate changes (staff_approvals kind 'fx_rate_change', migration 351), newest first */
  fxChanges?: FxChangeRow[];
  /** site_settings fx.max_change_pct (default 5) */
  maxChangePct?: number;
  /** site_settings fx.allow_self_approval (default false) */
  allowSelfApproval?: boolean;
};

export async function loadCurrency(nowMs: number): Promise<CurrencyData> {
  const sb = await createClient();
  const [settings, fx, switches, services, fxApprovals] = await Promise.all([
    sb.from('site_settings').select('key, value').in('key', ['platform_currency', 'currency_switch_banner', 'currency_rounding', 'fx.reference_warn_pct', 'fx.max_change_pct', 'fx.allow_self_approval']),
    sb.from('fx_rates').select('id, rate, effective_from, created_at').order('effective_from', { ascending: false }).order('created_at', { ascending: false }).limit(500),
    sb.from('currency_switch_requests').select('*').order('created_at', { ascending: false }).limit(30),
    sb.from('services').select('code, name').order('sort'),
    // staff_approvals_read lets finance:view read them (no hidden columns needed)
    sb.from('staff_approvals').select('id, code, status, reason, details, requested_by, requested_at, approved_by, decided_at, decision_note, executed_at')
      .eq('kind', 'fx_rate_change').order('requested_at', { ascending: false }).limit(100),
  ]);
  const set = new Map((settings.data ?? []).map((r) => [r.key as string, r.value]));
  const rates = (await withHiddenColumns('fx_rates', fx.data, 'set_by, source, note')) as unknown as FxRow[];
  const requests = (switches.data ?? []) as SwitchRow[];
  const fxChanges = (fxApprovals.data ?? []) as unknown as FxChangeRow[];
  const people = [...new Set([...rates.map((r) => r.set_by), ...requests.flatMap((r) => [r.requested_by, r.approved_by]), ...fxChanges.flatMap((c) => [c.requested_by, c.approved_by])].filter(Boolean) as string[])];
  const { data: profs } = people.length ? await sb.from('profiles').select('id, full_name').in('id', people) : { data: [] };
  return {
    current: asCurrency(set.get('platform_currency') as string),
    banner: (set.get('currency_switch_banner') as CurrencyData['banner']) ?? null,
    rates,
    requests,
    names: Object.fromEntries((profs ?? []).map((p) => [p.id as string, (p.full_name as string) ?? 'Staff member'])),
    serviceNames: Object.fromEntries((services.data ?? []).map((x) => [x.code as string, x.name as string])),
    nowIso: new Date(nowMs).toISOString(),
    warnPct: parseWarnPct(set.get('fx.reference_warn_pct')),
    fxChanges,
    maxChangePct: parseMaxChangePct(set.get('fx.max_change_pct')),
    allowSelfApproval: parseAllowSelfApproval(set.get('fx.allow_self_approval')),
  };
}

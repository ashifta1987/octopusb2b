import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { withHiddenColumns } from '@/components/backoffice/hidden-columns';
import { Card, PageHeader, EmptyState, StatusBadge, Table, Notice, Stat } from '@/components/ui';
import { RunButton } from '@/components/admin/client';
import { CurrencySwitchWizard, ImpactView } from '@/components/admin/currency-switch';
import { asCurrency, fmtDate, humanize, CURRENCY_PREFIX } from '@/lib/format';
import { proposeFxRate, previewFxRate, decideFxRateChange, approveSwitch, cancelSwitch } from './actions';
import { FxProposeForm } from './fx-rate-form';
import { FxChangeHistory, PendingChange } from './fx-change-views';
import {
  aprCodeFromNote, fxDecisionGate, latestReference, nextScheduled, parseAllowSelfApproval, parseMaxChangePct, parseWarnPct, rateInForce,
  referenceCheck, referenceCheckText, setByLabel, shapeFxChange, type FxChangeRow,
} from './fx-review';
import { StepUpNote } from '@/components/admin/step-up';

export const metadata = { title: 'Currency' };

type FxRow = { id: string; rate: number; effective_from: string; set_by: string | null; source: string; note: string | null; created_at: string };
type SwitchRow = {
  id: string; from_currency: string; to_currency: string; rate: number; wallet_option: string; effective_at: string; status: string;
  impact: Record<string, unknown> | null; note: string | null; requested_by: string; approved_by: string | null; approved_at: string | null;
  applied_at: string | null; cancelled_at: string | null; created_at: string;
};

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', pending_approval: 'Waiting for Finance', scheduled: 'Approved · scheduled', applied: 'Applied', cancelled: 'Cancelled' };
const STATUS_TONE: Record<string, 'gray' | 'amber' | 'blue' | 'green' | 'red'> = { draft: 'gray', pending_approval: 'amber', scheduled: 'blue', applied: 'green', cancelled: 'red' };

/** Admin → Currency (SPEC §15.1; layout in the style of WalletAdmin.png). */
export default async function CurrencyPage() {
  const s = await requireStaff('finance', 'view', '/admin/currency');
  const sb = await createClient();
  const [settings, fx, switches, services, fxApprovals] = await Promise.all([
    sb.from('site_settings').select('key, value').in('key', ['platform_currency', 'currency_switch_banner', 'currency_rounding', 'fx.reference_warn_pct', 'fx.max_change_pct', 'fx.allow_self_approval']),
    // full history (manual + ECB reference); reference rows are written only when the ECB rate changes
    sb.from('fx_rates').select('id, rate, effective_from, created_at').order('effective_from', { ascending: false }).order('created_at', { ascending: false }).limit(500),
    sb.from('currency_switch_requests').select('*').order('created_at', { ascending: false }).limit(30),
    sb.from('services').select('code, name').order('sort'),
    // rate changes need an admin's approval (migration 351); staff_approvals_read lets finance:view read them
    sb.from('staff_approvals').select('id, code, status, reason, details, requested_by, requested_at, approved_by, decided_at, decision_note, executed_at')
      .eq('kind', 'fx_rate_change').order('requested_at', { ascending: false }).limit(100),
  ]);
  const set = new Map((settings.data ?? []).map((r) => [r.key, r.value]));
  const current = asCurrency(set.get('platform_currency') as string);
  const banner = set.get('currency_switch_banner') as { from: string; to: string; rate: number; applied_at: string; wallet_option: string } | null;
  // set_by / source / note are hidden from session reads (migration 195): added with the service role after requireStaff.
  const rates = (await withHiddenColumns('fx_rates', fx.data, 'set_by, source, note')) as unknown as FxRow[];
  const now = new Date().toISOString();
  const approved = rateInForce(rates, now);
  const upcoming = nextScheduled(rates, now);
  const reference = latestReference(rates);
  const warnPct = parseWarnPct(set.get('fx.reference_warn_pct'));
  const maxChangePct = parseMaxChangePct(set.get('fx.max_change_pct'));
  const allowSelf = parseAllowSelfApproval(set.get('fx.allow_self_approval'));
  const changes = ((fxApprovals.data ?? []) as unknown as FxChangeRow[]).map(shapeFxChange);
  const waiting = changes.find((c) => c.status === 'waiting') ?? null;
  const gate = waiting ? fxDecisionGate(waiting, { userId: s.userId, isAdmin: s.isAdmin }, allowSelf) : null;
  const inForceCode = aprCodeFromNote(approved?.note);
  const reqs = (switches.data ?? []) as SwitchRow[];
  const open = reqs.find((r) => r.status === 'pending_approval' || r.status === 'scheduled');
  const people = [...new Set([...rates.map((r) => r.set_by), ...reqs.flatMap((r) => [r.requested_by, r.approved_by]), ...changes.flatMap((c) => [c.requestedBy, c.approvedBy])].filter(Boolean) as string[])];
  const { data: profs } = people.length ? await sb.from('profiles').select('id, full_name').in('id', people) : { data: [] };
  const who = new Map((profs ?? []).map((p) => [p.id, p.full_name as string]));
  const name = (id: string | null) => (id ? who.get(id) ?? 'Staff member' : 'System');
  const serviceNames = Object.fromEntries((services.data ?? []).map((x) => [x.code, x.name]));
  const rate = Number(approved?.rate ?? 7.1);
  const isAdmin = s.isAdmin;
  const canApprove = can(s, 'finance', 'approve');
  const check = referenceCheck(approved?.rate ?? null, reference?.rate ?? null, warnPct);
  const sourceBadge = (r: FxRow) => <StatusBadge status={r.source} label={r.source === 'manual' ? 'Manual' : 'Reference · ECB'} tone={r.source === 'manual' ? 'navy' : 'gray'} />;
  const statusBadge = (r: FxRow) => r.source !== 'manual' ? <span className="text-xs text-muted">display only</span>
    : r.id === approved?.id ? <StatusBadge status="active" label="In force" />
      : r.effective_from > now ? <StatusBadge status="scheduled" /> : <StatusBadge status="superseded" label="Previous" />;

  return (
    <>
      <PageHeader
        title="Currency"
        subtitle="Choose the platform currency (US dollar or Chinese yuan), keep the approved exchange rate and switch with Finance approval. Existing quotes, invoices and orders always keep their own currency."
      />
      <StepUpNote className="-mt-3 mb-4" />

      <section className="rounded-[12px] bg-ink text-white px-7 py-6 mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Platform currency</h2>
          <p className="text-white/80 text-[15px] mt-1">
            New prices, quotes, invoices, wallet charges and ad budgets use <b className="text-white">{current === 'CNY' ? 'Chinese yuan (CNY)' : 'US dollars (USD)'}</b>.
            {open && <> A switch to <b className="text-white">{open.to_currency}</b> is {open.status === 'scheduled' ? `scheduled for ${fmtDate(open.effective_at, true)}` : 'waiting for Finance approval'}.</>}
          </p>
        </div>
        <span className="flex items-center gap-3">
          <span className="mono text-3xl font-semibold" aria-hidden>{CURRENCY_PREFIX[current]}</span>
          <span className="rounded-full bg-white text-ink px-4 py-1.5 font-semibold mono">{current}</span>
        </span>
      </section>

      {banner && (
        <div className="mb-6"><Notice tone="green">Last switch: {banner.from} → {banner.to} at {banner.rate} CNY/USD on {fmtDate(banner.applied_at, true)} · wallets {banner.wallet_option === 'convert' ? 'converted' : 'kept'}.</Notice></div>
      )}
      {!isAdmin && <div className="mb-6"><Notice tone="blue">Only an Admin can propose or approve rates or request a switch. {canApprove ? 'As Finance you approve or cancel requests below.' : ''}</Notice></div>}

      {check.state === 'warn' && (
        <div className="mb-6"><Notice tone="amber">{referenceCheckText(check)} Review the approved rate.</Notice></div>
      )}

      <div className="grid gap-4 grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 mb-6">
        <Stat label="Active currency" value={current} hint={current === 'CNY' ? 'Chinese yuan · CN¥' : 'US dollar · US$'} />
        <Stat label="Rate in force (CNY per USD)" value={<span className="mono">{approved ? Number(approved.rate).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—'}</span>}
          hint={approved ? `effective ${fmtDate(approved.effective_from, true)} ${new Date(approved.effective_from).getFullYear()}${inForceCode ? ` · from ${inForceCode}` : ''}` : 'No approved rate yet — CNY prices cannot be saved'}
          hintTone={approved ? undefined : 'warn'} />
        <Stat label="Set by" value={<span className="text-xl break-words">{approved ? setByLabel(approved, name) : '—'}</span>}
          hint={approved ? <>{inForceCode ? <>Approval <b className="mono">{inForceCode}</b> · </> : null}{approved.note ? `“${approved.note.replace(/^\s*APR-\d+\s*·\s*/, '')}”` : 'No note'}</> : undefined} />
        <Stat label="Reference rate (ECB)" value={reference ? <span className="mono">{Number(reference.rate)}</span> : <span className="text-xl">No reference rate yet</span>}
          hint={<>{reference && <>{fmtDate(reference.effective_from, true)} · </>}{referenceCheckText(check)}</>}
          hintTone={check.state === 'warn' ? 'warn' : undefined} />
      </div>

      {waiting && gate && (
        <Card title="Pending rate change" className="mb-6 border-warn-line" action={<span className="text-xs text-muted text-right">Waiting for an admin · approval needs your 2FA code</span>}>
          <PendingChange c={waiting} name={name} gate={gate}
            approve={decideFxRateChange.bind(null, waiting.id, true, waiting.refreshCount)}
            reject={decideFxRateChange.bind(null, waiting.id, false, waiting.refreshCount)} />
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr] mb-6">
        <Card title="Propose a rate change" action={!isAdmin && <span className="text-xs text-muted">Admin only</span>}>
          <p className="px-6 -mt-1 mb-3 text-sm text-muted">A new rate applies only after another admin approves it (maker–checker). Billing uses only approved rates; reference rates are for comparison. A change over {maxChangePct} % from the rate in force needs an override with its reason. Before sending you see how many CNY-stored listings are affected and their USD prices before and after.</p>
          {isAdmin ? (
            <FxProposeForm propose={proposeFxRate} preview={previewFxRate} currentRate={approved ? Number(approved.rate) : null} referenceRate={reference ? Number(reference.rate) : null}
              warnPct={warnPct} maxChangePct={maxChangePct} waitingCode={waiting?.code ?? null} />
          ) : <div className="px-6 pb-6 text-sm text-muted">Rate in force: <b className="mono text-ink">{approved ? Number(approved.rate) : '—'}</b></div>}
          {upcoming && <p className="px-6 pb-5 text-sm">Scheduled: <b className="mono">{Number(upcoming.rate)}</b> from {fmtDate(upcoming.effective_from, true)}</p>}
        </Card>

        <Card title="Rate history" action={<span className="text-xs text-muted text-right">Manual = approved · Reference = ECB, display only</span>}>
          <div className="hidden sm:block">
            <Table head={['Effective from', 'Rate', 'Source', 'Set by', 'Note', 'Status']} empty={<EmptyState title="No rates yet" />}>
              {rates.map((r) => (
                <tr key={r.id} className={r.id === approved?.id ? 'bg-tint/50' : undefined}>
                  <td className="td text-sm whitespace-nowrap">{fmtDate(r.effective_from, true)} {new Date(r.effective_from).getFullYear()}</td>
                  <td className="td mono font-semibold">{Number(r.rate)}</td>
                  <td className="td">{sourceBadge(r)}</td>
                  <td className="td text-sm">{setByLabel(r, name)}</td>
                  <td className="td text-sm max-w-[220px] break-words">{r.note ?? '—'}</td>
                  <td className="td">{statusBadge(r)}</td>
                </tr>
              ))}
            </Table>
          </div>
          <ul className="sm:hidden px-4 pb-4 grid gap-2" aria-label="Rate history">
            {rates.length ? rates.map((r) => (
              <li key={r.id} className={`rounded-[10px] border px-4 py-3 ${r.id === approved?.id ? 'border-coral-text/40 bg-tint/50' : 'border-line'}`}>
                <div className="flex items-center justify-between gap-3">
                  <span className="mono text-lg font-semibold">{Number(r.rate)}</span>
                  <span className="flex flex-wrap justify-end gap-1.5">{sourceBadge(r)}{statusBadge(r)}</span>
                </div>
                <div className="mt-1 text-sm text-muted">{fmtDate(r.effective_from, true)} {new Date(r.effective_from).getFullYear()} · {setByLabel(r, name)}</div>
                {r.note && <div className="mt-1 text-sm break-words">“{r.note}”</div>}
              </li>
            )) : <li><EmptyState title="No rates yet" /></li>}
          </ul>
        </Card>
      </div>

      <Card title="Rate change history" className="mb-6" action={<span className="text-xs text-muted text-right">Every proposal with its approval code and decision</span>}>
        <FxChangeHistory changes={changes} name={name} />
      </Card>

      <Card title="Switch platform currency" className="mb-6" action={!isAdmin && <span className="text-xs text-muted">Admin only</span>}>
        <p className="px-6 -mt-1 mb-4 text-sm text-muted">
          Maker–checker: an Admin requests the switch, a Finance user (not the requester) approves it. At the effective time the setting changes, wallets are converted if chosen,
          storefront prices are revalidated, a site banner is shown, customers are emailed and the <span className="mono">settings.currency_changed</span> webhook is sent.
        </p>
        {isAdmin
          ? <CurrencySwitchWizard current={current} rate={rate} serviceNames={serviceNames} pending={!!open} />
          : <div className="px-6 pb-6"><Notice tone="blue">Only an Admin can request a currency switch.</Notice></div>}
      </Card>

      <Card title="Switch requests" action={<span className="text-xs text-muted">Draft → waiting for Finance → scheduled → applied / cancelled</span>}>
        <Table head={['Requested', 'Switch', 'Rate', 'Wallets', 'Effective', 'Status', 'People', '']} empty={<EmptyState title="No currency switch requests yet" body="Requests appear here with their approval status." />}>
          {reqs.map((r) => {
            const mine = r.requested_by === s.userId;
            const active = r.status === 'pending_approval' || r.status === 'scheduled';
            return (
              <tr key={r.id} className="align-top">
                <td className="td text-sm whitespace-nowrap">{fmtDate(r.created_at, true)}</td>
                <td className="td mono font-semibold whitespace-nowrap">{r.from_currency} → {r.to_currency}</td>
                <td className="td mono">{Number(r.rate)}</td>
                <td className="td text-sm">{r.wallet_option === 'convert' ? 'Convert' : 'Keep'}</td>
                <td className="td text-sm whitespace-nowrap">{r.applied_at ? <>Applied {fmtDate(r.applied_at, true)}</> : fmtDate(r.effective_at, true)}</td>
                <td className="td"><StatusBadge status={r.status} label={STATUS_LABEL[r.status] ?? humanize(r.status)} tone={STATUS_TONE[r.status]} /></td>
                <td className="td text-xs">
                  <div>Requested: {name(r.requested_by)}{mine && ' (you)'}</div>
                  {r.approved_by && <div>Approved: {name(r.approved_by)}</div>}
                  {r.note && <div className="text-muted mt-0.5 max-w-[200px]">“{r.note}”</div>}
                  {r.impact && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-coral-text font-semibold">Impact at request time</summary>
                      <div className="mt-2 w-[min(80vw,720px)]"><ImpactView impact={r.impact} to={r.to_currency} serviceNames={serviceNames} /></div>
                    </details>
                  )}
                </td>
                <td className="td text-right">
                  <span className="inline-flex flex-col items-end gap-2">
                    {r.status === 'pending_approval' && canApprove && !mine && (
                      <RunButton className="btn btn-primary btn-sm" action={approveSwitch.bind(null, r.id)}
                        confirm={`Approve switching the platform to ${r.to_currency} at ${Number(r.rate)} CNY/USD (wallets: ${r.wallet_option})? ${r.effective_at <= now ? 'It applies immediately.' : `It applies at ${fmtDate(r.effective_at, true)}.`}`}>
                        Approve
                      </RunButton>
                    )}
                    {r.status === 'pending_approval' && mine && <span className="text-xs text-muted max-w-[160px]">Another Finance user must approve.</span>}
                    {active && (isAdmin || (canApprove && r.status === 'pending_approval')) && (
                      <RunButton className="btn btn-ghost btn-sm" action={cancelSwitch.bind(null, r.id)} prompt="Reason for cancelling this currency switch?">Cancel</RunButton>
                    )}
                  </span>
                </td>
              </tr>
            );
          })}
        </Table>
        <p className="px-6 py-3 text-xs text-muted">Every request, approval, cancellation and switch is written to the audit log.</p>
      </Card>
    </>
  );
}

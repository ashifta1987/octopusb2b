'use client';
// ODS T9 · Sales partners screen (Part A Dropship staff).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Ban, CircleCheck, CirclePause, Plus, Save, Send } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { attachMerchantAction, invitePartnerAction, saveRuleAction, setPartnerStatusAction } from '@/app/office/dropship/ds14-actions';
import type { PartnersPage } from '@/lib/dropship-ds14';
import { PARTNER_KIND, PARTNER_STATUS, fmtDay, ruleText, usd, type PartnerRule } from '@/lib/dropship-ds14-shared';
import { dsToneFromLegacy } from '../_lib/dropship-core';
import { DsFeedback, DsPanel, DsScrollRegion, DsStatus, InlineNotice, SalesPageHead } from './ds-ods-ui';

type RuleForm = { kind: 'percent_of_plan_fee' | 'fixed_per_merchant'; percent: string; fixed: string; months: string };
const toForm = (r: PartnerRule | null): RuleForm => ({
  kind: r?.kind ?? 'percent_of_plan_fee',
  percent: r?.rate_bps != null ? String(r.rate_bps / 100) : '',
  fixed: r?.fixed_cents != null ? (r.fixed_cents / 100).toFixed(2) : '',
  months: r ? String(r.months) : '',
});

export function PartnersScreen({ data }: { data: PartnersPage }) {
  const router = useRouter();
  const [inv, setInv] = useState({ name: '', kind: 'agency', contact_name: '', contact_email: '', note: '' });
  const [rule, setRule] = useState<RuleForm>(toForm(data.default_rule));
  const [rulePartner, setRulePartner] = useState('');
  const [attachP, setAttachP] = useState(data.partners.find((p) => p.status !== 'ended')?.id ?? '');
  const [attachM, setAttachM] = useState(data.available_merchants[0]?.id ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const done = (r: { ok: boolean; message?: string }, okText: string) => {
    setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: r.message ?? 'Could not save.' });
    if (r.ok) router.refresh();
  };

  const totalEarned = data.partners.reduce((s, p) => s + p.earned_cents, 0);
  const activeCount = data.partners.filter((p) => p.status === 'active').length;
  const pickRulePartner = (id: string) => {
    setRulePartner(id);
    setRule(toForm(id ? (data.partners.find((p) => p.id === id)?.rule ?? null) : data.default_rule));
  };

  return (
    <div className="grid min-w-0 gap-4" data-testid="staff-partners-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Sales partners' }]}
        title="Sales partners"
        subtitle="Invite partners, track the merchants they bring and the commission they earn."
      />

      <KpiStrip
        variant="cards"
        label="Sales partner figures"
        items={[
          { label: 'Partners', value: data.partners.length },
          { label: 'Active', value: activeCount },
          { label: 'Merchants brought', value: data.merchants.length },
          { label: 'Commission earned', value: usd(totalEarned), hint: data.plan_fees_on ? 'Active plan fees' : 'Plan fees off' },
        ]}
      />

      {!data.plan_fees_on ? (
        <InlineNotice tone="info" role="status" testId="partners-fees-off">
          <strong className="text-ods-navy">Commission does not apply yet.</strong>{' '}
          Plan fees are switched off, so merchants are not charged a plan fee and no commission accrues. Partners and rules can be set up now; commission starts when plan fees are switched on in Finance › SaaS billing. Earned stays {usd(totalEarned)} until then.
        </InlineNotice>
      ) : null}

      <DsFeedback msg={msg} testId="partners-msg" />

      {data.partners.length === 0 ? (
        <DsPanel>
          <EmptyState
            title="No sales partners yet"
            description="Invite a partner below. Partners have no login: staff manage them here."
            headingLevel={2}
          />
        </DsPanel>
      ) : (
        <DsPanel
          title="Sales partners"
          subtitle="People and companies who bring merchants to Octopus Dropship"
          noPadding
          testId="partners-table"
        >
          <DsScrollRegion label="Sales partners">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Partner</th>
                  <th scope="col">Type</th>
                  <th scope="col">Merchants</th>
                  <th scope="col">Commission earned</th>
                  <th scope="col">Rule</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.partners.map((p) => {
                  const st = PARTNER_STATUS[p.status];
                  return (
                    <tr key={p.id} data-testid="partner-row">
                      <td className="font-semibold text-ods-navy">
                        {p.name}
                        <div className="text-ods-small font-normal text-ods-slate">{p.code} · {p.contact_email}</div>
                      </td>
                      <td>{PARTNER_KIND[p.kind]}</td>
                      <td className="num text-left">{p.merchants}</td>
                      <td className="num text-left">{usd(p.earned_cents)}</td>
                      <td className="text-ods-table">
                        {ruleText(p.rule ?? data.default_rule)}
                        {!p.rule && data.default_rule ? ' (default)' : ''}
                      </td>
                      <td>
                        <DsStatus tone={dsToneFromLegacy(st.tone)}>{st.label}</DsStatus>
                      </td>
                      <td>
                        {data.can_edit && p.status !== 'ended' ? (
                          <div className="flex flex-wrap gap-2">
                            {p.status !== 'active' ? (
                              <Button
                                variant="secondary"
                                intent="success"
                                appearance="soft"
                                iconStart={CircleCheck}
                                size="sm"
                                loading={pending}
                                aria-label={`Activate ${p.name}`}
                                onClick={() => start(async () => done(await setPartnerStatusAction(p.id, 'active'), `${p.name} is active.`))}
                              >
                                Activate
                              </Button>
                            ) : null}
                            {p.status === 'active' ? (
                              <Button
                                variant="secondary"
                                intent="warning"
                                appearance="soft"
                                iconStart={CirclePause}
                                size="sm"
                                loading={pending}
                                aria-label={`Pause ${p.name}`}
                                onClick={() => start(async () => done(await setPartnerStatusAction(p.id, 'paused'), `${p.name} is paused.`))}
                              >
                                Pause
                              </Button>
                            ) : null}
                            <Button
                              variant="danger"
                              intent="destructive"
                              appearance="soft"
                              iconStart={Ban}
                              size="sm"
                              loading={pending}
                              aria-label={`End ${p.name}`}
                              onClick={() => start(async () => done(await setPartnerStatusAction(p.id, 'ended'), `${p.name} has ended.`))}
                            >
                              End
                            </Button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        </DsPanel>
      )}

      {data.merchants.length > 0 ? (
        <DsPanel title="Merchants brought" noPadding testId="partner-merchants">
          <DsScrollRegion label="Merchants brought">
            <table className="ds-tbl min-w-[560px]">
              <thead>
                <tr>
                  <th scope="col">Merchant</th>
                  <th scope="col">Partner</th>
                  <th scope="col">Since</th>
                  <th scope="col">Commission earned</th>
                </tr>
              </thead>
              <tbody>
                {data.merchants.map((m) => (
                  <tr key={m.org_id}>
                    <td className="font-semibold text-ods-navy">{m.name}</td>
                    <td>{data.partners.find((p) => p.id === m.partner_id)?.name ?? '—'}</td>
                    <td>{fmtDay(m.attached_at)}</td>
                    <td className="num text-left">{usd(m.earned_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DsScrollRegion>
        </DsPanel>
      ) : null}

      {data.can_edit ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <DsPanel title="Invite partner" testId="partner-invite">
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                start(async () => {
                  const r = await invitePartnerAction(inv);
                  done(r, r.ok ? `${r.data.code} created. Activate the partner when the agreement is signed.` : '');
                  if (r.ok) setInv({ name: '', kind: 'agency', contact_name: '', contact_email: '', note: '' });
                });
              }}
            >
              <Field label="Partner name" id="inv-partner-name">
                <Input value={inv.name} onChange={(e) => setInv({ ...inv, name: e.target.value })} required />
              </Field>
              <Field label="Type" id="inv-partner-type">
                <Select value={inv.kind} onChange={(e) => setInv({ ...inv, kind: e.target.value })}>
                  {Object.entries(PARTNER_KIND).map(([k, l]) => (
                    <option key={k} value={k}>{l}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Contact name" id="inv-contact-name">
                <Input value={inv.contact_name} onChange={(e) => setInv({ ...inv, contact_name: e.target.value })} />
              </Field>
              <Field label="Contact email" id="inv-contact-email">
                <Input type="email" value={inv.contact_email} onChange={(e) => setInv({ ...inv, contact_email: e.target.value })} required />
              </Field>
              <Field label="Note (internal)" id="inv-note">
                <Textarea rows={2} value={inv.note} onChange={(e) => setInv({ ...inv, note: e.target.value })} />
              </Field>
              <div>
                <Button type="submit" intent="create" appearance="solid" iconStart={Send} loading={pending}>Invite partner</Button>
              </div>
            </form>
            <p className="mt-3 mb-0 text-ods-small text-ods-slate">
              An invite records the partner here. No email is sent and the partner has no login yet (not designed).
            </p>
          </DsPanel>

          <DsPanel title="Attach a merchant" testId="partner-attach">
            {data.partners.length === 0 || data.available_merchants.length === 0 ? (
              <p className="m-0 text-ods-body text-ods-slate">
                {data.partners.length === 0 ? 'Invite a partner first.' : 'Every merchant with Dropship already belongs to a partner.'}
              </p>
            ) : (
              <div className="grid gap-3">
                <Field label="Partner" id="attach-partner">
                  <Select value={attachP} onChange={(e) => setAttachP(e.target.value)}>
                    {data.partners.filter((p) => p.status !== 'ended').map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Merchant" id="attach-merchant">
                  <Select value={attachM} onChange={(e) => setAttachM(e.target.value)}>
                    {data.available_merchants.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </Select>
                </Field>
                <div>
                  <Button
                    intent="create"
                    appearance="solid"
                    iconStart={Plus}
                    loading={pending}
                    onClick={() =>
                      start(async () =>
                        done(
                          await attachMerchantAction(attachP, attachM),
                          'Merchant attached. Commission counts plan fees charged from now on.',
                        ),
                      )
                    }
                  >
                    Attach merchant
                  </Button>
                </div>
              </div>
            )}
            <p className="mt-3 mb-0 text-ods-small text-ods-slate">
              Only plan fees charged after the merchant is attached earn commission. A merchant belongs to one partner.
            </p>
          </DsPanel>
        </div>
      ) : null}

      <DsPanel
        title="Commission rules"
        subtitle="Commission is calculated on plan fees the merchant actually paid. Rates and tax treatment are to be confirmed by management and your accountant."
        testId="partner-rules"
      >
        {!data.can_rules ? (
          <p className="m-0 text-ods-body text-ods-slate">
            Only Finance approvers and admins change commission rules. Current default: {ruleText(data.default_rule)}.
          </p>
        ) : (
          <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Applies to" id="rule-applies-to">
              <Select value={rulePartner} onChange={(e) => pickRulePartner(e.target.value)}>
                <option value="">Default for all partners</option>
                {data.partners.filter((p) => p.status !== 'ended').map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Commission type" id="rule-kind">
              <Select value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value as RuleForm['kind'] })}>
                <option value="percent_of_plan_fee">Percent of plan fee</option>
                <option value="fixed_per_merchant">Fixed per merchant</option>
              </Select>
            </Field>
            {rule.kind === 'percent_of_plan_fee' ? (
              <Field label="Rate (%)" id="rule-rate">
                <Input inputMode="decimal" value={rule.percent} onChange={(e) => setRule({ ...rule, percent: e.target.value })} />
              </Field>
            ) : (
              <Field label="Amount per month (USD)" id="rule-fixed">
                <Input inputMode="decimal" value={rule.fixed} onChange={(e) => setRule({ ...rule, fixed: e.target.value })} />
              </Field>
            )}
            <Field label="Paid for how many months" id="rule-months" hint="Payout: monthly. Payouts are not built yet.">
              <Input inputMode="numeric" value={rule.months} onChange={(e) => setRule({ ...rule, months: e.target.value })} />
            </Field>
            <div>
              <Button
                intent="success"
                appearance="solid"
                iconStart={Save}
                loading={pending}
                onClick={() => start(async () => done(await saveRuleAction(rulePartner || null, rule), 'Rule saved.'))}
              >
                Save rules
              </Button>
            </div>
          </div>
        )}
      </DsPanel>
    </div>
  );
}

'use client';
// ODS T9 · Dropship product HS & routes split review panel (StaffCatalog.html).
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { quickSaveDropshipReview, type PublishChecklistResult } from '@/app/office/dropship/actions';
import type { DropshipOrgOption, ReviewProductPayload } from '@/app/office/dropship/catalog-review-drawer';
import { money } from '@/lib/format';
import { DsFeedback, DsInlineLink, DsScrollRegion, InlineNotice } from './ds-ods-ui';

const ORIGIN_OPTIONS: [string, string][] = [
  ['', 'Select country of origin…'],
  ['CN', 'China (CN)'],
  ['VN', 'Vietnam (VN)'],
  ['IN', 'India (IN)'],
  ['TR', 'Turkey (TR)'],
  ['MY', 'Malaysia (MY)'],
  ['TH', 'Thailand (TH)'],
  ['ID', 'Indonesia (ID)'],
  ['KR', 'South Korea (KR)'],
  ['TW', 'Taiwan (TW)'],
  ['DE', 'Germany (DE)'],
  ['GB', 'United Kingdom (GB)'],
  ['US', 'United States (US)'],
  ['AE', 'United Arab Emirates (AE)'],
];

export function CatalogReviewPanel({
  selected,
  orgs,
  canEdit,
  canSeeCosts,
  fixture = false,
}: {
  selected: ReviewProductPayload;
  orgs: DropshipOrgOption[];
  canEdit: boolean;
  canSeeCosts: boolean;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [hsCode, setHsCode] = useState(selected.hs_code);
  const [originCountry, setOriginCountry] = useState(selected.origin_country);
  const [hsVerified, setHsVerified] = useState(selected.hs_verified);
  const [hasBattery, setHasBattery] = useState(selected.has_battery);
  const [hasLiquid, setHasLiquid] = useState(selected.has_liquid);
  const [hasMagnet, setHasMagnet] = useState(selected.has_magnet);
  const [hasPowder, setHasPowder] = useState(selected.has_powder);
  const [visibleToOrgId, setVisibleToOrgId] = useState(selected.visible_to_org_id ?? '');
  const [checklist, setChecklist] = useState<PublishChecklistResult>(selected.checklist);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSave = (publish: boolean) => {
    setFeedback(null);
    if (fixture) {
      setFeedback({ ok: true, text: `${publish ? 'Published' : 'Review saved'} for ${selected.model_no} (sample — nothing saved).` });
      return;
    }
    startTransition(async () => {
      const res = await quickSaveDropshipReview({
        productId: selected.id,
        hsCode,
        originCountry,
        hsVerified,
        hasBattery,
        hasLiquid,
        hasMagnet,
        hasPowder,
        visibleToOrgId: visibleToOrgId || null,
        publish,
      });
      if (res.ok) {
        setChecklist(res.checklist);
        setFeedback({
          ok: true,
          text: res.published ? `${selected.model_no} published.` : `Review saved for ${selected.model_no}.`,
        });
        router.refresh();
      } else {
        if (res.checklist) setChecklist(res.checklist);
        setFeedback({ ok: false, text: res.error });
      }
    });
  };

  return (
    <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-[minmax(0,420px)_minmax(0,1fr)]" data-testid="staff-review-split">
      <Panel
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span>{selected.title}</span>
            <StatusPill tone={selected.status === 'active' ? 'success' : 'neutral'}>
              {selected.status === 'active' ? 'Active' : selected.status === 'archived' ? 'Archived' : 'Draft'}
            </StatusPill>
          </span>
        }
        headingLevel={2}
        actions={
          <DsInlineLink href={fixture ? '#editor' : `/office/dropship/${selected.id}`} testId="open-editor-link" className="text-ods-small">
            Open full editor →
          </DsInlineLink>
        }
        data-testid="staff-review-card"
      >
        <div className="grid gap-3">
          {selected.needs_review && selected.needs_review_reason ? (
            <InlineNotice tone="warning" role="status" testId="needs-review-banner">
              <b>Needs review:</b> {selected.needs_review_reason}
            </InlineNotice>
          ) : null}

          <DsFeedback msg={feedback} testId="quick-review-feedback" />

          <div className={`grid gap-3 rounded-ods-control bg-ods-canvas p-3 ${canSeeCosts ? 'ods-tablet:grid-cols-2' : ''}`}>
            <div>
              <div className="text-ods-label font-semibold text-ods-slate">Dropship model no.</div>
              <strong className="font-mono text-ods-body text-ods-navy">{selected.model_no}</strong>
              <div className="text-ods-small text-ods-slate">Generated on creation. Can&apos;t be edited or reused.</div>
            </div>
            {canSeeCosts ? (
              <div data-testid="drawer-sourcing-model">
                <div className="text-ods-label font-semibold text-ods-slate">Sourcing model no. (staff only)</div>
                <strong className="font-mono text-ods-body text-ods-navy">{selected.sourcing_sku || 'Own warehouse'}</strong>
                <div className="text-ods-small text-ods-slate">The link to Sourcing. Never shown to merchants or pushed to stores.</div>
              </div>
            ) : null}
          </div>

          <div className="grid gap-3 ods-tablet:grid-cols-2">
            <Field label="Customs code (HS)" id={`hs-${selected.id}`}>
              <Input
                disabled={!canEdit}
                value={hsCode}
                onChange={(e) => {
                  setHsCode(e.target.value);
                  if (e.target.value.trim() !== selected.hs_code) setHsVerified(false);
                }}
                placeholder="e.g. 6912.00"
                className="font-mono"
                data-testid="drawer-hs-input"
              />
            </Field>
            <Field label="Country of origin" id={`org-${selected.id}`}>
              <Select disabled={!canEdit} value={originCountry} onChange={(e) => setOriginCountry(e.target.value)} data-testid="drawer-origin-select">
                {ORIGIN_OPTIONS.map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </Select>
            </Field>
          </div>

          <Checkbox
            label="I checked this HS code against the tariff for this product"
            disabled={!canEdit || !hsCode.trim()}
            checked={hsVerified}
            onCheckedChange={setHsVerified}
            data-testid="drawer-hs-verified-checkbox"
          />

          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Restricted goods</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {[
                ['Battery', hasBattery, setHasBattery] as const,
                ['Liquid', hasLiquid, setHasLiquid] as const,
                ['Magnet', hasMagnet, setHasMagnet] as const,
                ['Powder', hasPowder, setHasPowder] as const,
              ].map(([label, checked, setter]) => (
                <Checkbox key={label} label={label} disabled={!canEdit} checked={checked} onCheckedChange={setter} />
              ))}
            </div>
          </fieldset>

          <Field label="Who can see it" id={`vis-${selected.id}`}>
            <Select disabled={!canEdit} value={visibleToOrgId} onChange={(e) => setVisibleToOrgId(e.target.value)} data-testid="drawer-visible-to-select">
              <option value="">All merchants with dropshipping</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>Only {o.name} (sourced on request)</option>
              ))}
            </Select>
          </Field>

          <div className="rounded-ods-control bg-ods-canvas p-3" data-testid="drawer-publish-checklist">
            <strong className="text-ods-body text-ods-navy">Ready to publish?</strong>
            <ul className="m-0 mt-2 list-none space-y-1.5 p-0 text-ods-small">
              {checklist.checks.map((c) => (
                <li key={c.key} className="flex flex-wrap items-center gap-2">
                  <StatusPill tone={!c.ok ? 'danger' : c.warn ? 'warning' : 'success'}>{!c.ok ? 'Missing' : c.warn ? 'Optional' : 'Done'}</StatusPill>
                  <span>{c.label}</span>
                </li>
              ))}
            </ul>

            {canEdit ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" loading={pending} onClick={() => handleSave(false)} data-testid="drawer-save-btn">
                  Save review
                </Button>
                <Button
                  size="sm"
                  loading={pending}
                  disabled={!checklist.ready}
                  disabledReason={!checklist.ready && checklist.blockers.length > 0 ? `Missing: ${checklist.blockers.join(' · ')}` : undefined}
                  onClick={() => handleSave(true)}
                  data-testid="drawer-publish-btn"
                >
                  Publish
                </Button>
                {!checklist.ready && checklist.blockers.length > 0 ? (
                  <span className="sr-only" data-testid="drawer-publish-reason">Missing: {checklist.blockers.join(' · ')}</span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </Panel>

      <Panel
        title="Routes and price split"
        description={`Merchants see product, processing, shipping, duties and landed cost.${canSeeCosts ? ' Cost and margin stay here.' : ''}`}
        headingLevel={2}
        bodyClassName="p-0"
        data-testid="staff-routes-split-card"
      >
        {selected.routesSplit.length === 0 ? (
          <p className="m-0 p-ods-pad-card text-ods-body text-ods-slate">No routes configured on this product yet.</p>
        ) : (
          <DsScrollRegion label="Routes and price split">
            <table className="ds-tbl min-w-[740px]">
              <thead>
                <tr>
                  <th scope="col">Country</th>
                  <th scope="col">Method</th>
                  <th scope="col" className="text-end">Product</th>
                  <th scope="col" className="text-end">Processing</th>
                  <th scope="col" className="text-end">Shipping</th>
                  <th scope="col" className="text-end">Duties and tax</th>
                  <th scope="col" className="text-end">Landed</th>
                  {canSeeCosts ? (
                    <>
                      <th scope="col" className="text-end">Our cost</th>
                      <th scope="col">Margin</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {selected.routesSplit.map((rt, idx) => (
                  <tr key={`${rt.country}-${rt.method}-${idx}`}>
                    <td className="font-medium text-ods-navy">{rt.country}</td>
                    <td className="capitalize">
                      {rt.method}
                      {rt.incoterm === 'DAP' ? <span className="ms-1.5"><StatusPill tone="neutral">DAP</StatusPill></span> : null}
                    </td>
                    <td className="num">{money(rt.product_cents, 'USD')}</td>
                    <td className="num">{rt.processing_cents != null ? money(rt.processing_cents, 'USD') : 'Not set'}</td>
                    <td className="num">
                      {rt.shipping_cents != null ? money(rt.shipping_cents, 'USD') : <StatusPill tone="warning">No rate set</StatusPill>}
                    </td>
                    <td className="num">
                      {rt.duties_status === 'dap' ? (
                        <span className="text-ods-small text-ods-slate">Duties paid by buyer</span>
                      ) : rt.duties_status === 'carrier' ? (
                        <span className="text-ods-small text-ods-slate">Handled by the carrier</span>
                      ) : rt.duties_cents != null ? (
                        money(rt.duties_cents, 'USD')
                      ) : (
                        <StatusPill tone="warning">Not known yet</StatusPill>
                      )}
                    </td>
                    <td className="num font-bold text-ods-navy">{rt.landed_cents != null ? money(rt.landed_cents, 'USD') : '—'}</td>
                    {canSeeCosts ? (
                      <>
                        <td className="num" data-testid="drawer-our-cost">
                          {rt.our_cost_cents != null ? money(rt.our_cost_cents, 'USD') : '—'}
                        </td>
                        <td data-testid="drawer-margin">
                          {rt.duties_status === 'missing' ? (
                            <StatusPill tone="warning">Can&apos;t calculate: duty missing</StatusPill>
                          ) : rt.shipping_cents == null ? (
                            <StatusPill tone="warning">No rate set</StatusPill>
                          ) : rt.margin_pct != null ? (
                            <StatusPill tone={rt.margin_below_min ? 'warning' : 'success'}>
                              {rt.margin_pct.toFixed(0)}%
                            </StatusPill>
                          ) : (
                            '—'
                          )}
                        </td>
                      </>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
        {canSeeCosts ? (
          <p className="m-0 border-t border-ods-line px-ods-pad-card py-2.5 text-ods-small text-ods-slate">
            Our cost includes the Sourcing purchase cost, internal pick-and-pack charge from 3PL, and carrier cost from the Shipping rate card. Duty and tax values come from the versioned rate table; unknown DDP values stay empty until staff fill them in.
          </p>
        ) : null}
      </Panel>
    </div>
  );
}

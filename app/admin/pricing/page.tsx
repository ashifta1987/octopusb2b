import { Suspense } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import { PRICING_SCREEN_LINKS } from '@/lib/pricing/metadata';
import type { PricingDepartmentSwitch, PricingReadinessCounts } from '@/lib/pricing/types';
import { Card, Notice, PageHeader, Stat } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';

export const metadata = { title: 'Pricing & Calculators' };

async function PricingHubContent() {
  const { caps } = await requirePricingStaff('view', '/admin/pricing');
  const sb = await createClient();

  const [countsRes, switchesRes] = await Promise.all([
    sb.rpc('pricing_readiness_counts', { p_department: null }),
    sb.rpc('pricing_list_department_switches'),
  ]);

  if (countsRes.error) throw new Error(`Could not load pricing readiness counts: ${countsRes.error.message}`);
  if (switchesRes.error) throw new Error(`Could not load department switches: ${switchesRes.error.message}`);

  const counts = countsRes.data as PricingReadinessCounts;
  const switches = (switchesRes.data ?? []) as PricingDepartmentSwitch[];
  const enabledDepts = switches.filter((s) => s.enabled).length;

  const governanceScreens = PRICING_SCREEN_LINKS.filter((s) => s.category === 'governance');
  const departmentScreens = PRICING_SCREEN_LINKS.filter((s) => s.category === 'department');
  const secondaryScreens = PRICING_SCREEN_LINKS.filter((s) => s.category === 'secondary');

  return (
    <div data-testid="pricing-hub-page">
      <PageHeader
        title="Pricing & Calculators"
        subtitle="Central pricing governance, live readiness registry, per-department launch controls, and department rate screens."
      />
      <PricingSubNav current="hub" />

      <div className="mb-6">
        <Notice tone="blue">
          <strong>Staff only — zero commercial rate values displayed on overview screens.</strong>{' '}
          Permissions: view {caps.canView ? 'yes' : 'no'} · propose {caps.canPropose ? 'yes' : 'no'} · approve{' '}
          {caps.canApprove ? 'yes' : 'no'} · publish {caps.canPublish ? 'yes' : 'no'} · export{' '}
          {caps.canExport ? 'yes' : 'no'}.
        </Notice>
      </div>

      {/* Live Snapshot KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 mb-7" data-testid="pricing-hub-kpis">
        <Stat label="Registry items" value={counts.total_items} hint="Metadata coverage rows" />
        <Stat label="Configured" value={counts.configured} hint="Active / > 0" hintTone="ok" />
        <Stat label="UNSET (NULL)" value={counts.unconfigured} hint="Routes to quote required" hintTone="warn" />
        <Stat label="Explicitly FREE (0)" value={counts.explicitly_free} hint="Stored 0" hintTone="ok" />
        <Stat
          label="Launch blockers"
          value={counts.commercial_launch_blockers}
          hint="Review in readiness"
          hintTone={counts.commercial_launch_blockers > 0 ? 'warn' : 'ok'}
        />
        <Stat
          label="Departments ON"
          value={`${enabledDepts} / ${switches.length}`}
          hint="Auto-debit & live billing OFF"
        />
      </div>

      {/* Pricing v2 Governance Screens */}
      <Card title="Pricing v2 Governance &amp; Readiness" className="mb-6">
        <div className="px-6 pb-6 grid gap-4 md:grid-cols-3" data-testid="pricing-hub-governance-links">
          {governanceScreens.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className="card card-lift p-5 no-underline flex flex-col justify-between gap-2 hover:border-coral"
            >
              <div>
                <div className="font-bold text-base text-ink">{item.label}</div>
                <p className="mt-1 text-sm text-muted leading-snug">{item.description}</p>
              </div>
              <span className="text-xs font-bold text-coral-text">Open {item.label} →</span>
            </Link>
          ))}
        </div>
      </Card>

      {/* Primary Department Rate & Payment Screens */}
      <Card title="Department Rate &amp; Payment Screens" className="mb-6">
        <p className="px-6 -mt-1 pb-3 text-sm text-muted">
          Existing department configuration screens preserved at their canonical paths. Individual screen permissions still apply.
        </p>
        <div className="px-6 pb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="pricing-hub-dept-links">
          {departmentScreens.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className="card card-lift p-4 no-underline flex flex-col justify-between gap-2 hover:border-coral"
            >
              <div>
                <div className="font-bold text-[15px] text-ink">{item.label}</div>
                <div className="mono text-[11px] text-muted mt-0.5">{item.href}</div>
                <p className="mt-1.5 text-xs text-muted leading-snug">{item.description}</p>
              </div>
              <span className="text-xs font-bold text-coral-text">Open screen →</span>
            </Link>
          ))}
        </div>
      </Card>

      {/* Additional Related Commercial Screens */}
      <Card title="Additional Commercial &amp; Billing Controls">
        <div className="px-6 pb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {secondaryScreens.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className="rounded-[12px] border border-line bg-pearl p-4 no-underline hover:border-coral flex flex-col justify-between gap-1.5"
            >
              <div>
                <div className="font-semibold text-sm text-ink">{item.label}</div>
                <p className="mt-0.5 text-xs text-muted">{item.description}</p>
              </div>
              <span className="mono text-[11px] font-semibold text-coral-text">{item.href} →</span>
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}

export default function PricingHubPage() {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Pricing &amp; Calculators…</div>}>
      <PricingHubContent />
    </Suspense>
  );
}

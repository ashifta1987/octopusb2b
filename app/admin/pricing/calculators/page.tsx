import { Suspense } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import { CALCULATOR_LIST } from '@/lib/pricing/calculators';
import type { PricingDepartmentSwitch } from '@/lib/pricing/types';
import { Card, Notice, PageHeader, StatusBadge } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';

export const metadata = { title: 'Pricing Calculators (A–L)' };

async function CalculatorsDirectoryContent() {
  await requirePricingStaff('view', '/admin/pricing/calculators');
  const sb = await createClient();
  const { data, error } = await sb.rpc('pricing_list_department_switches');
  if (error) throw new Error(`Could not load department switches: ${error.message}`);

  const switches = (data ?? []) as PricingDepartmentSwitch[];
  const switchByDept = new Map(switches.map((s) => [s.department, s]));

  return (
    <div data-testid="staff-calculators-directory">
      <PageHeader
        title="Pricing Calculators (A–L)"
        subtitle="Authoritative PostgreSQL calculator directory for staff simulation, verification, and quote freezing."
      />
      <PricingSubNav current="calculators" />

      <div className="mb-6">
        <Notice tone="blue">
          <strong>Staff view always active:</strong> Staff can inspect line breakdowns and rate statuses (including{' '}
          <span className="mono">UNSET / QUOTE_REQUIRED</span>) even when customer department launch switches are OFF.
        </Notice>
      </div>

      <Card title="Calculator Directory (A–L)">
        <div className="px-6 pb-6">
          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full border-collapse text-sm" data-testid="staff-calculators-table">
              <thead>
                <tr>
                  <th scope="col" className="th">Code</th>
                  <th scope="col" className="th">Calculator</th>
                  <th scope="col" className="th">Audience</th>
                  <th scope="col" className="th">Department</th>
                  <th scope="col" className="th">Launch switch</th>
                  <th scope="col" className="th">Status</th>
                  <th scope="col" className="th text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {CALCULATOR_LIST.map((calc) => {
                  const sw = switchByDept.get(calc.department);
                  const swOn = Boolean(sw?.enabled && sw?.published);
                  const audienceLabel =
                    calc.audience === 'staff'
                      ? 'Staff only'
                      : calc.audience === 'both'
                        ? 'Customer & Staff'
                        : 'Customer';

                  return (
                    <tr key={calc.code} data-testid={`staff-calc-row-${calc.code}`}>
                      <td className="td">
                        <span className="mono inline-flex rounded bg-ink px-2 py-0.5 text-xs font-bold text-white">
                          {calc.code}
                        </span>
                      </td>
                      <td className="td">
                        <div className="font-bold text-ink">{calc.title}</div>
                        <div className="text-xs text-muted mt-0.5">{calc.description}</div>
                        <div className="mono text-[11px] text-muted mt-0.5">{calc.rpcName}</div>
                      </td>
                      <td className="td">
                        <StatusBadge
                          status={calc.audience === 'staff' ? 'failed' : 'active'}
                          label={audienceLabel}
                          tone={calc.audience === 'staff' ? 'amber' : 'blue'}
                        />
                      </td>
                      <td className="td mono font-semibold text-ink">{calc.department}</td>
                      <td className="td">
                        <StatusBadge
                          status={swOn ? 'active' : 'off'}
                          label={swOn ? 'ON' : 'OFF'}
                          tone={swOn ? 'green' : 'gray'}
                        />
                      </td>
                      <td className="td">
                        <StatusBadge
                          status={calc.buildStatus === 'built' ? 'active' : 'pending'}
                          label={calc.buildStatus === 'built' ? 'Built' : 'G–L pending'}
                          tone={calc.buildStatus === 'built' ? 'green' : 'amber'}
                        />
                      </td>
                      <td className="td text-right">
                        <Link
                          href={`/admin/pricing/calculators/${calc.code}`}
                          data-testid={`staff-calc-open-${calc.code}`}
                          className="btn btn-primary btn-sm"
                        >
                          {calc.buildStatus === 'built' ? 'Open calculator' : 'View spec'}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <ul className="md:hidden list-none m-0 p-0 grid gap-3">
            {CALCULATOR_LIST.map((calc) => {
              const sw = switchByDept.get(calc.department);
              const swOn = Boolean(sw?.enabled && sw?.published);
              const audienceLabel =
                calc.audience === 'staff'
                  ? 'Staff only'
                  : calc.audience === 'both'
                    ? 'Customer & Staff'
                    : 'Customer';

              return (
                <li
                  key={calc.code}
                  data-testid={`staff-calc-card-${calc.code}`}
                  className="rounded-[12px] border border-line bg-pearl/50 p-4 flex flex-col gap-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="mono rounded bg-ink px-2 py-0.5 text-xs font-bold text-white">
                        {calc.code}
                      </span>
                      <span className="mono text-xs font-semibold text-ink">{calc.department}</span>
                    </div>
                    <StatusBadge
                      status={calc.buildStatus === 'built' ? 'active' : 'pending'}
                      label={calc.buildStatus === 'built' ? 'Built' : 'G–L pending'}
                      tone={calc.buildStatus === 'built' ? 'green' : 'amber'}
                    />
                  </div>
                  <div className="font-bold text-ink">{calc.title}</div>
                  <p className="m-0 text-xs text-muted">{calc.description}</p>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <StatusBadge
                      status={calc.audience === 'staff' ? 'failed' : 'active'}
                      label={audienceLabel}
                      tone={calc.audience === 'staff' ? 'amber' : 'blue'}
                    />
                    <StatusBadge
                      status={swOn ? 'active' : 'off'}
                      label={`Switch: ${swOn ? 'ON' : 'OFF'}`}
                      tone={swOn ? 'green' : 'gray'}
                    />
                  </div>
                  <Link
                    href={`/admin/pricing/calculators/${calc.code}`}
                    className="btn btn-primary btn-sm w-full mt-1"
                  >
                    {calc.buildStatus === 'built' ? 'Open calculator' : 'View spec'}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </Card>
    </div>
  );
}

export default function StaffCalculatorsDirectoryPage() {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Calculators (A–L)…</div>}>
      <CalculatorsDirectoryContent />
    </Suspense>
  );
}

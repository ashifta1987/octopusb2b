import { Suspense } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import {
  GOVERNED_RATE_TABLE_SCHEMAS,
  RATE_DEPARTMENT_CODES,
  RATE_DEPARTMENT_INFO,
  getRateTablesForDepartment,
} from '@/lib/pricing/rate-forms';
import { Card, Notice, PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';

export const metadata = { title: 'Department Rate Forms' };

async function RatesIndexContent() {
  await requirePricingStaff('view', '/admin/pricing/rates');
  const sb = await createClient();
  const { data: tablesData, error } = await sb
    .from('pricing_governed_tables')
    .select('table_name')
    .order('table_name');
  if (error) throw new Error(`Could not load governed tables: ${error.message}`);

  const registered = new Set((tablesData ?? []).map((r) => String(r.table_name)));
  const totalRateTables = Object.keys(GOVERNED_RATE_TABLE_SCHEMAS).filter((t) => registered.has(t)).length;

  return (
    <div data-testid="pricing-rates-index-page">
      <PageHeader
        title="Department Typed Rate Forms"
        subtitle="Schema-driven typed rate editors, unit/status badges, bulk draft import, and tier brackets across all 26 governed rate tables."
      />
      <PricingSubNav current="rates" />
      <div className="mb-6">
        <Notice tone="blue">
          <strong>{totalRateTables} governed rate tables</strong> mapped by department (plus <code className="mono">operating_expenses</code> under Profitability &amp; OpEx). Every draft starts empty (<code className="mono">UNSET / NULL</code>).
        </Notice>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {RATE_DEPARTMENT_CODES.map((code) => {
          const info = RATE_DEPARTMENT_INFO[code];
          const tbls = getRateTablesForDepartment(code);
          return (
            <Card key={code} title={`${code} · ${info.name}`} className="flex flex-col justify-between">
              <div className="px-6 pb-6 flex flex-col justify-between gap-4 flex-1">
                <div>
                  <p className="text-xs text-muted m-0">{info.description}</p>
                  <ul className="mt-3 mb-0 pl-4 text-xs mono text-ink flex flex-col gap-1">
                    {tbls.map((t) => (
                      <li key={t.tableName}>
                        <Link href={`/admin/pricing/rates/${code}?table=${encodeURIComponent(t.tableName)}`} className="hover:underline">
                          {t.tableName}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
                <Link
                  href={`/admin/pricing/rates/${code}`}
                  className="btn btn-primary btn-sm self-start"
                  data-testid={`rates-open-dept-${code}`}
                >
                  Open {code} rate forms ({tbls.length}) →
                </Link>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

export default function PricingRatesIndexPage() {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Department Rate Forms…</div>}>
      <RatesIndexContent />
    </Suspense>
  );
}

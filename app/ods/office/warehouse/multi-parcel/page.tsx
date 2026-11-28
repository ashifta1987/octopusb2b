// ODS T9 · Warehouse OS Multi-parcel packing route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signEvidence } from '@/lib/warehouse-evidence';
import type { MultiParcel, MultiQueueRow } from '@/lib/warehouse-w3b';
import { InlineNotice, WhOdsHeader } from '../_components/wh-header-ods';
import { WhPanel } from '../_components/wh-ods';
import { MultiParcelScreen } from '../_components/multi-parcel-screen';

export const metadata = { title: 'Multi-parcel packing · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/multi-parcel');
  const sp = await searchParams;
  const sb = await createClient();
  const q = await sb.rpc('wh_multi_parcel_queue', { p_warehouse: access.current?.code ?? null });
  if (q.error) throw new Error(`Could not load orders to pack: ${q.error.message}`);
  const queue = (q.data ?? []) as MultiQueueRow[];
  const ref = (sp.order ?? '').trim().toUpperCase();
  let detail: MultiParcel | null = null;
  let missing = false;
  if (/^WO-\d{6,}$/.test(ref)) {
    const r = await sb.rpc('wh_multi_parcel', { p_ref: ref });
    if (r.error) missing = true;
    else {
      detail = r.data as MultiParcel;
      const urls = await signEvidence(sb, detail.parcels.flatMap((p) => p.evidence.map((e) => e.path)));
      detail.parcels = detail.parcels.map((p) => ({
        ...p,
        evidence: p.evidence.map((e) => ({ ...e, url: urls.get(e.path) ?? null })),
      }));
    }
  }

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-multi-page">
      <WhOdsHeader
        access={access}
        title="Multi-parcel packing"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · split an order into parcels: items, box, photos and weight per parcel.`}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[280px_1fr]">
        <WhPanel title="Ready to pack" testId="wh-multi-queue">
          {queue.length === 0 ? (
            <p className="m-0 text-ods-small text-ods-slate">Nothing to pack. Orders appear once they are fully picked.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {queue.map((o) => {
                const active = detail?.order.code === o.code;
                return (
                  <li key={o.id}>
                    <a
                      href={`/office/warehouse/multi-parcel?order=${o.code}`}
                      aria-current={active ? 'page' : undefined}
                      data-testid={`wh-multi-open-${o.code}`}
                      className={`block min-h-[44px] rounded-ods-card border p-3 text-ods-navy no-underline transition-colors ${
                        active ? 'border-ods-blue bg-ods-blue-tint' : 'border-ods-line bg-ods-surface hover:bg-ods-canvas'
                      }`}
                    >
                      <span className="font-mono font-semibold">{o.code}</span>{' '}
                      <span className="text-ods-small text-ods-slate">
                        · {o.picked} unit(s){o.parcels ? ` · ${o.parcels} parcel(s)` : ''}{o.has_dangerous_goods ? ' · DG' : ''}
                      </span>
                      <span className="block text-ods-small text-ods-slate">{o.owner}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </WhPanel>

        {detail ? (
          <MultiParcelScreen d={detail} />
        ) : missing ? (
          <InlineNotice tone="warning" role="status" testId="wh-multi-missing">
            <strong className="text-ods-navy">We couldn’t find order {ref}.</strong> Check the number, or choose an order from the list.
          </InlineNotice>
        ) : (
          <div data-testid="wh-multi-none">
            <WhPanel>
              <EmptyState
                title="Choose an order"
                description="Pick an order from the list. A one-box order is quicker at the packing station."
                headingLevel={2}
              />
            </WhPanel>
          </div>
        )}
      </div>
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ order?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

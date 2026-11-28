'use client';
// Client fixture shell for ODS T9 Batch 6 Part B (Warehouse OS: overview, comfortable floor, operations). Zero Part A imports.
import { useState } from 'react';
import { OfficeFrame } from '@/app/ods/office/_components/office-frame';
import { SalesPageHead } from '@/app/ods/office/_components/sales-bits';
import { BinsScreen } from '@/app/ods/office/warehouse/_components/bins-screen';
import { CarriersScreen } from '@/app/ods/office/warehouse/_components/carriers-screen';
import { ClientsScreen } from '@/app/ods/office/warehouse/_components/clients-screen';
import { CountsScreen } from '@/app/ods/office/warehouse/_components/counts-screen';
import { WarehouseDashboardView } from '@/app/ods/office/warehouse/_components/dashboard-view';
import { DispatchScreen } from '@/app/ods/office/warehouse/_components/dispatch-screen';
import { DockScreen } from '@/app/ods/office/warehouse/_components/dock-screen';
import { EvidenceDetailView, EvidenceListView } from '@/app/ods/office/warehouse/_components/evidence-views';
import { ExceptionsScreen } from '@/app/ods/office/warehouse/_components/exceptions-screen';
import { InboundScreen } from '@/app/ods/office/warehouse/_components/inbound-screen';
import { InvoicesScreen } from '@/app/ods/office/warehouse/_components/invoices-screen';
import { LabelsScreen } from '@/app/ods/office/warehouse/_components/labels-screen';
import { LocationsScreen } from '@/app/ods/office/warehouse/_components/locations-screen';
import { MaterialsScreen } from '@/app/ods/office/warehouse/_components/materials-screen';
import { MultiParcelScreen } from '@/app/ods/office/warehouse/_components/multi-parcel-screen';
import { OrderDetailScreen } from '@/app/ods/office/warehouse/_components/order-detail-screen';
import { OrdersScreen } from '@/app/ods/office/warehouse/_components/orders-screen';
import { PackScreen } from '@/app/ods/office/warehouse/_components/pack-screen';
import { PickScreen } from '@/app/ods/office/warehouse/_components/pick-screen';
import { PutawayScreen } from '@/app/ods/office/warehouse/_components/putaway-screen';
import { RatesScreen } from '@/app/ods/office/warehouse/_components/rates-screen';
import { ReceiveScreen } from '@/app/ods/office/warehouse/_components/receive-screen';
import { WarehouseReportsView } from '@/app/ods/office/warehouse/_components/reports-view';
import { ReturnsScreen } from '@/app/ods/office/warehouse/_components/returns-screen';
import { ScaleScreen } from '@/app/ods/office/warehouse/_components/scale-screen';
import { TransfersScreen } from '@/app/ods/office/warehouse/_components/transfers-screen';
import { UsersScreen } from '@/app/ods/office/warehouse/_components/users-screen';
import type { ExceptionsBoard } from '@/lib/warehouse-w3b';
import type { ReturnsBoard } from '@/lib/warehouse-w5';
import { FixtureStates } from './_office-screen-frame';
import { SAMPLE_NOTIFICATIONS, SAMPLE_OFFICE, SAMPLE_RECORDS, SAMPLE_TABS } from './office-frame/sample-data';
import {
  SAMPLE_APPLICATIONS,
  SAMPLE_ASNS,
  SAMPLE_ASN_DETAIL,
  SAMPLE_BINS,
  SAMPLE_CAPABILITIES,
  SAMPLE_CARRIERS_BOARD,
  SAMPLE_CLIENTS,
  SAMPLE_COUNTS_BOARD,
  SAMPLE_DASH,
  SAMPLE_DISPATCH_BOARD,
  SAMPLE_DOCK_BOARD,
  SAMPLE_EVIDENCE_BOARD,
  SAMPLE_EXCEPTIONS_BOARD,
  SAMPLE_INVOICE_BOARD,
  SAMPLE_INVOICE_PREVIEW,
  SAMPLE_LABEL_BOARD,
  SAMPLE_LOCATIONS,
  SAMPLE_MATERIALS,
  SAMPLE_MULTI_PARCEL,
  SAMPLE_MULTI_QUEUE,
  SAMPLE_ORDERS_BOARD,
  SAMPLE_ORDER_DETAIL,
  SAMPLE_PACK_BOARD,
  SAMPLE_PACK_DETAIL,
  SAMPLE_PACK_EXTRAS,
  SAMPLE_PICK_BOARD,
  SAMPLE_PICK_DETAIL,
  SAMPLE_PUTAWAY_BOARD,
  SAMPLE_REPORT,
  SAMPLE_RETENTION,
  SAMPLE_RETURNS_BOARD,
  SAMPLE_SCALE_STATION,
  SAMPLE_STAFF_ROWS,
  SAMPLE_TRANSFERS,
  SAMPLE_WAREHOUSES,
  SAMPLE_WH_RATES,
  WH_CITIES,
  WH_FLOOR_SCREENS,
  WH_NAMES,
  WH_OPS_SCREENS,
  WH_OVERVIEW_SCREENS,
  WH_PERMS,
  WH_SAMPLE_ROLES,
  WH_USER,
  type WhRole,
} from './_office-wh-sample';

async function sampleSearch(q: string) {
  const t = q.trim().toLowerCase();
  return { items: SAMPLE_RECORDS.filter((r) => !t || `${r.label} ${r.description ?? ''}`.toLowerCase().includes(t)) };
}

function WhFixtureShell({
  pathname,
  role,
  base,
  screens,
  screen,
  empty,
  comfortable = false,
  children,
}: {
  pathname: string;
  role: WhRole;
  base: string;
  screens: readonly (readonly [string, string, string])[];
  screen: string;
  empty: boolean;
  comfortable?: boolean;
  children: React.ReactNode;
}) {
  const perms = WH_PERMS[role];
  const frameData = {
    ...SAMPLE_OFFICE,
    perms,
    user: { ...SAMPLE_OFFICE.user, name: WH_USER[role].name, role: WH_USER[role].role },
  };
  const links = [
    ...screens.map(([id, text]) => ({ href: `${base}?screen=${id}&role=${role}`, text, current: id === screen && !empty })),
    ...WH_SAMPLE_ROLES.map(([r, text]) => ({ href: `${base}?screen=${screen}&role=${r}`, text: `Role: ${text}`, current: r === role && !empty })),
    { href: `${base}?screen=${screen}&role=${role}&state=empty`, text: 'Empty state', current: empty },
  ];

  const inner = (
    <div className="grid min-w-0 gap-4">
      <FixtureStates label="Warehouse OS fixture states (sample data)" links={links} />
      {children}
    </div>
  );

  return (
    <OfficeFrame
      data={frameData}
      search={sampleSearch}
      fixture={{
        pathname,
        tabs: SAMPLE_TABS.slice(0, 3),
        activeId: 'dashboard',
        notifications: SAMPLE_NOTIFICATIONS,
        storageKey: `ods.office.fixture.t9.wh.${screen}.${role}`,
      }}
    >
      {comfortable ? (
        <div data-density="comfortable" data-testid="ods-comfortable-area">
          {inner}
        </div>
      ) : (
        inner
      )}
    </OfficeFrame>
  );
}

export function WhOverviewFixture({ screen, role, empty = false }: {
  screen: (typeof WH_OVERVIEW_SCREENS)[number][0];
  role: WhRole;
  empty?: boolean;
}) {
  const base = '/dev/ui/screens/office-warehouse-overview';
  const pathname = WH_OVERVIEW_SCREENS.find(([s]) => s === screen)?.[2] ?? '/office/warehouse';

  return (
    <WhFixtureShell base={base} screens={WH_OVERVIEW_SCREENS} screen={screen} role={role} empty={empty} pathname={pathname}>
      {screen === 'dashboard' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-dashboard">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS' }, { label: 'Dashboard' }]} title="Dashboard" subtitle="Foshan Hub · the day at a glance" />
          <WarehouseDashboardView accessLabel="Foshan Hub" dash={SAMPLE_DASH} yunMode="Sandbox" />
        </div>
      ) : null}

      {screen === 'orders' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-orders-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: `${base}?screen=dashboard` }, { label: 'Orders' }]} title="Orders" subtitle="Foshan Hub · client orders and Octopus Dropship orders" />
          <OrdersScreen
            board={empty ? { orders: [], counts: {}, can_import: role !== 'viewer', dropship_ready: [] } : { ...SAMPLE_ORDERS_BOARD, can_import: role !== 'viewer' }}
          />
        </div>
      ) : null}

      {screen === 'order-detail' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-order-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: `${base}?screen=dashboard` }, { label: 'Orders', href: `${base}?screen=orders` }, { label: 'WO-000184' }]} title="Order WO-000184" subtitle="Anna Home Trading · Foshan Hub" />
          <OrderDetailScreen detail={{ ...SAMPLE_ORDER_DETAIL, can_pick: role !== 'viewer', can_pack: role !== 'viewer', can_resolve: role !== 'viewer', can_unlock: role === 'admin' }} />
        </div>
      ) : null}

      {screen === 'evidence' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-evidence-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: `${base}?screen=dashboard` }, { label: 'Evidence' }]} title="Evidence" subtitle="Foshan Hub · contents, sealed and scale photos, scan log and weights" />
          <EvidenceListView board={empty ? { ...SAMPLE_EVIDENCE_BOARD, orders: [] } : SAMPLE_EVIDENCE_BOARD} q="" />
        </div>
      ) : null}

      {screen === 'evidence-detail' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-evidence-detail">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: `${base}?screen=dashboard` }, { label: 'Evidence', href: `${base}?screen=evidence` }, { label: 'WO-000184' }]} title="Evidence WO-000184" subtitle="Anna Home Trading · DSO-000412" />
          <EvidenceDetailView detail={SAMPLE_ORDER_DETAIL} />
        </div>
      ) : null}

      {screen === 'reports' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-reports-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: `${base}?screen=dashboard` }, { label: 'Reports' }]} title="Reports" subtitle="Foshan Hub · orders shipped, handoff and dock-to-shelf times, exceptions" />
          <WarehouseReportsView
            basePath={`${base}?screen=reports&role=${role}`}
            report={empty ? { ...SAMPLE_REPORT, rows: [], totals: { ...SAMPLE_REPORT.totals, orders_shipped: 0, units_shipped: 0 } } : SAMPLE_REPORT}
            retention={SAMPLE_RETENTION.map((r) => ({ ...r, can_edit: role === 'admin' }))}
            badPeriod={false}
            from="2026-11-01"
            to="2026-11-27"
            org={null}
          />
        </div>
      ) : null}
    </WhFixtureShell>
  );
}

export function WhFloorFixture({ screen, role, empty = false }: {
  screen: (typeof WH_FLOOR_SCREENS)[number][0];
  role: WhRole;
  empty?: boolean;
}) {
  const base = '/dev/ui/screens/office-warehouse-floor';
  const pathname = WH_FLOOR_SCREENS.find(([s]) => s === screen)?.[2] ?? '/office/warehouse/pick';
  const canEdit = role !== 'viewer';

  return (
    <WhFixtureShell base={base} screens={WH_FLOOR_SCREENS} screen={screen} role={role} empty={empty} pathname={pathname} comfortable>
      {screen === 'pick' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-pick-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Picking' }]} title="Picking" subtitle="Foshan Hub · scan the bin, then the product. Oldest lot first." />
          <PickScreen board={empty ? { can_pick: [], orders: [] } : SAMPLE_PICK_BOARD} detail={empty ? null : { ...SAMPLE_PICK_DETAIL, can_pick: canEdit }} />
        </div>
      ) : null}

      {screen === 'pack' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-pack-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Packing station' }]} title="Packing station" subtitle="Foshan Hub · scan every item, choose the box, take the photos, weigh, close." />
          <PackScreen
            board={empty ? { ...SAMPLE_PACK_BOARD, queue: [] } : SAMPLE_PACK_BOARD}
            detail={empty ? null : { ...SAMPLE_PACK_DETAIL, can_pack: canEdit }}
            extras={empty ? null : SAMPLE_PACK_EXTRAS}
          />
        </div>
      ) : null}

      {screen === 'multi-parcel' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-multi-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Multi-parcel packing' }]} title="Multi-parcel packing" subtitle="Foshan Hub · split an order into parcels: items, box, photos and weight per parcel." />
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[280px_1fr]">
            <div className="rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card" data-testid="wh-multi-queue">
              <div className="text-ods-h2 font-bold text-ods-navy">Ready to pack ({empty ? 0 : SAMPLE_MULTI_QUEUE.length})</div>
              {!empty ? <div className="mt-2 font-mono font-semibold text-ods-navy">WO-000184 · Anna Home Trading</div> : null}
            </div>
            <MultiParcelScreen d={{ ...SAMPLE_MULTI_PARCEL, can_pack: canEdit }} />
          </div>
        </div>
      ) : null}

      {screen === 'putaway' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-putaway-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Putaway and pallets' }]} title="Putaway and pallets" subtitle="Foshan Hub · put released lots into a rack, row and bin." />
          <PutawayScreen
            board={empty ? { ...SAMPLE_PUTAWAY_BOARD, unplaced: [], pallets: [], recent: [] } : { ...SAMPLE_PUTAWAY_BOARD, can_putaway: canEdit ? ['FS-01'] : [] }}
            warehouseNames={WH_NAMES}
            current="FS-01"
          />
        </div>
      ) : null}

      {screen === 'bins' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-bins-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Bins' }]} title="Bins" subtitle="Foshan Hub · rack-row-bin locations" />
          <BinsScreen rows={empty ? [] : SAMPLE_BINS} manageable={canEdit ? [{ code: 'FS-01', name: 'Foshan Hub' }] : []} warehouseNames={WH_NAMES} />
        </div>
      ) : null}

      {screen === 'receive' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-receive-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Receive ASN-0042' }]} title="Receive ASN-0042" subtitle="Anna Home Trading · Foshan Hub. Count every line." />
          <ReceiveScreen detail={{ ...SAMPLE_ASN_DETAIL, can_receive: canEdit }} />
        </div>
      ) : null}

      {screen === 'dock' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-dock-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Dock appointments' }]} title="Dock appointments" subtitle="Foshan Hub · Booked → Arrived → Unloading → Done." />
          <DockScreen
            board={empty ? { ...SAMPLE_DOCK_BOARD, slots: [] } : SAMPLE_DOCK_BOARD}
            bookable={canEdit ? [{ code: 'FS-01', name: 'Foshan Hub' }] : []}
            warehouseNames={WH_NAMES}
          />
        </div>
      ) : null}

      {screen === 'counts' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-counts-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Counts and lots' }]} title="Counts and lots" subtitle="Foshan Hub · recounts, blocked lots, serial scanning" />
          <CountsScreen board={empty ? { me: 'sample-admin', recount: [], blocked: [], lots: [] } : SAMPLE_COUNTS_BOARD} />
        </div>
      ) : null}

      {screen === 'scale' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-scale-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Scale check' }]} title="Scale check" subtitle="Foshan Hub · weigh a reference weight on each bench." />
          <ScaleScreen station={{ ...SAMPLE_SCALE_STATION, can_manage: role === 'admin', can_check: canEdit }} />
        </div>
      ) : null}
    </WhFixtureShell>
  );
}

export function WhOpsFixture({ screen, role, empty = false }: {
  screen: (typeof WH_OPS_SCREENS)[number][0];
  role: WhRole;
  empty?: boolean;
}) {
  const base = '/dev/ui/screens/office-warehouse-ops';
  const pathname = WH_OPS_SCREENS.find(([s]) => s === screen)?.[2] ?? '/office/warehouse/dispatch';
  const canEdit = role !== 'viewer';

  const [exceptionsBoard, setExceptionsBoard] = useState<ExceptionsBoard>(
    empty ? { counts: {}, can_raise: [], people: [], exceptions: [] } : SAMPLE_EXCEPTIONS_BOARD,
  );
  const [returnsBoard, setReturnsBoard] = useState<ReturnsBoard>(
    empty ? { ...SAMPLE_RETURNS_BOARD, counts: { received: 0, inspected: 0, decided: 0, overdue: 0 }, returns: [] } : SAMPLE_RETURNS_BOARD,
  );

  return (
    <WhFixtureShell base={base} screens={WH_OPS_SCREENS} screen={screen} role={role} empty={empty} pathname={pathname}>
      {screen === 'dispatch' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-dispatch-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Dispatch and freight' }]} title="Dispatch and freight" subtitle="Foshan Hub · label packed parcels, label check, hand over, freight pallets" />
          <DispatchScreen
            board={
              empty
                ? { ...SAMPLE_DISPATCH_BOARD, orders: [], ready: [], dispatches: [], scans: [] }
                : { ...SAMPLE_DISPATCH_BOARD, can_dispatch: canEdit ? ['FS-01'] : [], can_void: role === 'admin' ? ['FS-01'] : [] }
            }
            labelUrls={{}}
            warehouseNames={WH_NAMES}
            cities={WH_CITIES}
          />
        </div>
      ) : null}

      {screen === 'labels' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-labels-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Label centre' }]} title="Label centre" subtitle="Foshan Hub · every print and reprint is logged." />
          <LabelsScreen
            board={empty ? { ...SAMPLE_LABEL_BOARD, bins: [], pallets: [], prints: [] } : SAMPLE_LABEL_BOARD}
            initialKind="bin"
            initialRef="A-01-03"
            current="FS-01"
            warehouseNames={WH_NAMES}
            parcelLabels={[]}
            parcelUrls={{}}
          />
        </div>
      ) : null}

      {screen === 'inbound' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-inbound-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Inbound' }]} title="Inbound" subtitle="Foshan Hub · stock notices from clients and Octopus." />
          <InboundScreen asns={empty ? [] : SAMPLE_ASNS} warehouseNames={WH_NAMES} />
        </div>
      ) : null}

      {screen === 'materials' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-materials-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Materials' }]} title="Materials" subtitle="Foshan Hub · boxes, mailers, tape and marks as stock." />
          <MaterialsScreen
            station={
              empty
                ? { ...SAMPLE_MATERIALS, materials: [] }
                : { ...SAMPLE_MATERIALS, can_manage: role === 'admin', can_receive: canEdit, can_count: canEdit, can_price: role === 'admin' }
            }
          />
        </div>
      ) : null}

      {screen === 'transfers' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-transfers-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Transfers' }]} title="Transfers" subtitle="Foshan Hub · inter-warehouse transfers" />
          <TransfersScreen board={empty ? { ...SAMPLE_TRANSFERS, transfers: [] } : SAMPLE_TRANSFERS} current="FS-01" warehouseNames={WH_NAMES} />
        </div>
      ) : null}

      {screen === 'carriers' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-carriers-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Carriers and rules' }]} title="Carriers and rules" subtitle="Foshan Hub · YunExpress and 4PX service routing" />
          <CarriersScreen board={SAMPLE_CARRIERS_BOARD} credentials={{ 'acc-1': true }} />
        </div>
      ) : null}

      {screen === 'clients' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-clients-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Clients and applications' }]} title="Clients and applications" subtitle="Review new applications and manage active clients." />
          <ClientsScreen
            apps={empty ? [] : SAMPLE_APPLICATIONS}
            clients={empty ? [] : SAMPLE_CLIENTS}
            plans={[{ code: 'standard', name: 'Standard' }]}
            canManage={role === 'admin'}
            warehouseNames={WH_NAMES}
          />
        </div>
      ) : null}

      {screen === 'rates' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-rates-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Rates and quotes' }]} title="Rates and quotes" subtitle="What clients pay, by plan and warehouse." />
          <RatesScreen
            versions={empty ? [] : SAMPLE_WH_RATES}
            plans={[{ code: 'standard', name: 'Standard', description: null }]}
            warehouses={[{ code: 'FS-01', name: 'Foshan Hub' }]}
            canPropose={canEdit}
            isAdmin={role === 'admin'}
            me="sample-admin"
          />
        </div>
      ) : null}

      {screen === 'invoices' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-invoices-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Client invoices' }]} title="Client invoices" subtitle="October 2026 · one invoice per client and month" />
          <InvoicesScreen
            basePath={`${base}?screen=invoices&role=${role}`}
            board={empty ? { ...SAMPLE_INVOICE_BOARD, clients: [] } : SAMPLE_INVOICE_BOARD}
            preview={empty ? null : SAMPLE_INVOICE_PREVIEW}
            previewError={null}
            month="2026-10-01"
            canIssue={role === 'admin'}
          />
        </div>
      ) : null}

      {screen === 'exceptions' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-exceptions-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Exceptions' }]} title="Exceptions" subtitle="Foshan Hub · weight, receiving, label, stock and carrier problems." />
          <ExceptionsScreen
            basePath={`${base}?screen=exceptions&role=${role}`}
            board={exceptionsBoard}
            status="open"
            kind={null}
            onResolve={async ({ exceptionId, resolution }) => {
              setExceptionsBoard((prev) => ({
                ...prev,
                counts: {},
                exceptions: prev.exceptions.filter((x) => x.id !== exceptionId),
              }));
              return { ok: true, message: `EXC-0031 resolved (sample): ${resolution}` };
            }}
          />
        </div>
      ) : null}

      {screen === 'returns' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-returns-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Returns' }]} title="Returns" subtitle="Foshan Hub · register, grade and carry out client return decisions." />
          <ReturnsScreen
            basePath={`${base}?screen=returns&role=${role}`}
            board={returnsBoard}
            status="open"
            focus=""
            onComplete={async (returnId) => {
              setReturnsBoard((prev) => ({
                ...prev,
                counts: { received: 0, inspected: 0, decided: 0, overdue: 0 },
                returns: prev.returns.filter((x) => x.id !== returnId),
              }));
              return { ok: true, message: 'Restocked and finished (sample — nothing saved).' };
            }}
          />
        </div>
      ) : null}

      {screen === 'users' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-users-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Users and roles' }]} title="Users and roles" subtitle="Who works in each warehouse and what their role allows." />
          <UsersScreen
            rows={empty ? [] : SAMPLE_STAFF_ROWS}
            capabilities={SAMPLE_CAPABILITIES}
            warehouses={role === 'admin' ? SAMPLE_WAREHOUSES : []}
            manageable={role === 'admin' ? ['FS-01', 'SZ-02'] : []}
            me="sample-admin"
            isCompanyAdmin={role === 'admin'}
          />
        </div>
      ) : null}

      {screen === 'locations' ? (
        <div className="grid min-w-0 gap-4" data-testid="wh-locations-page">
          <SalesPageHead crumbs={[{ label: 'Warehouse OS', href: '/office/warehouse' }, { label: 'Locations' }]} title="Locations" subtitle="Warehouses in China. Every location has the same features." />
          <LocationsScreen rows={empty ? [] : SAMPLE_LOCATIONS} />
        </div>
      ) : null}
    </WhFixtureShell>
  );
}

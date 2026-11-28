// Sample-only data for ODS T9 Batch 6 Part B (Warehouse OS) staging fixtures. Zero Part A imports.
import type { OfficePerms } from '@/app/ods/office/_lib/nav';
import type { BinAdminRow } from '@/app/ods/office/warehouse/_components/bins-screen';
import type { Application, Client } from '@/app/ods/office/warehouse/_components/clients-screen';
import type { CountsBoard } from '@/app/ods/office/warehouse/_components/counts-screen';
import type { Dash } from '@/app/ods/office/warehouse/_components/dashboard-view';
import type { DockBoard } from '@/app/ods/office/warehouse/_components/dock-screen';
import type { Location } from '@/app/ods/office/warehouse/_components/locations-screen';
import type { RateVersion } from '@/app/ods/office/warehouse/_components/rates-screen';
import type { Capability, StaffRow } from '@/app/ods/office/warehouse/_components/users-screen';
import type { WarehouseOption } from '@/lib/warehouse';
import type { AsnDetail, AsnRow } from '@/lib/warehouse-inbound';
import type { EvidenceBoard, OrderDetail, OrdersBoard, PackBoard, PickBoard } from '@/lib/warehouse-orders';
import type { LabelBoard, PutawayBoard, TransfersBoard } from '@/lib/warehouse-putaway';
import type { ExceptionsBoard, MaterialStation, MultiParcel, MultiQueueRow, PackExtras, ScaleStation } from '@/lib/warehouse-w3b';
import type { CarriersBoard, DispatchBoard, ReadyLabel } from '@/lib/warehouse-w4';
import type { ReturnsBoard } from '@/lib/warehouse-w5';
import type { InvoiceBoard, InvoicePreview, Report, RetentionRow } from '@/lib/warehouse-w6';
import { SAMPLE_OFFICE } from './office-frame/sample-data';

export type WhRole = 'admin' | 'supervisor' | 'viewer';

export const WH_OVERVIEW_SCREENS = [
  ['dashboard', 'Dashboard', '/office/warehouse'],
  ['orders', 'Orders', '/office/warehouse/orders'],
  ['order-detail', 'Order detail', '/office/warehouse/orders/WO-000184'],
  ['evidence', 'Evidence', '/office/warehouse/evidence'],
  ['evidence-detail', 'Evidence detail', '/office/warehouse/evidence/WO-000184'],
  ['reports', 'Reports', '/office/warehouse/reports'],
] as const;

export const WH_FLOOR_SCREENS = [
  ['pick', 'Picking', '/office/warehouse/pick'],
  ['pack', 'Packing station', '/office/warehouse/pack'],
  ['multi-parcel', 'Multi-parcel', '/office/warehouse/multi-parcel'],
  ['putaway', 'Putaway', '/office/warehouse/putaway'],
  ['bins', 'Bins admin', '/office/warehouse/putaway/bins'],
  ['receive', 'Receive ASN', '/office/warehouse/receive/ASN-0042'],
  ['dock', 'Dock slots', '/office/warehouse/dock'],
  ['counts', 'Counts & lots', '/office/warehouse/counts'],
  ['scale', 'Scale check', '/office/warehouse/scale'],
] as const;

export const WH_OPS_SCREENS = [
  ['dispatch', 'Dispatch & freight', '/office/warehouse/dispatch'],
  ['labels', 'Label centre', '/office/warehouse/labels'],
  ['inbound', 'Inbound', '/office/warehouse/inbound'],
  ['materials', 'Materials', '/office/warehouse/materials'],
  ['transfers', 'Transfers', '/office/warehouse/transfers'],
  ['carriers', 'Carriers & rules', '/office/warehouse/carriers'],
  ['clients', 'Clients', '/office/warehouse/clients'],
  ['rates', 'Rates & quotes', '/office/warehouse/rates'],
  ['invoices', 'Client invoices', '/office/warehouse/invoices'],
  ['exceptions', 'Exceptions', '/office/warehouse/exceptions'],
  ['returns', 'Returns', '/office/warehouse/returns'],
  ['users', 'Users & roles', '/office/warehouse/users'],
  ['locations', 'Locations', '/office/warehouse/locations'],
] as const;

export const WH_SAMPLE_ROLES: [WhRole, string][] = [
  ['admin', 'Admin'],
  ['supervisor', 'Supervisor'],
  ['viewer', 'Viewer (read only)'],
];

export const WH_PERMS: Record<WhRole, OfficePerms> = {
  admin: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: true,
    roles: ['admin'],
    warehouseMember: true,
    dropshipV2Ui: false,
  },
  supervisor: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: false,
    roles: ['operations'],
    warehouseMember: true,
    canSeeSaas: true,
    dropshipV2Ui: false,
  },
  viewer: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: false,
    roles: ['support'],
    permissions: ['dashboard:view', 'warehouse:view', 'orders:view'],
    warehouseMember: true,
    canSeeSaas: false,
    dropshipV2Ui: false,
  },
};

export const WH_USER: Record<WhRole, { name: string; role: string }> = {
  admin: { name: 'Ashif Abdul', role: 'Admin' },
  supervisor: { name: 'Lin Wei', role: 'Supervisor' },
  viewer: { name: 'Riya Patel', role: 'Viewer' },
};

export const SAMPLE_WAREHOUSES: WarehouseOption[] = [
  { code: 'FS-01', name: 'Foshan Hub', city: 'Foshan', status: 'active', is_default: true, role: 'admin' },
  { code: 'SZ-02', name: 'Shenzhen North', city: 'Shenzhen', status: 'active', is_default: false, role: 'supervisor' },
];

export const WH_NAMES: Record<string, string> = { 'FS-01': 'Foshan Hub', 'SZ-02': 'Shenzhen North' };
export const WH_CITIES: Record<string, string> = { 'FS-01': 'Foshan', 'SZ-02': 'Shenzhen' };

export const SAMPLE_DASH: Dash = {
  units_on_hand: 14_820,
  units_reserved: 420,
  movements_today: 86,
  handoffs_open: 3,
  handoffs_exception: 1,
  shipments_open: 19,
  shipments_exception: 1,
  outbox: { pending: 2, dead: 0, last_processed_at: '2026-11-27T11:30:00Z' },
};

const SAMPLE_ORDER_ROW = {
  id: 'ord-1',
  code: 'WO-000184',
  warehouse_code: 'FS-01',
  source: 'dropship',
  status: 'picking',
  org_id: 'org-1',
  owner: 'Anna Home Trading',
  store_order: 'DSO-000412',
  store_order_cancelled: false,
  external_ref: '#1049',
  ship_name: 'Lina Mansour',
  ship_country: 'AE',
  has_dangerous_goods: true,
  dg_kinds: ['battery'],
  exception_reason: null,
  lines: 2,
  units: 4,
  picked: 2,
  packed: 0,
  override_locked: false,
  created_at: '2026-11-27T07:10:00Z',
  allocated_at: '2026-11-27T07:12:00Z',
  picked_at: null,
  packed_at: null,
};

export const SAMPLE_ORDERS_BOARD: OrdersBoard = {
  counts: { new: 1, allocated: 3, picking: 2, picked: 4, packing: 1, exception: 1 },
  can_import: true,
  dropship_ready: [{ id: 'ds-r1', order_number: 'DSO-000419', created_at: '2026-11-27T09:40:00Z', items: 2, units: 3 }],
  orders: [
    SAMPLE_ORDER_ROW,
    {
      ...SAMPLE_ORDER_ROW,
      id: 'ord-2',
      code: 'WO-000185',
      source: 'client_portal',
      status: 'packed',
      store_order: null,
      external_ref: 'AH-882',
      has_dangerous_goods: false,
      dg_kinds: [],
      picked: 4,
      packed: 4,
      picked_at: '2026-11-27T08:10:00Z',
      packed_at: '2026-11-27T08:45:00Z',
    },
  ],
};

export const SAMPLE_ORDER_DETAIL: OrderDetail = {
  order: {
    ...SAMPLE_ORDER_ROW,
    status: 'packed',
    picked: 4,
    packed: 4,
    ship_phone: '+971 50 555 0142',
    ship_address: { line1: 'Villa 18, Jumeirah 2', city: 'Dubai', country: 'AE' },
    cancel_reason: null,
    cancelled_at: null,
    box: { id: 'box-1', code: 'BOX-M', name: 'Medium Kraft Carton', tare_g: 180, length_mm: 300, width_mm: 200, height_mm: 150, active: true },
    expected_weight_g: 1120,
    tolerance_g: 56,
    measured_weight_g: 1135,
    battery_mark: true,
    override_attempts: 0,
    override_locked_at: null,
    override_by_id: null,
    override_by_name: null,
    override_reason: null,
    weighed_by_name: 'Chen Yu',
    override_weight_g: null,
    override_at: null,
    created_by_name: 'System',
    packed_by_name: 'Chen Yu',
    picked_at: '2026-11-27T08:15:00Z',
    packed_at: '2026-11-27T08:50:00Z',
  },
  me: 'sample-admin',
  settings: { tolerance_g: 30, tolerance_pct: 5, retention_days: 90 },
  can_pick: true,
  can_pack: true,
  can_resolve: true,
  can_unlock: true,
  lines: [
    {
      id: 'l-1',
      item_id: 'itm-1',
      sku: 'DS-000112-BLK',
      barcode: '6901234567890',
      name: 'Magnetic desk lamp USB-C',
      qty: 2,
      picked: 2,
      short: 0,
      packed: 2,
      unit_weight_g: 380,
      dg: ['battery'],
      suggest: [{ bin: 'A-01-03', lot: 'LOT-00091', qty: 24 }],
    },
    {
      id: 'l-2',
      item_id: 'itm-2',
      sku: 'DS-000108-01',
      barcode: '6901234567891',
      name: 'Insulated travel tumbler',
      qty: 2,
      picked: 2,
      short: 0,
      packed: 2,
      unit_weight_g: null,
      dg: [],
      suggest: [{ bin: 'A-02-01', lot: 'LOT-00095', qty: 40 }],
    },
  ],
  picks: [{ sku: 'DS-000112-BLK', bin: 'A-01-03', lot: 'LOT-00091', pallet: null, qty: 2, by_name: 'Mei Lin', at: '2026-11-27T08:05:00Z' }],
  scans: [
    { station: 'pick', code: '6901234567890', result: 'ok', qty: 2, by_name: 'Mei Lin', at: '2026-11-27T08:05:00Z' },
    { station: 'pack', code: '6901234567890', result: 'ok', qty: 2, by_name: 'Chen Yu', at: '2026-11-27T08:40:00Z' },
  ],
  evidence: [
    { id: 'ev-1', kind: 'contents', path: 'fs01/wo-000184/contents.jpg', at: '2026-11-27T08:42:00Z', retention_until: '2027-02-25T08:42:00Z', by_name: 'Chen Yu', url: null },
    { id: 'ev-2', kind: 'sealed', path: 'fs01/wo-000184/sealed.jpg', at: '2026-11-27T08:44:00Z', retention_until: '2027-02-25T08:44:00Z', by_name: 'Chen Yu', url: null },
    { id: 'ev-3', kind: 'scale', path: 'fs01/wo-000184/scale.jpg', at: '2026-11-27T08:46:00Z', retention_until: '2027-02-25T08:46:00Z', by_name: 'Chen Yu', url: null },
  ],
  attempts: [],
  history: [
    { action: 'wh_order.created', at: '2026-11-27T07:10:00Z', by_name: 'System', details: null },
    { action: 'wh_order.picked', at: '2026-11-27T08:15:00Z', by_name: 'Mei Lin', details: null },
    { action: 'wh_order.packed', at: '2026-11-27T08:50:00Z', by_name: 'Chen Yu', details: { measured_g: 1135 } },
  ],
  boxes: [{ id: 'box-1', code: 'BOX-M', name: 'Medium Kraft Carton', tare_g: 180, length_mm: 300, width_mm: 200, height_mm: 150, active: true }],
  supervisors: [{ id: 'sup-1', name: 'Lin Wei' }],
};

export const SAMPLE_PICK_DETAIL: OrderDetail = {
  ...SAMPLE_ORDER_DETAIL,
  order: { ...SAMPLE_ORDER_DETAIL.order, status: 'picking', picked: 0, packed: 0, picked_at: null, packed_at: null, measured_weight_g: null, box: null },
  lines: SAMPLE_ORDER_DETAIL.lines.map((l) => ({ ...l, picked: 0, packed: 0 })),
};

export const SAMPLE_PICK_BOARD: PickBoard = { can_pick: ['FS-01'], orders: [SAMPLE_ORDER_ROW] };

export const SAMPLE_PACK_DETAIL: OrderDetail = {
  ...SAMPLE_ORDER_DETAIL,
  order: { ...SAMPLE_ORDER_DETAIL.order, status: 'packing', packed: 2, packed_at: null, measured_weight_g: null, box: SAMPLE_ORDER_DETAIL.boxes[0] },
};

export const SAMPLE_PACK_BOARD: PackBoard = {
  can_pack: ['FS-01'],
  queue: [{ ...SAMPLE_ORDER_ROW, status: 'packing', picked: 4, packed: 2 }],
  can_set_pin: true,
  my_pin_set: true,
  my_pin_locked: false,
  stations: [
    {
      warehouse_code: 'FS-01',
      name: 'Foshan Hub',
      tolerance_g: 30,
      tolerance_pct: 5,
      retention_days: 90,
      can_settings: true,
      can_boxes: true,
      boxes: [{ id: 'box-1', code: 'BOX-M', name: 'Medium Kraft Carton', tare_g: 180, length_mm: 300, width_mm: 200, height_mm: 150, active: true }],
    },
  ],
};

export const SAMPLE_PACK_EXTRAS: PackExtras = {
  parcels: 0,
  bench_required: true,
  weighed_bench: null,
  benches: [{ id: 'bn-1', code: 'BENCH-1', name: 'Packing Bench 1', status: 'ok', locked_reason: null, max_g: 30_000, due: false }],
  materials: [{ id: 'mat-1', code: 'TAPE-48', name: 'Packing tape 48mm', kind: 'tape', unit: 'roll', on_hand: 34 }],
  usage: [],
};

export const SAMPLE_MULTI_QUEUE: MultiQueueRow[] = [
  { id: 'ord-1', code: 'WO-000184', owner: 'Anna Home Trading', picked: 4, packed: 2, has_dangerous_goods: true, status: 'packing', parcels: 1 },
];

export const SAMPLE_MULTI_PARCEL: MultiParcel = {
  order: {
    id: 'ord-1',
    code: 'WO-000184',
    warehouse_code: 'FS-01',
    status: 'packing',
    owner: 'Anna Home Trading',
    ship_name: 'Lina Mansour',
    ship_country: 'AE',
    store_order: 'DSO-000412',
    store_order_cancelled: false,
    has_dangerous_goods: true,
    dg_kinds: ['battery'],
    measured_weight_g: null,
    expected_weight_g: null,
    override_locked_at: null,
    packed_at: null,
    packed_by_name: null,
    picked: 4,
  },
  me: 'sample-admin',
  can_pack: true,
  can_reopen: true,
  can_unlock: true,
  bench_required: true,
  lines: [{ id: 'l-1', sku: 'DS-000112-BLK', barcode: '6901234567890', name: 'Magnetic desk lamp USB-C', picked: 2, packed: 2, unit_weight_g: 380, dg: ['battery'] }],
  parcels: [
    {
      id: 'pcl-1',
      seq: 1,
      status: 'open',
      source: 'multi',
      box: { id: 'box-1', code: 'BOX-M', name: 'Medium Kraft Carton', tare_g: 180 },
      expected_weight_g: 940,
      tolerance_g: 47,
      measured_weight_g: null,
      weighed_by_name: null,
      bench: null,
      battery_mark: true,
      override_attempts: 0,
      override_locked_at: null,
      override_by_id: null,
      override_by_name: null,
      override_reason: null,
      override_weight_g: null,
      override_at: null,
      closed_at: null,
      closed_by_name: null,
      items: [{ line_id: 'l-1', sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', qty: 2 }],
      dg: ['battery'],
      evidence: [],
      materials: [],
      supervisors: [{ id: 'sup-1', name: 'Lin Wei' }],
    },
  ],
  boxes: [{ id: 'box-1', code: 'BOX-M', name: 'Medium Kraft Carton', tare_g: 180, length_mm: 300, width_mm: 200, height_mm: 150, stock: 24 }],
  benches: SAMPLE_PACK_EXTRAS.benches,
  materials: SAMPLE_PACK_EXTRAS.materials,
};

export const SAMPLE_PUTAWAY_BOARD: PutawayBoard = {
  can_putaway: ['FS-01'],
  unplaced: [
    {
      lot_id: 'lot-1',
      lot_code: 'LOT-00099',
      warehouse_code: 'FS-01',
      item_id: 'itm-1',
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: '6901234567890', owner: 'octopus' },
      qty: 120,
      free: 40,
      org_id: null,
      owner: 'Octopus stock',
      source: 'client',
      source_ref: 'ASN-0042',
      asn_id: 'asn-1',
      created_at: '2026-11-27T06:00:00Z',
    },
  ],
  pallets: [
    {
      id: 'pal-1',
      code: 'PAL-0018',
      warehouse_code: 'FS-01',
      status: 'open',
      org_id: null,
      owner: 'Octopus stock',
      asn_code: 'ASN-0042',
      asn_source: 'sourcing',
      bin_id: null,
      bin_code: null,
      note: null,
      units: 80,
      lots: 1,
      created_at: '2026-11-27T06:15:00Z',
    },
  ],
  bins: [
    { id: 'bin-1', code: 'A-01-03', warehouse_code: 'FS-01', zone: 'Fast movers', status: 'active', block_reason: null, units: 24, items: 1, pallets: 0 },
    { id: 'bin-2', code: 'A-02-01', warehouse_code: 'FS-01', zone: 'Bulk', status: 'blocked', block_reason: 'Floor repair', units: null, items: 0, pallets: 0 },
  ],
  contents: [
    {
      bin_id: 'bin-1',
      bin_code: 'A-01-03',
      warehouse_code: 'FS-01',
      item_id: 'itm-1',
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: '6901234567890', owner: 'octopus' },
      lot_id: 'lot-0',
      lot_code: 'LOT-00091',
      pallet_code: null,
      qty: 24,
    },
  ],
  recent: [
    {
      id: 'mv-1',
      kind: 'putaway',
      warehouse_code: 'FS-01',
      qty: 24,
      reason: null,
      created_at: '2026-11-27T06:30:00Z',
      lot_code: 'LOT-00091',
      pallet_code: null,
      from_bin: null,
      to_bin: 'A-01-03',
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: null, owner: 'octopus' },
      by_name: 'Mei Lin',
    },
  ],
  asns: [{ id: 'asn-1', code: 'ASN-0042', warehouse_code: 'FS-01', owner: 'Octopus stock' }],
  clients: [{ org_id: 'org-1', name: 'Anna Home Trading' }],
};

export const SAMPLE_BINS: BinAdminRow[] = [
  { id: 'bin-1', code: 'A-01-03', warehouse_code: 'FS-01', zone: 'Fast movers', status: 'active', block_reason: null, created_at: '2026-10-01T08:00:00Z', units: 24 },
  { id: 'bin-2', code: 'A-02-01', warehouse_code: 'FS-01', zone: 'Bulk', status: 'blocked', block_reason: 'Floor repair', created_at: '2026-10-01T08:00:00Z', units: null },
];

export const SAMPLE_COUNTS_BOARD: CountsBoard = {
  me: 'sample-admin',
  recount: [
    {
      line_id: 'ln-1',
      asn_code: 'ASN-0042',
      warehouse_code: 'FS-01',
      expected: 120,
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: '6901234567890', owner: 'octopus' },
      pass1: { pass: 1, good: 116, damaged: 2, by: 'u-mei', by_name: 'Mei Lin', note: '2 crushed cartons' },
    },
  ],
  blocked: [
    {
      lot_id: 'lot-b1',
      lot_code: 'LOT-00098',
      qty: 96,
      asn_code: 'ASN-0041',
      warehouse_code: 'FS-01',
      expected: 100,
      item: { sku: 'DS-000108-01', name: 'Insulated travel tumbler', barcode: null, owner: 'client' },
      can_approve: true,
      counts: [
        { pass: 1, good: 96, damaged: 0, by: 'u-mei', by_name: 'Mei Lin' },
        { pass: 2, good: 96, damaged: 0, by: 'u-chen', by_name: 'Chen Yu' },
      ],
    },
  ],
  lots: [
    {
      lot_id: 'lot-1',
      lot_code: 'LOT-00099',
      qty: 120,
      status: 'released',
      warehouse_code: 'FS-01',
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: null, owner: 'octopus' },
      created_at: '2026-11-27T06:00:00Z',
      serials: 12,
      can_receive: true,
    },
  ],
};

export const SAMPLE_ASN_DETAIL: AsnDetail = {
  asn: {
    id: 'asn-1',
    code: 'ASN-0042',
    org_id: 'org-1',
    org_name: 'Anna Home Trading',
    warehouse_code: 'FS-01',
    source: 'client',
    expected_date: '2026-11-27',
    cartons: 6,
    pallets: 1,
    status: 'receiving',
    client_note: 'Handle glass sleeves upright.',
    cancel_reason: null,
    booked_slot_at: '2026-11-27T05:30:00Z',
    received_at: null,
    created_at: '2026-11-25T10:00:00Z',
    lines: 1,
    units: 120,
    attention: 1,
    created_by_name: 'Anna Home Ops',
  },
  me: 'sample-admin',
  can_receive: true,
  can_approve: true,
  slot: { id: 'slot-1', dock: 'D1', starts_at: '2026-11-27T05:30:00Z', ends_at: '2026-11-27T06:30:00Z', status: 'unloading' },
  lines: [
    {
      id: 'ln-1',
      item_id: 'itm-1',
      expected: 120,
      good: null,
      damaged: null,
      status: 'pending',
      item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: '6901234567890', owner: 'client' },
      counts: [],
      lot: null,
    },
  ],
};

export const SAMPLE_DOCK_BOARD: DockBoard = {
  day: '2026-11-27',
  docks: ['D1', 'D2'],
  open_asns: [{ id: 'asn-2', code: 'ASN-0043', warehouse_code: 'FS-01', expected_date: '2026-11-28', owner: 'Gulf Home Supplies LLC', cartons: 12, pallets: 2 }],
  slots: [
    {
      id: 'sl-1',
      warehouse_code: 'FS-01',
      dock: 'D1',
      starts_at: '2026-11-27T01:30:00Z',
      ends_at: '2026-11-27T02:30:00Z',
      start_local: '09:30',
      end_local: '10:30',
      status: 'unloading',
      load_note: 'Tail-lift truck',
      asn_id: 'asn-1',
      asn_code: 'ASN-0042',
      asn_status: 'receiving',
      owner: 'Anna Home Trading',
      cartons: 6,
      pallets: 1,
      can_act: true,
    },
    {
      id: 'sl-2',
      warehouse_code: 'FS-01',
      dock: 'D2',
      starts_at: '2026-11-27T06:00:00Z',
      ends_at: '2026-11-27T07:00:00Z',
      start_local: '14:00',
      end_local: '15:00',
      status: 'booked',
      load_note: null,
      asn_id: null,
      asn_code: null,
      asn_status: null,
      owner: null,
      cartons: null,
      pallets: null,
      can_act: true,
    },
  ],
};

export const SAMPLE_SCALE_STATION: ScaleStation = {
  warehouse_code: 'FS-01',
  name: 'Foshan Hub',
  can_manage: true,
  can_check: true,
  can_unlock_failed: true,
  benches: [
    {
      id: 'bn-1',
      code: 'BENCH-1',
      name: 'Packing Bench 1',
      max_g: 30_000,
      check_tolerance_g: 5,
      check_every_hours: 24,
      status: 'ok',
      locked_reason: null,
      locked_at: null,
      last_check_at: '2026-11-27T01:00:00Z',
      last_check_ok: true,
      last_pass_at: '2026-11-27T01:00:00Z',
      active: true,
      due: false,
      checks: [
        { reference_g: 1000, reading_g: 1001, tolerance_g: 5, passed: true, note: '1 kg M1 check', by_name: 'Mei Lin', at: '2026-11-27T01:00:00Z' },
      ],
    },
    {
      id: 'bn-2',
      code: 'BENCH-2',
      name: 'Heavy Parcel Bench 2',
      max_g: 60_000,
      check_tolerance_g: 10,
      check_every_hours: 24,
      status: 'locked',
      locked_reason: 'Failed calibration (+18 g offset)',
      locked_at: '2026-11-27T02:00:00Z',
      last_check_at: '2026-11-27T02:00:00Z',
      last_check_ok: false,
      last_pass_at: null,
      active: true,
      due: true,
      checks: [],
    },
  ],
};

const SAMPLE_LABEL: ReadyLabel = {
  id: 'lbl-1',
  code: 'LBL-0012',
  tracking_no: 'SBX4PX20260012',
  status: 'confirmed',
  carrier: '4px',
  service_code: '4PX-AE',
  service_name: '4PX Direct Line AE',
  account_id: 'acc-1',
  sandbox: true,
  label_path: 'fs01/wo-000185.pdf',
  weight_g: 1135,
  rule_reason: 'Rule 1 · AE battery parcel <= 2000 g',
  confirmed_at: '2026-11-27T09:10:00Z',
  handed_over_at: null,
  delivered_at: null,
  dispatch_code: null,
  created_at: '2026-11-27T09:00:00Z',
  created_by_name: 'Chen Yu',
  printed: 1,
  order_code: 'WO-000185',
  parcel_seq: 1,
  ship_country: 'AE',
  warehouse_code: 'FS-01',
};

export const SAMPLE_DISPATCH_BOARD: DispatchBoard = {
  staging: true,
  can_dispatch: ['FS-01'],
  can_void: ['FS-01'],
  orders: [
    {
      id: 'ord-2',
      code: 'WO-000185',
      warehouse_code: 'FS-01',
      status: 'packed',
      source: 'client_portal',
      ship_country: 'AE',
      owner: 'Anna Home Trading',
      dg_kinds: [],
      packed_at: '2026-11-27T08:45:00Z',
      parcels: [{ id: 'p-2', seq: 1, weight_g: 1135, box: 'BOX-M', pallet: null, label: SAMPLE_LABEL }],
    },
  ],
  accounts: [{ id: 'acc-1', warehouse_code: 'FS-01', carrier: '4px', name: '4PX Foshan Sandbox', mode: 'sandbox' }],
  ready: [SAMPLE_LABEL],
  dispatches: [
    {
      id: 'dsp-1',
      code: 'DSP-0009',
      warehouse_code: 'FS-01',
      status: 'open',
      manifest_no: null,
      handed_to: null,
      created_at: '2026-11-27T09:15:00Z',
      closed_at: null,
      closed_by_name: null,
      account: { id: 'acc-1', warehouse_code: 'FS-01', carrier: '4px', name: '4PX Foshan Sandbox', mode: 'sandbox' },
      lines: [
        {
          id: 'dl-1',
          tracking_no: 'SBX4PX20260012',
          order_code: 'WO-000185',
          parcel_seq: 1,
          weight_g: 1135,
          ship_country: 'AE',
          service_name: '4PX Direct Line AE',
          status: 'confirmed',
          sandbox: true,
        },
      ],
    },
  ],
  pallets: [],
  on_the_way: [],
  scans: [{ code: 'SBX4PX20260012', result: 'ok', order_code: 'WO-000185', at: '2026-11-27T09:10:00Z', by_name: 'Chen Yu', exception: null }],
};

export const SAMPLE_LABEL_BOARD: LabelBoard = {
  can_print: ['FS-01'],
  bins: [
    { code: 'A-01-03', warehouse_code: 'FS-01', zone: 'Fast movers', status: 'active', printed: 2 },
    { code: 'A-01-04', warehouse_code: 'FS-01', zone: 'Fast movers', status: 'active', printed: 0 },
  ],
  pallets: [{ code: 'PAL-0018', warehouse_code: 'FS-01', status: 'open', owner: 'Octopus stock', asn_code: 'ASN-0042', bin_code: null, units: 80, created_at: '2026-11-27T06:15:00Z', printed: 0 }],
  asns: [],
  prints: [{ id: 'pr-1', warehouse_code: 'FS-01', kind: 'bin', ref: 'A-01-03', copies: 2, created_at: '2026-11-27T07:00:00Z', by_name: 'Mei Lin' }],
};

export const SAMPLE_ASNS: AsnRow[] = [
  SAMPLE_ASN_DETAIL.asn,
  { ...SAMPLE_ASN_DETAIL.asn, id: 'asn-2', code: 'ASN-0043', status: 'submitted', expected_date: '2026-11-28', booked_slot_at: null, attention: 0 },
];

export const SAMPLE_MATERIALS: MaterialStation = {
  warehouse_code: 'FS-01',
  name: 'Foshan Hub',
  can_manage: true,
  can_receive: true,
  can_count: true,
  can_price: true,
  materials: [
    {
      id: 'mat-1',
      code: 'TAPE-48',
      name: 'Packing tape 48mm',
      kind: 'tape',
      unit: 'roll',
      box_id: null,
      box_code: null,
      on_hand: 12,
      low_stock_at: 15,
      low: true,
      charge_per_unit_cents: null,
      charge_set_at: null,
      auto_dg_mark: false,
      active: true,
      used_30d: 38,
    },
  ],
  boxes_without_material: [],
  moves: [],
};

export const SAMPLE_TRANSFERS: TransfersBoard = {
  warehouses: [
    { code: 'FS-01', name: 'Foshan Hub', can_send: true },
    { code: 'SZ-02', name: 'Shenzhen North', can_send: true },
  ],
  stock: [
    { warehouse_code: 'FS-01', item_id: 'itm-1', item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: null, owner: 'octopus' }, available: 24, placed: 24 },
  ],
  transfers: [
    {
      id: 'trf-1',
      code: 'TRF-0007',
      from_wh: 'FS-01',
      to_wh: 'SZ-02',
      status: 'in_transit',
      note: 'Rebalance stock before peak week',
      cancel_reason: null,
      created_at: '2026-11-26T10:00:00Z',
      dispatched_at: '2026-11-26T16:00:00Z',
      received_at: null,
      cancelled_at: null,
      created_by_name: 'Lin Wei',
      dispatched_by_name: 'Mei Lin',
      received_by_name: null,
      can_dispatch: true,
      can_receive: true,
      lines: [
        {
          id: 'tl-1',
          item_id: 'itm-1',
          item: { sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', barcode: null, owner: 'octopus' },
          qty: 20,
          dest_lot: null,
          picks: [{ lot_code: 'LOT-00091', bin_code: 'A-01-03', pallet_code: null, qty: 20 }],
        },
      ],
    },
  ],
};

export const SAMPLE_CARRIERS_BOARD: CarriersBoard = {
  me: 'sample-admin',
  staging: true,
  stations: [
    {
      warehouse_code: 'FS-01',
      name: 'Foshan Hub',
      city: 'Foshan',
      can_manage: true,
      accounts: [
        {
          id: 'acc-1',
          carrier: '4px',
          name: '4PX Foshan Sandbox',
          mode: 'sandbox',
          credential_env: null,
          active: true,
          updated_at: '2026-11-01T00:00:00Z',
          last_check_at: '2026-11-27T08:00:00Z',
          last_check_ok: true,
          last_check_message: 'Sandbox handshake OK',
          services: [
            { id: 'svc-1', code: '4PX-AE', name: 'Direct Line AE', level: 'standard', max_weight_g: 2000, accepts_battery: true, accepts_liquid: false, active: true, accepts_magnet: true },
          ],
        },
      ],
      active: {
        id: 'rv-1',
        warehouse_code: 'FS-01',
        version: 2,
        status: 'active',
        note: 'Route AE battery parcels via 4PX',
        fallback: { id: 'svc-1', code: '4PX-AE', name: 'Direct Line AE', carrier: '4px', account: '4PX Foshan Sandbox' },
        proposed_by: 'u-other',
        proposed_by_name: 'Lin Wei',
        proposed_at: '2026-11-20T09:00:00Z',
        approved_by_name: 'Ashif Abdul',
        approved_at: '2026-11-20T10:00:00Z',
        rejected_by_name: null,
        reject_reason: null,
        decided_at: '2026-11-20T10:00:00Z',
        rules: [{ seq: 1, countries: ['AE', 'SA'], product_type: 'battery', min_weight_g: null, max_weight_g: 2000, service_id: 'svc-1', service_name: 'Direct Line AE', carrier: '4px', text: 'AE, SA battery <= 2000 g' }],
      },
      pending: null,
      history: [],
    },
  ],
};

export const SAMPLE_APPLICATIONS: Application[] = [
  {
    id: 'app-1',
    code: 'WH-APP-0019',
    company: 'Nordic Living AB',
    contact_name: 'Sven Lindqvist',
    email: 'ops@nordicliving.example',
    phone: '+46 70 123 4567',
    country: 'SE',
    sells: 'Home kitchenware & ceramic travelware',
    orders_band: '100_500',
    channels: ['Shopify'],
    stock_route: 'octopus_b2b',
    has_batteries: false,
    has_liquids: false,
    preferred_warehouse: 'FS-01',
    status: 'in_review',
    check_documents: true,
    check_dangerous_goods: true,
    check_terms_sent: false,
    plan_code: 'standard',
    decline_reason: null,
    decided_at: null,
    org_id: null,
    created_at: '2026-11-26T09:00:00Z',
  },
];

export const SAMPLE_CLIENTS: Client[] = [
  { org_id: 'org-1', plan_code: 'standard', preferred_warehouse: 'FS-01', status: 'active', created_at: '2026-09-12T00:00:00Z', organizations: { name: 'Anna Home Trading' } },
];

export const SAMPLE_WH_RATES: RateVersion[] = [
  {
    id: 'wr-1',
    plan_code: 'standard',
    warehouse_code: null,
    version: 1,
    receiving_per_carton_cents: 200,
    storage_per_pallet_month_cents: 2500,
    storage_per_cbm_month_cents: null,
    pick_pack_first_cents: 150,
    pick_pack_extra_cents: 45,
    returns_per_item_cents: null,
    min_monthly_cents: 10000,
    status: 'active',
    note: 'Standard 3PL rates',
    proposed_by: 'u-other',
    approved_by: 'sample-admin',
    effective_from: '2026-10-01T00:00:00Z',
    reject_reason: null,
    created_at: '2026-09-29T00:00:00Z',
  },
];

export const SAMPLE_INVOICE_BOARD: InvoiceBoard = {
  period: '2026-10-01',
  month_closed: true,
  can_issue: true,
  clients: [
    {
      org_id: 'org-1',
      name: 'Anna Home Trading',
      plan: 'standard',
      status: 'active',
      subtotal_cents: 18_450,
      topup_cents: 0,
      total_cents: 18_450,
      billable_count: 3,
      unbilled_count: 1,
      invoice: null,
    },
  ],
};

export const SAMPLE_INVOICE_PREVIEW: InvoicePreview = {
  org_id: 'org-1',
  period: '2026-10-01',
  plan: 'standard',
  client_status: 'active',
  client: 'Anna Home Trading',
  month_closed: true,
  lines: [
    { kind: 'receiving', warehouse_code: 'FS-01', label_key: 'rec', unit_label: 'carton', qty: 6, unit_cents: 200, amount_cents: 1200, rate_version_id: 'wr-1', rate_version: 1, status: 'billable', description: 'ASN-0042 receiving', refs: [] },
    { kind: 'returns', warehouse_code: 'FS-01', label_key: 'ret', unit_label: 'item', qty: 2, unit_cents: null, amount_cents: null, rate_version_id: 'wr-1', rate_version: 1, status: 'not_set', description: 'Return fee not set yet', refs: [] },
  ],
  subtotal_cents: 18_450,
  topup_cents: 0,
  total_cents: 18_450,
  unbilled_count: 1,
  minimum: { cents: 10_000, rate_version: 1, applies: false, status: 'set' },
  can_issue: true,
  invoice: null,
};

export const SAMPLE_EXCEPTIONS_BOARD: ExceptionsBoard = {
  counts: { short_pick: 1 },
  can_raise: ['FS-01'],
  people: [{ id: 'sup-1', name: 'Lin Wei', warehouse_code: 'FS-01' }],
  exceptions: [
    {
      id: 'exc-1',
      code: 'EXC-0031',
      warehouse_code: 'FS-01',
      kind: 'short_pick',
      status: 'open',
      source: 'auto',
      title: 'Only 1 of 2 units found in bin A-01-03 for WO-000184',
      order: { id: 'ord-1', code: 'WO-000184', status: 'exception', owner: 'Anna Home Trading' },
      parcel_seq: null,
      asn: null,
      lot: null,
      client: 'Anna Home Trading',
      owner_id: null,
      owner_name: null,
      raised_by_name: 'Mei Lin',
      resolution: null,
      resolution_action: null,
      resolved_by_name: null,
      resolved_at: null,
      assigned_at: null,
      created_at: '2026-11-27T08:05:00Z',
      held: true,
      actions: ['retry', 'ship_short', 'cancel'],
      can_resolve: true,
      can_unlock: true,
    },
  ],
};

export const SAMPLE_RETURNS_BOARD: ReturnsBoard = {
  counts: { received: 0, inspected: 0, decided: 1, overdue: 0 },
  warehouses: [{ code: 'FS-01', name: 'Foshan Hub' }],
  can_returns: ['FS-01'],
  can_default: ['FS-01'],
  clients: [{ org_id: 'org-1', name: 'Anna Home Trading' }],
  skus: [{ id: 'itm-1', org_id: 'org-1', sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', status: 'active' }],
  returns: [
    {
      id: 'ret-1',
      code: 'RTN-0014',
      org_id: 'org-1',
      warehouse_code: 'FS-01',
      warehouse: 'Foshan Hub',
      owner: 'Anna Home Trading',
      order_code: 'WO-000184',
      order_ref: '#1049',
      carrier_ref: 'YT-RET-9912',
      reason: 'Customer ordered wrong finish',
      status: 'decided',
      condition_note: 'Box opened, lamp unused.',
      decide_by: '2026-12-05T00:00:00Z',
      overdue: false,
      decision: 'restock',
      decision_source: 'client',
      decided_at: '2026-11-27T07:30:00Z',
      send_back_to: null,
      outbound_order: null,
      charge_units: 1,
      charge_per_item_cents: null,
      charge_cents: null,
      created_at: '2026-11-26T10:00:00Z',
      inspected_at: '2026-11-26T14:00:00Z',
      done_at: null,
      received_by_name: 'Mei Lin',
      inspected_by_name: 'Chen Yu',
      done_by_name: null,
      done_note: null,
      units: 1,
      good_units: 1,
      lines: [{ id: 'rl-1', sku: 'DS-000112-BLK', name: 'Magnetic desk lamp USB-C', qty: 1, condition: 'good', lot_code: null }],
      photos: [],
    },
  ],
};

export const SAMPLE_EVIDENCE_BOARD: EvidenceBoard = {
  retention: [{ warehouse_code: 'FS-01', name: 'Foshan Hub', days: 90 }],
  orders: [
    {
      ...SAMPLE_ORDER_ROW,
      status: 'packed',
      expected_weight_g: 1120,
      measured_weight_g: 1135,
      tolerance_g: 56,
      override: false,
      photos: 3,
      kinds: ['contents', 'sealed', 'scale'],
      retention_until: '2027-02-25T08:46:00Z',
    },
  ],
};

export const SAMPLE_REPORT: Report = {
  from: '2026-11-01',
  to: '2026-11-27',
  warehouse: 'FS-01',
  org_id: null,
  totals: {
    orders_shipped: 184,
    units_shipped: 412,
    handoff: { n: 180, avg_h: 11.4, median_h: 9.5, target_h: 24, measured: 180, within: 171 },
    dock_to_shelf: { n: 18, avg_h: 6.2, median_h: 5.5, target_h: null, measured: 0, within: 0, open: 2 },
    exceptions: { total: 4, by_kind: { short_pick: 3, weight: 1 } },
  },
  targets: [{ warehouse_code: 'FS-01', warehouse: 'Foshan Hub', dock_to_shelf_hours: null, handoff_hours: 24 }],
  clients: [{ org_id: 'org-1', name: 'Anna Home Trading' }],
  rows: [
    {
      org_id: 'org-1',
      client: 'Anna Home Trading',
      warehouse_code: 'FS-01',
      warehouse: 'Foshan Hub',
      orders_shipped: 120,
      units_shipped: 260,
      handoff: { n: 120, avg_h: 10.2, median_h: 8.8, target_h: 24, measured: 120, within: 116 },
      dock_to_shelf: { n: 10, avg_h: 6.0, median_h: 5.2, target_h: null, measured: 0, within: 0, open: 1 },
      exceptions: { total: 2, by_kind: { short_pick: 2 } },
    },
  ],
};

export const SAMPLE_RETENTION: RetentionRow[] = [
  {
    warehouse_code: 'FS-01',
    warehouse: 'Foshan Hub',
    evidence_retention_days: 90,
    return_photo_retention_days: null,
    dock_to_shelf_target_hours: null,
    handoff_target_hours: 24,
    can_edit: true,
    evidence_due: 0,
    evidence_purged: 14,
    return_photos_due: 0,
    return_photos_purged: 0,
  },
];

export const SAMPLE_STAFF_ROWS: StaffRow[] = [
  { user_id: 'u-mei', full_name: 'Mei Lin', email: 'mei@octopus.example', warehouse_code: 'FS-01', warehouse_name: 'Foshan Hub', role: 'receiver', suspended_at: null, suspend_reason: null, created_at: '2026-08-01T00:00:00Z' },
  { user_id: 'u-chen', full_name: 'Chen Yu', email: 'chen@octopus.example', warehouse_code: 'FS-01', warehouse_name: 'Foshan Hub', role: 'packer', suspended_at: null, suspend_reason: null, created_at: '2026-08-05T00:00:00Z' },
];

export const SAMPLE_CAPABILITIES: Capability[] = [
  { role: 'packer', action: 'pack', label: 'Pick and pack orders', sort: 1 },
  { role: 'receiver', action: 'pack', label: 'Pick and pack orders', sort: 1 },
  { role: 'supervisor', action: 'pack', label: 'Pick and pack orders', sort: 1 },
  { role: 'admin', action: 'pack', label: 'Pick and pack orders', sort: 1 },
  { role: 'supervisor', action: 'override', label: 'Approve weight overrides (PIN)', sort: 2 },
  { role: 'admin', action: 'override', label: 'Approve weight overrides (PIN)', sort: 2 },
];

export const SAMPLE_LOCATIONS: Location[] = [
  {
    code: 'FS-01',
    name: 'Foshan Hub',
    country: 'CN',
    province: 'Guangdong',
    city: 'Foshan',
    address: 'No. 18 Logistics Park Ave, Nanhai District',
    email: 'foshan@octopus.example',
    phone: '+86 757 8800 1001',
    hours: 'Mon–Sat 08:30–18:30',
    timezone: 'Asia/Shanghai',
    status: 'active',
    is_default: true,
    updated_at: '2026-10-01T00:00:00Z',
    units: 12400,
  },
];

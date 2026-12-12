/**
 * ODS T8 · section menus for the sub-apps that had their own staff shell today (pure; tests in
 * tests/unit/ods-office-shell.test.ts):
 *  - Dropshipping (today's DropshipStaffShell: /office/dropship/* and /admin/finance/saas, only with dropship_v2_ui on);
 *  - Warehouse OS (today's WarehouseStaffShell: /office/warehouse/*);
 *  - Shipping (department homes: /office/shipping/* — screens moved out of Dropshipping and Warehouse OS, each keeping
 *    the visibility rule it had in its old menu).
 * Inside the ODS frame their white sidebars and top bars are replaced by the OfficeSidebar + OfficeTopbar; the section
 * items move into a compact section menu above the page. Items, order, labels and visibility rules are copied from the
 * two shells (components/shell/dropship-staff-shell.tsx STAFF_ITEMS / isStaffItemActive, warehouse-staff-shell.tsx
 * ITEMS / active) — keep them in step until T9 retires the old shells.
 */
import { can, fromDropshipMenu, type OfficePerms } from './nav';

export type SectionId = 'dropship' | 'warehouse' | 'shipping';
export type SectionItem = { href: string; label: string; current: boolean };

type DsRole = 'dropship' | 'dropship_edit' | 'fees_duty' | 'rates' | 'warehouse' | 'saas';
const DS_ITEMS: { href: string; label: string; matchPrefix: string; role: DsRole }[] = [
  { href: '/office/dropship', label: 'Products', matchPrefix: '/office/dropship', role: 'dropship' },
  { href: '/office/dropship/import', label: 'Import products', matchPrefix: '/office/dropship/import', role: 'dropship_edit' },
  { href: '/office/dropship/requests', label: 'Product requests', matchPrefix: '/office/dropship/requests', role: 'dropship' },
  { href: '/office/dropship/private-pools', label: 'Private stock', matchPrefix: '/office/dropship/private-pools', role: 'dropship' },
  { href: '/office/warehouse/orders?source=dropship', label: 'Fulfilment queue', matchPrefix: '/office/warehouse/orders', role: 'warehouse' },
  { href: '/office/warehouse/pack?source=dropship', label: 'Packing station', matchPrefix: '/office/warehouse/pack', role: 'warehouse' },
  { href: '/office/dropship/problems', label: 'Order problems', matchPrefix: '/office/dropship/problems', role: 'dropship' },
  { href: '/office/dropship/approvals', label: 'Supplier approvals', matchPrefix: '/office/dropship/approvals', role: 'dropship' },
  { href: '/office/dropship/suppliers', label: 'Suppliers', matchPrefix: '/office/dropship/suppliers', role: 'dropship' },
  { href: '/office/dropship/merchants', label: 'Merchants', matchPrefix: '/office/dropship/merchants', role: 'dropship' },
  { href: '/office/dropship/partners', label: 'Sales partners', matchPrefix: '/office/dropship/partners', role: 'dropship' },
  { href: '/office/dropship/invoicing', label: 'Invoicing', matchPrefix: '/office/dropship/invoicing', role: 'dropship' },
  { href: '/office/dropship/docs', label: 'Docs', matchPrefix: '/office/dropship/docs', role: 'dropship' },
  { href: '/office/dropship/health', label: 'System health', matchPrefix: '/office/dropship/health', role: 'dropship' },
  { href: '/admin/finance/saas', label: 'Finance: SaaS billing', matchPrefix: '/admin/finance/saas', role: 'saas' },
];
const DS_NON_CATALOG = [
  '/office/dropship/import', '/office/dropship/queue', '/office/dropship/pack',
  '/office/dropship/problems', '/office/dropship/merchants', '/office/dropship/requests', '/office/dropship/health',
  '/office/dropship/approvals', '/office/dropship/suppliers', '/office/dropship/partners', '/office/dropship/invoicing', '/office/dropship/docs',
  '/office/dropship/ui-kit', '/office/dropship/private-pools',
];

function dsActive(matchPrefix: string, path: string) {
  if (matchPrefix === '/office/dropship') {
    if (path === '/office/dropship' || path === '/office/dropship/new') return true;
    return path.startsWith('/office/dropship/') && !DS_NON_CATALOG.some((p) => path === p || path.startsWith(`${p}/`));
  }
  return path === matchPrefix || path.startsWith(`${matchPrefix}/`);
}

function dsVisible(role: DsRole, p: OfficePerms) {
  const warehouseMember = p.isAdmin || p.warehouseMember;
  switch (role) {
    case 'warehouse': return p.canOpenDropship && warehouseMember;
    case 'saas': return p.canSeeSaas;
    case 'rates': return p.canSeeRates;
    case 'fees_duty': return p.canSeeFeesDuty || p.canOpenDropship;
    case 'dropship_edit': return p.canOpenDropship && p.canEditDropship;
    default: return p.canOpenDropship;
  }
}

/**
 * `role` (only Fees and plans, moved here from Dropshipping) keeps the item's Dropshipping-menu rule (and, like that menu,
 * needs dropship_v2_ui) instead of the warehouse-member rule, so the move neither shows it to more people nor hides it.
 */
const WH_ITEMS: { href: string; label: string; adminOnly?: boolean; open?: boolean; role?: 'fees_duty' }[] = [
  { href: '/office/warehouse', label: 'Dashboard' },
  { href: '/office/warehouse/orders', label: 'Orders' },
  { href: '/office/warehouse/pick', label: 'Picking' },
  { href: '/office/warehouse/pack', label: 'Packing station' },
  { href: '/office/warehouse/multi-parcel', label: 'Multi-parcel packing' },
  { href: '/office/warehouse/putaway', label: 'Putaway and pallets' },
  { href: '/office/warehouse/counts', label: 'Counts and lots' },
  { href: '/office/warehouse/materials', label: 'Materials' },
  { href: '/office/warehouse/labels', label: 'Label centre' },
  { href: '/office/warehouse/inbound', label: 'Inbound' },
  { href: '/office/warehouse/dock', label: 'Dock appointments' },
  { href: '/office/warehouse/transfers', label: 'Transfers' },
  { href: '/office/warehouse/disposals', label: 'Stock disposal' },
  { href: '/office/warehouse/collections', label: 'Collections' },
  { href: '/office/warehouse/evidence', label: 'Evidence' },
  { href: '/office/warehouse/scale', label: 'Scale check' },
  { href: '/office/warehouse/clients', label: 'Clients' },
  // wh_rate_plans / wh_rate_versions (3PL client storage and handling rates) — labelled apart from Shipping › Shipping rates
  { href: '/office/warehouse/rates', label: 'Client rates (3PL)' },
  { href: '/office/warehouse/fees', label: 'Fees and plans', role: 'fees_duty' },
  { href: '/office/warehouse/invoices', label: 'Client invoices', open: true },
  { href: '/office/warehouse/exceptions', label: 'Exceptions' },
  { href: '/office/warehouse/returns', label: 'Returns' },
  { href: '/office/warehouse/reports', label: 'Reports' },
  { href: '/office/warehouse/users', label: 'Users and roles' },
  { href: '/office/warehouse/locations', label: 'Locations', adminOnly: true },
];

const whActive = (href: string, path: string) => (href === '/office/warehouse' ? path === href : path === href || path.startsWith(`${href}/`));

/**
 * Shipping department. Each item keeps the rule it had in the menu it came from: Shipping rates (Dropshipping, `rates`),
 * Carriers and rules + Dispatch and freight (Warehouse OS, members),
 * B2B shipments (orders:view). The pages keep their own guards.
 */
type ShipRule = 'rates' | 'member' | 'orders';
const SHIP_ITEMS: { href: string; label: string; rule: ShipRule }[] = [
  { href: '/office/shipping/b2b-shipments', label: 'B2B shipments', rule: 'orders' },
  // 306: read-only queue over Collections (self ship) and Dispatch (Octopus shipping) — same audience as those screens
  { href: '/office/shipping/dropship', label: 'Dropshipping queues', rule: 'member' },
  { href: '/office/shipping/dispatch', label: 'Dispatch and freight', rule: 'member' },
  { href: '/office/shipping/carriers', label: 'Carriers and rules', rule: 'member' },
  { href: '/office/shipping/rates', label: 'Shipping rates', rule: 'rates' },
];

function shipVisible(rule: ShipRule, p: OfficePerms) {
  switch (rule) {
    // only listed in the Dropshipping menu, which needs dropship_v2_ui (its guard redirects without it)
    case 'rates': return p.dropshipV2Ui && dsVisible('rates', p);
    case 'member': return p.isAdmin || p.warehouseMember;
    case 'orders': return can(p, 'orders');
  }
}

/** Which section menu a path shows (null = none). Dropship needs dropship_v2_ui, as today. */
/** `search`: the query string, so the two Warehouse screens opened from the Dropshipping menu (?source=dropship) keep
 *  the Dropshipping menu (ADDON-49 Part 1). Without it the path alone decides, as before. */
export function sectionFor(path: string, p: Pick<OfficePerms, 'dropshipV2Ui'>, search: string | URLSearchParams | null = null): SectionId | null {
  if (p.dropshipV2Ui && fromDropshipMenu(path, search)) return 'dropship';
  if (path === '/office/warehouse' || path.startsWith('/office/warehouse/')) return 'warehouse';
  if (path === '/office/shipping' || path.startsWith('/office/shipping/')) return 'shipping';
  if (p.dropshipV2Ui && (path === '/office/dropship' || path.startsWith('/office/dropship/') || path.startsWith('/admin/finance/saas'))) return 'dropship';
  return null;
}

export const SECTION_LABEL: Record<SectionId, string> = { dropship: 'Dropshipping', warehouse: 'Warehouse OS', shipping: 'Shipping' };

export function sectionItems(section: SectionId, path: string, p: OfficePerms): SectionItem[] {
  if (section === 'dropship') {
    return DS_ITEMS.filter((i) => dsVisible(i.role, p)).map((i) => ({ href: i.href, label: i.label, current: dsActive(i.matchPrefix, path) }));
  }
  if (section === 'shipping') {
    return SHIP_ITEMS.filter((i) => shipVisible(i.rule, p)).map((i) => ({ href: i.href, label: i.label, current: path === i.href || path.startsWith(`${i.href}/`) }));
  }
  const member = p.isAdmin || p.warehouseMember;
  return WH_ITEMS.filter((i) => (!i.adminOnly || p.isAdmin) && (i.role ? p.dropshipV2Ui && dsVisible(i.role, p) : member || i.open)).map((i) => ({ href: i.href, label: i.label, current: whActive(i.href, path) }));
}

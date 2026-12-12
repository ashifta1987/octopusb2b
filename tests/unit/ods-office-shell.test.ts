import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  ALL_NAV,
  EXTRA_GOTO,
  NAV_GROUPS,
  appsFor,
  buildOfficeNav,
  currentAppId,
  currentNavId,
  currentSidebarId,
  dashboardHref,
  gotoItems,
  isComfortablePath,
  isDesktopEditingPath,
  isOfficeHref,
  newItemsFor,
  phoneNavCurrent,
  roleLabel,
  type OfficePerms,
} from '../../app/ods/office/_lib/nav';
import { sectionFor, sectionItems } from '../../app/ods/office/_lib/section-nav';
import { cleanQuery, searchableKinds, toPaletteItems } from '../../app/ods/office/_lib/search-core';
import { parseRecent, prepareWorkspace, pushRecent, samePath } from '../../app/ods/office/_lib/persistence';
import { restoreWorkspace } from '../../packages/ui/src/workspace-state';

const base: OfficePerms = {
  isAdmin: false, roles: [], permissions: [], canOpenDropship: false, canSeeRates: false, canSeeFeesDuty: false, canEditDropship: false,
  canSeeSaas: false, warehouseMember: false, dropshipV2Ui: false,
};
const perms = (over: Partial<OfficePerms>): OfficePerms => ({ ...base, ...over });
const visibleIds = (p: OfficePerms) => {
  const n = buildOfficeNav(p);
  return [...n.top, ...n.groups.flatMap((g) => g.items)].filter((i) => !i.hidden).map((i) => i.id);
};

describe('Back Office nav mapping (Part 7.1 → today\'s routes)', () => {
  it('every item points at an existing /office or /admin page (or a top-bar page)', () => {
    const app = join(__dirname, '../../app');
    for (const d of [...ALL_NAV, ...EXTRA_GOTO]) {
      const path = d.href.split(/[?#]/)[0];
      // T9: new ODS-only pages (My work, Approvals, Accounts › Invoices) exist only in the ODS tree (switch off → 404, as today)
      if (path.startsWith('/office/hr/')) {
        expect(path).toBe('/office/hr/' + d.id.slice(3));
        expect(existsSync(join(app, 'ods/office/hr/[section]/page.tsx'))).toBe(true);
        continue;
      }
      expect(existsSync(join(app, path, 'page.tsx')) || existsSync(join(app, 'ods', path, 'page.tsx')), `${d.id} → ${path}`).toBe(true);
    }
  });

  it('keeps department group order and ids unique', () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(['Sales', 'Customer support', 'Services', 'Logistics', 'Accounts', 'Finance', 'HR & Payroll', 'Catalogue', 'Website', 'Admin']);
    const ids = [...ALL_NAV, ...EXTRA_GOTO].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('shows every HR report to Owner without requiring payroll grants and hides them for ordinary staff', () => {
    const owner = perms({ isAdmin: true });
    const reports = NAV_GROUPS.find(g => g.id === 'hr-payroll')!.items;
    expect(reports).toHaveLength(10);
    for (const report of reports) {
      expect(visibleIds(owner)).toContain(report.id);
      expect(visibleIds(base)).not.toContain(report.id);
      expect(currentNavId(report.href)).toBe(report.id);
    }
  });

  it('longest prefix wins for the current item; exact items only match themselves', () => {
    expect(currentNavId('/office')).toBe('dashboard');
    expect(currentNavId('/admin')).toBe('my-work');
    expect(currentNavId('/office/orders/123')).toBe('orders');
    expect(currentNavId('/office/shipping/b2b-shipments')).toBe('shipping');
    expect(currentNavId('/office/warehouse/pick')).toBe('warehouse');
    expect(currentNavId('/admin/finance/saas')).toBe('saas');
    expect(currentNavId('/admin/finance')).toBe('finance');
    expect(currentNavId('/admin/finance/export-something')).toBeUndefined();
    expect(currentNavId('/admin/reports/divisions')).toBe('division-reports');
    expect(currentNavId('/admin/customers/abc')).toBe('customers');
    expect(currentNavId('/admin/notifications')).toBe('notifications');
  });
});

describe('permission filtering (items the role can\'t open are hidden)', () => {
  it('an admin sees every item', () => {
    const all = visibleIds(perms({ isAdmin: true, canOpenDropship: true, canSeeSaas: true }));
    expect(all).toEqual(expect.arrayContaining(ALL_NAV.map((d) => d.id)));
  });

  it('a staff member with no permissions sees only Dashboard → /admin (work queue)', () => {
    const p = perms({ roles: ['support'] });
    expect(visibleIds(p)).toEqual(['dashboard']);
    expect(dashboardHref(p)).toBe('/admin');
    expect(buildOfficeNav(p).top.find((i) => i.id === 'dashboard')?.href).toBe('/admin');
    expect(currentSidebarId('/admin', p)).toBe('dashboard');
  });

  it('follows today\'s OFFICE_NAV areas and StaffShell rules', () => {
    const finance = perms({ roles: ['finance'], permissions: ['finance:view', 'wallet:view', 'dashboard:view'], canSeeSaas: true, canOpenDropship: true });
    const ids = visibleIds(finance);
    expect(ids).toEqual(expect.arrayContaining(['dashboard', 'my-work', 'finance', 'holds', 'credit', 'receivables', 'wallets', 'reports', 'saas', 'currency', 'dropship']));
    expect(ids).not.toContain('bank'); // needs wallet:approve
    expect(ids).not.toContain('payment-settings'); // finance:edit
    expect(ids).not.toContain('customers');
    expect(ids).not.toContain('company'); // admin only

    const manager = perms({ roles: ['account_manager'] });
    expect(visibleIds(manager)).toEqual(expect.arrayContaining(['customers', 'brand', 'approvals']));

    const qc = perms({ roles: ['qc_coordinator'], permissions: ['turnkey_qc:edit'] });
    expect(visibleIds(qc)).toContain('inspections');
    expect(visibleIds(perms({ permissions: ['turnkey_qc:view'] }))).not.toContain('inspections');
  });

  it('palette Go to only lists pages the person may open; G shortcuts are unique', () => {
    const p = perms({ permissions: ['orders:view', 'dashboard:view'] });
    const g = gotoItems(p).map((i) => i.id);
    expect(g).toEqual(expect.arrayContaining(['dashboard', 'orders', 'pools', 'shipping', 'notifications']));
    expect(g).not.toContain('customers');
    const keys = [...ALL_NAV, ...EXTRA_GOTO].map((d) => d.g).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('app switcher and + New follow permissions', () => {
    expect(appsFor(perms({})).map((a) => a.id)).toEqual(['backoffice']);
    expect(appsFor(perms({ permissions: ['finance:view', 'content:view'], warehouseMember: true })).map((a) => a.id)).toEqual(['backoffice', 'accounts', 'warehouse', 'website']);
    expect(currentAppId('/office/warehouse/pick', perms({ warehouseMember: true }))).toBe('warehouse');
    expect(currentAppId('/office/warehouse/pick', perms({}))).toBe('backoffice');
    expect(newItemsFor(perms({})).length).toBe(0);
    expect(newItemsFor(perms({ permissions: ['requests:create', 'finance:approve'] })).map((n) => n.id)).toEqual(['new-quote', 'new-payment']);
    expect(newItemsFor(perms({ isAdmin: true, dropshipV2Ui: true, canOpenDropship: true, canEditDropship: true })).map((n) => n.id)).toContain('new-dropship-product');
  });

  it('counts come from today\'s shell counts', () => {
    const n = buildOfficeNav(perms({ isAdmin: true }), { queue: 3, approvals: 2, transfers: 0, moderation: 5 });
    expect(n.top.find((i) => i.id === 'my-work')?.count).toBe(3);
    expect(n.top.find((i) => i.id === 'approvals')?.count).toBe(2);
    expect(n.groups.flatMap((g) => g.items).find((i) => i.id === 'bank')?.count).toBeUndefined();
    expect(n.groups.flatMap((g) => g.items).find((i) => i.id === 'products')?.count).toBe(5);
  });

  it('role label matches today\'s shell wording', () => {
    expect(roleLabel({ isAdmin: true, roles: ['admin'] })).toBe('Owner');
    expect(roleLabel({ isAdmin: false, roles: ['account_manager', 'support'] })).toBe('Account manager');
    expect(roleLabel({ isAdmin: false, roles: ['sourcing_agent'] })).toBe('Sourcing agent');
  });
});

describe('section menus (today\'s Dropship / Warehouse staff shells + the Shipping department)', () => {
  it('Dropship menu only with dropship_v2_ui, Warehouse and Shipping always', () => {
    expect(sectionFor('/office/dropship/requests', perms({}))).toBeNull();
    expect(sectionFor('/office/dropship/requests', perms({ dropshipV2Ui: true }))).toBe('dropship');
    expect(sectionFor('/admin/finance/saas', perms({ dropshipV2Ui: true }))).toBe('dropship');
    expect(sectionFor('/office/warehouse', perms({}))).toBe('warehouse');
    expect(sectionFor('/office/warehouse/fees', perms({}))).toBe('warehouse');
    for (const p of ['/office/shipping/rates', '/office/shipping/carriers', '/office/shipping/dispatch', '/office/shipping/b2b-shipments']) {
      expect(sectionFor(p, perms({}))).toBe('shipping');
    }
  });
  it('ADDON-49 Part 1: the two Warehouse screens opened from the Dropshipping menu keep the Dropshipping menu', () => {
    const on = perms({ dropshipV2Ui: true });
    expect(sectionFor('/office/warehouse/pack', on)).toBe('warehouse');
    expect(sectionFor('/office/warehouse/pack', on, 'source=dropship')).toBe('dropship');
    expect(sectionFor('/office/warehouse/pack', perms({}), 'source=dropship')).toBe('warehouse'); // flag off
    expect(sectionFor('/office/warehouseX', on, 'source=dropship')).toBeNull();
    expect(sectionFor('/office/warehouse/orders', on, new URLSearchParams('status=open&source=dropship'))).toBe('dropship');
    expect(sectionFor('/office/warehouse/orders', on, 'source=b2b')).toBe('warehouse');
    expect(sectionFor('/office/warehouse/inbound', on, 'source=dropship')).toBe('warehouse'); // only the two linked screens

    expect(currentSidebarId('/office/warehouse/pack', on)).toBe('warehouse');
    expect(currentSidebarId('/office/warehouse/pack', on, 'source=dropship')).toBe('dropship');
    expect(currentSidebarId('/office/warehouse/pack', perms({}), 'source=dropship')).toBe('warehouse');
    expect(currentSidebarId('/office/warehouseX', on, 'source=dropship')).not.toBe('dropship');

    // the Dropshipping menu marks the right item, and Packing station carries the origin like Fulfilment queue
    const ds = sectionItems('dropship', '/office/warehouse/pack', perms({ dropshipV2Ui: true, canOpenDropship: true, warehouseMember: true }));
    expect(ds.find((i) => i.current)?.label).toBe('Packing station');
    expect(ds.find((i) => i.label === 'Packing station')?.href).toBe('/office/warehouse/pack?source=dropship');
    expect(ds.find((i) => i.label === 'Fulfilment queue')?.href).toBe('/office/warehouse/orders?source=dropship');
  });
  it('ADDON-49 Part 1: the legacy Dropshipping shell links Packing station the same way', () => {
    expect(readFileSync('components/shell/dropship-staff-shell.tsx', 'utf8')).toContain("href: '/office/warehouse/pack?source=dropship', label: 'Packing station'");
  });
  it('visibility and current item follow the old shells', () => {
    const p = perms({ canOpenDropship: true, dropshipV2Ui: true });
    const items = sectionItems('dropship', '/office/dropship/abc-123', p);
    expect(items.find((i) => i.current)?.label).toBe('Products');
    expect(items.map((i) => i.label)).not.toContain('Shipping rates');
    expect(items.map((i) => i.label)).not.toContain('Fulfilment queue');
    expect(items.map((i) => i.label)).not.toContain('Import products');
    const wh = sectionItems('warehouse', '/office/warehouse/invoices', perms({}));
    expect(wh.map((i) => i.label)).toEqual(['Client invoices']);
    expect(wh[0].current).toBe(true);
    expect(sectionItems('warehouse', '/office/warehouse', perms({ isAdmin: true })).map((i) => i.label)).toContain('Locations');
  });
  it('department homes: each moved screen is listed exactly once, under its new department, with its old rule', () => {
    const everyone = perms({ isAdmin: true, warehouseMember: true, canOpenDropship: true, canSeeRates: true, canSeeFeesDuty: true, canEditDropship: true, canSeeSaas: true, dropshipV2Ui: true });
    const all = (['dropship', 'warehouse', 'shipping'] as const).flatMap((s) => sectionItems(s, '/office', everyone).map((i) => ({ s, href: i.href, label: i.label })));
    const moved: [string, 'shipping' | 'warehouse'][] = [
      ['/office/shipping/rates', 'shipping'], ['/office/shipping/carriers', 'shipping'],
      ['/office/shipping/dispatch', 'shipping'], ['/office/shipping/b2b-shipments', 'shipping'], ['/office/warehouse/fees', 'warehouse'],
    ];
    for (const [href, s] of moved) expect(all.filter((i) => i.href === href).map((i) => i.s), href).toEqual([s]);
    expect(all.some((i) => /\/office\/(dropship\/(rates|compliance|fees)|warehouse\/(carriers|dispatch|b2b-shipments))/.test(i.href))).toBe(false);
    // duty module removed (migration 308): no Duty, tax and customs item anywhere
    expect(all.some((i) => i.href.startsWith('/office/shipping/customs') || /duty|customs/i.test(i.label))).toBe(false);
    // the two "rates" screens are told apart by label
    expect(all.find((i) => i.href === '/office/warehouse/rates')?.label).toBe('Client rates (3PL)');
    expect(all.find((i) => i.href === '/office/shipping/rates')?.label).toBe('Shipping rates');

    const labels = (s: 'warehouse' | 'shipping', p: OfficePerms) => sectionItems(s, '/office', p).map((i) => i.label);
    // B2B shipments requires orders:view; dispatch / carriers stay for warehouse members; rates / fees keep the Dropshipping-menu rules
    expect(labels('shipping', perms({ permissions: ['orders:view'] }))).toEqual(['B2B shipments']);
    expect(labels('shipping', perms({}))).toEqual([]);
    expect(labels('shipping', perms({ warehouseMember: true }))).toEqual(['Dropshipping queues', 'Dispatch and freight', 'Carriers and rules']); // 306: the queue has the members rule, like Dispatch
    expect(labels('shipping', perms({ canSeeRates: true, canSeeFeesDuty: true }))).toEqual([]); // no dropship_v2_ui → no Dropshipping menu
    expect(labels('shipping', perms({ dropshipV2Ui: true, canSeeRates: true }))).toEqual(['Shipping rates']);
    expect(labels('shipping', perms({ dropshipV2Ui: true, canSeeFeesDuty: true }))).toEqual([]);
    expect(labels('shipping', perms({ dropshipV2Ui: true, canOpenDropship: true }))).toEqual([]);
    expect(labels('warehouse', perms({ warehouseMember: true }))).not.toContain('Fees and plans');
    expect(labels('warehouse', perms({ dropshipV2Ui: true, canSeeFeesDuty: true }))).toEqual(['Fees and plans', 'Client invoices']);
    expect(labels('warehouse', perms({ dropshipV2Ui: true, canOpenDropship: true, warehouseMember: true }))).toContain('Fees and plans');
  });
  it('the Shipping and Warehouse sidebar items still reach everyone who reached a moved screen from a menu', () => {
    const item = (id: string, p: OfficePerms) => buildOfficeNav(p).groups.flatMap((g) => g.items).find((i) => i.id === id)!;
    expect(currentNavId('/office/shipping/carriers')).toBe('shipping');
    expect(currentNavId('/office/warehouse/fees')).toBe('warehouse');
    expect(item('shipping', perms({ permissions: ['orders:view'] }))).toMatchObject({ hidden: false, href: '/office/shipping/b2b-shipments' });
    expect(item('shipping', perms({ warehouseMember: true }))).toMatchObject({ hidden: false, href: '/office/shipping/dispatch' });
    expect(item('shipping', perms({ dropshipV2Ui: true, canSeeRates: true }))).toMatchObject({ hidden: false, href: '/office/shipping/rates' });
    // the customs page is gone (migration 308): Fees-only people reach Warehouse › Fees, not Shipping
    expect(item('shipping', perms({ dropshipV2Ui: true, canSeeFeesDuty: true })).hidden).toBe(true);
    expect(item('shipping', perms({ canSeeRates: true, canSeeFeesDuty: true })).hidden).toBe(true);
    expect(item('shipping', perms({ roles: ['support'] })).hidden).toBe(true);
    expect(item('warehouse', perms({ permissions: ['warehouse:view'] }))).toMatchObject({ hidden: false, href: '/office/warehouse' });
    expect(item('warehouse', perms({ dropshipV2Ui: true, canOpenDropship: true }))).toMatchObject({ hidden: false, href: '/office/warehouse/fees' });
    expect(item('warehouse', perms({ canOpenDropship: true })).hidden).toBe(true);
  });
});

describe('department navigation and RFQ queues', () => {
  it('keeps departmental links together and unique', () => {
    const groups = buildOfficeNav(perms({ isAdmin: true })).groups;
    const ids = (group: string) => groups.find(g => g.id === group)?.items.map(i => i.id);
    expect(ids('logistics')).toEqual(['warehouse', 'shipping']);
    expect(ids('customer-support')).toEqual(['support', 'assistant-queue']);
    expect(ids('accounts')).toContain('invoices');
    expect(ids('finance-control')).toContain('bank');
    expect(new Set(ALL_NAV.map(i => i.id)).size).toBe(ALL_NAV.length);
  });

  it('distinguishes the to-quote queue from the general RFQ list', () => {
    const p = perms({ permissions: ['requests:view'] });
    expect(currentSidebarId('/office/rfqs', p, '?f=to_quote')).toBe('quotes');
    expect(currentSidebarId('/office/rfqs/', p, new URLSearchParams('q=x&f=to_quote'))).toBe('quotes');
    expect(currentSidebarId('/office/rfqs', p, 'f=quote_ready')).toBe('rfqs');
    expect(currentSidebarId('/office/rfqs', p)).toBe('rfqs');
  });

  it('offers the warehouse to assigned staff and avoids an orders-only shipment link for viewers', () => {
    const member = perms({ warehouseMember: true });
    expect(visibleIds(member)).toContain('warehouse');
    expect(gotoItems(member).find(i => i.id === 'warehouse')?.href).toBe('/office/warehouse');
    expect(visibleIds(perms({ permissions: ['warehouse:view'] }))).not.toContain('shipping');
  });
});

describe('density and phone rules', () => {
  it('floor screens stay comfortable; editing screens ask for a computer on phones', () => {
    expect(isComfortablePath('/office/warehouse/pick')).toBe(true);
    expect(isComfortablePath('/office/warehouse/receive/ASN-1')).toBe(true);
    expect(isComfortablePath('/office/turnkey/inspect/123')).toBe(true);
    expect(isComfortablePath('/office/warehouse/orders')).toBe(false);
    expect(isDesktopEditingPath('/admin/settings/payment')).toBe(true);
    expect(isDesktopEditingPath('/office/dropship/3f2a')).toBe(true); // product editor
    expect(isDesktopEditingPath('/office/dropship/merchants')).toBe(false);
    expect(isDesktopEditingPath('/admin/approvals')).toBe(false);
    expect(isDesktopEditingPath('/office/warehouse/pick')).toBe(false);
    expect(phoneNavCurrent('/admin/approvals')).toBe('approvals');
    expect(phoneNavCurrent('/office')).toBe('home');
  });
  it('the floor segments in the ODS tree have a comfortable layout', () => {
    for (const pre of ['pick', 'pack', 'multi-parcel', 'putaway', 'counts', 'scale', 'dock', 'receive']) {
      const f = join(__dirname, '../../app/ods/office/warehouse', pre, 'layout.tsx');
      expect(readFileSync(f, 'utf8')).toContain('data-density="comfortable"');
    }
  });
  it('Ctrl-click interception only takes Back Office pages (not CSV / file handlers)', () => {
    expect(isOfficeHref('/office/orders/1')).toBe(true);
    expect(isOfficeHref('/admin/customers?q=x')).toBe(true);
    expect(isOfficeHref('/office/warehouse/reports/csv')).toBe(false);
    expect(isOfficeHref('/admin/finance/export?type=revenue')).toBe(false);
    expect(isOfficeHref('/account')).toBe(false);
    expect(isOfficeHref('https://example.com/office')).toBe(false);
  });
});

describe('palette records', () => {
  it('cleans queries for PostgREST filters', () => {
    expect(cleanQuery('a')).toBe('');
    expect(cleanQuery(' ORD-12, (x) % ')).toBe('ORD-12 x');
  });
  it('searches only what the role may open; actions need the action permission', () => {
    expect(searchableKinds(perms({}))).toEqual([]);
    expect(searchableKinds(perms({ roles: ['account_manager'] }))).toEqual(['customer']);
    const rows = {
      rfq: [{ id: 'r1', code: 'RFQ-1', title: 'Cups', status: 'submitted' }],
      order: [{ id: 'o1', code: 'ORD-1', title: 'Cups', status: 'balance_pending', total_cents: 1000, paid_cents: 300 }],
    };
    const viewer = toPaletteItems(rows, perms({ permissions: ['requests:view', 'orders:view'] }));
    expect(viewer.filter((i) => i.group === 'actions')).toEqual([]);
    const doer = toPaletteItems(rows, perms({ permissions: ['requests:view', 'requests:create', 'orders:view', 'finance:approve'] }));
    expect(doer.filter((i) => i.group === 'actions').map((i) => i.label)).toEqual(['New quote for RFQ-1', 'Record payment for ORD-1']);
  });
});

describe('workspace persistence', () => {
  const cur = (path: string) => ({ path, href: path, title: 'Page' });
  it('adds the loaded URL as the active tab after the pinned Dashboard', () => {
    const out = restoreWorkspace(prepareWorkspace(null, null, cur('/office/orders'), '/office', () => 'n1'))!;
    expect(out.tabs.map((t) => t.id)).toEqual(['dashboard', 'n1']);
    expect(out.activeId).toBe('n1');
  });
  it('re-uses an open tab for the same path and keeps the dashboard active on /office', () => {
    const first = prepareWorkspace(null, null, cur('/office/orders'), '/office', () => 'n1');
    const again = restoreWorkspace(prepareWorkspace(first, null, cur('/office/orders'), '/office', () => 'n2'))!;
    expect(again.tabs.map((t) => t.id)).toEqual(['dashboard', 'n1']);
    const dash = restoreWorkspace(prepareWorkspace(first, null, cur('/office'), '/office'))!;
    expect(dash.activeId).toBe('dashboard');
  });
  it('uses the server copy only when there is no local copy; respects the 12-tab limit', () => {
    const server = { tabs: [{ id: 's1', title: 'Customers', href: '/admin/customers' }], activeId: 's1' };
    const fromServer = restoreWorkspace(prepareWorkspace(null, server, cur('/admin/customers'), '/office'))!;
    expect(fromServer.tabs.map((t) => t.id)).toEqual(['dashboard', 's1']);
    const many = { tabs: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, href: `/office/x${i}`, openedAt: i + 1 })), activeId: 't0' };
    const full = restoreWorkspace(prepareWorkspace(null, many, cur('/office/new'), '/office', () => 'new'))!;
    expect(full.tabs.length).toBe(12);
    expect(full.tabs.map((t) => t.id)).toContain('new');
    expect(full.activeId).toBe('new');
  });
  it('recent items: newest first, de-duplicated, capped', () => {
    let r = pushRecent([], { id: 'a', group: 'goto', label: 'A', href: '/office' });
    r = pushRecent(r, { id: 'b', group: 'records', label: 'B', href: '/office/orders/1' });
    r = pushRecent(r, { id: 'a', group: 'goto', label: 'A', href: '/office' });
    expect(r.map((e) => e.id)).toEqual(['a', 'b']);
    expect(parseRecent(JSON.stringify(r))).toEqual(r);
    expect(parseRecent('nope')).toEqual([]);
    expect(samePath('/office/orders?f=1', '/office/orders/')).toBe(true);
  });
});

describe('static: every one of today\'s staff pages has an ODS re-export', () => {
  const root = join(__dirname, '../..');
  const pages = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(join(dir, e.name)) : e.name === 'page.tsx' ? [join(dir, e.name)] : []));
  for (const area of ['office', 'admin', 'staff']) {
    it(`app/${area}/** → app/ods/${area}/**`, () => {
      const list = pages(join(root, 'app', area));
      expect(list.length).toBeGreaterThan(0);
      for (const abs of list) {
        const rel = relative(join(root, 'app'), abs);
        const ods = join(root, 'app', 'ods', rel);
        expect(existsSync(ods), rel).toBe(true);
        const src = readFileSync(ods, 'utf8');
        // either a re-export of today's module or a T9 ODS screen that says so
        expect(src.includes(`from '@/app/${rel.replace(/\.tsx$/, '')}'`) || src.includes('ODS T9'), rel).toBe(true);
      }
    });
  }
});

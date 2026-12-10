/** Role-based portal navigation from one config file, filtered by permissions (SPEC §8.2). */
export type NavItem = { href: string; label: string; area?: string; action?: string; role?: string };
export type NavSection = { title?: string; items: NavItem[] };

/** Customer account menu, ordered by service priority (7 Nov 2026): Product sourcing comes first after the dashboard. */
export const CUSTOMER_NAV: NavSection[] = [
  {
    items: [
      { href: '/account', label: 'Dashboard' },
      { href: '/account/sourcing', label: 'Product sourcing' },
      { href: '/account/sourcing?type=dropship', label: 'Dropshipping' },
      { href: '/account/pools', label: 'MOQ pools' },
      // W7: the 3PL entry opens the client portal (non-clients see the Apply card there)
      { href: '/account/warehouse', label: '3PL warehouse' },
      { href: '/account/turnkey', label: 'Turnkey projects' },
      { href: '/account/orders', label: 'Orders' },
      { href: '/account/wallet', label: 'Wallet' },
      { href: '/account/assistant', label: 'Assistant' },
      { href: '/account/developer', label: 'API' },
      { href: '/account/kyc', label: 'Settings' },
    ],
  },
  {
    title: 'More',
    items: [
      { href: '/account/ledger', label: 'Ledger and statements' },
      { href: '/account/support', label: 'Help & complaints' },
    ],
  },
];

export const DISTRIBUTOR_NAV: NavSection[] = [{
  items: [
    { href: '/distributor', label: 'Suppliers' },
    { href: '/distributor/products', label: 'Products' },
    { href: '/distributor/products/new', label: 'Create product' },
    { href: '/distributor/products/import', label: 'Bulk upload' },
    { href: '/distributor/catalog', label: 'Categories & tags' },
    { href: '/distributor/rfqs', label: 'RFQs' },
  ],
}];

/** Supplier portal (Dropship Release 6, design Supplier*.html). Accounts are made by staff after an application is approved. */
export const SUPPLIER_NAV: NavSection[] = [{
  items: [
    { href: '/supplier', label: 'Products' },
    { href: '/supplier/products/new', label: 'Add product' },
    { href: '/supplier/products/import', label: 'Bulk upload' },
    { href: '/supplier/orders', label: 'Orders to ship' },
  ],
}];

export const OFFICE_NAV: NavSection[] = [
  {
    title: 'Back office',
    items: [
      { href: '/office', label: 'Dashboard', area: 'dashboard' },
      { href: '/office/kyc', label: 'KYC review', area: 'customers' },
      { href: '/office/products', label: 'Products', area: 'products', action: 'approve' },
      { href: '/office/dropship', label: 'Dropshipping', area: 'dashboard' },
      { href: '/office/rfqs', label: 'Sourcing requests', area: 'requests' },
      { href: '/office/services', label: 'Service requests', area: 'requests' },
      { href: '/office/orders', label: 'Orders', area: 'orders' },
      // W7: the legacy Shipping screen is gone — B2B order shipping (same orders:view permission) now lives in the Shipping department
      { href: '/office/shipping/b2b-shipments', label: 'B2B shipments', area: 'orders' },
      { href: '/office/warehouse', label: 'Warehouse (3PL)', area: 'warehouse' },
      { href: '/office/turnkey/inspect', label: 'My inspections', area: 'turnkey_qc', action: 'edit' },
      { href: '/office/support', label: 'Support desk', area: 'support' },
      { href: '/office/assistant', label: 'Assistant queue', area: 'assistant' },
    ],
  },
  {
    title: 'Admin',
    items: [
      { href: '/admin/reports', label: 'Financial reports', area: 'dashboard' },
      { href: '/admin/customers', label: 'Customers', area: 'customers' },
      { href: '/admin/finance', label: 'Finance overview', area: 'finance' },
      { href: '/admin/finance/holds', label: 'Held payments', area: 'finance' },
      { href: '/admin/finance/cost-centres', label: 'Cost centres', area: 'finance' },
      { href: '/admin/finance/credit', label: 'Credit terms', area: 'finance' },
      { href: '/admin/finance/receivables', label: 'Receivables and ageing', area: 'finance' },
      { href: '/admin/wallet', label: 'Wallets', area: 'wallet' },
      { href: '/admin/settings/payment', label: 'Payment settings', area: 'finance', action: 'edit' },
      { href: '/admin/settings/dropship', label: 'Dropship features', area: 'staff', action: 'edit' },
      { href: '/admin/currency', label: 'Currency', area: 'finance' },
      { href: '/admin/shipping-rates', label: 'Shipping rates', area: 'finance' },
      { href: '/admin/services', label: 'Services and charges', area: 'services' },
      { href: '/admin/pools', label: 'MOQ pools', area: 'orders' },
      { href: '/admin/catalog', label: 'Categories and tags', area: 'catalog' },
      { href: '/admin/content', label: 'Pages and banners', area: 'content' },
      { href: '/admin/ads', label: 'Advertising', area: 'ads' },
      { href: '/admin/geography', label: 'Geography', area: 'customers' },
      { href: '/admin/suppliers', label: 'Suppliers', area: 'suppliers' },
      { href: '/admin/import', label: 'Bulk import', area: 'products', action: 'edit' },
      { href: '/admin/turnkey', label: 'Turnkey projects', area: 'turnkey' },
      { href: '/admin/hs-codes', label: 'HS codes', area: 'products', action: 'approve' },
      { href: '/admin/staff', label: 'Users and roles', area: 'staff' },
      { href: '/admin/assistant', label: 'Assistant settings', area: 'assistant', action: 'configure' },
      { href: '/admin/integrations', label: 'Integrations', area: 'integrations' },
      { href: '/admin/backups', label: 'Backup and restore', area: 'backups' },
    ],
  },
];



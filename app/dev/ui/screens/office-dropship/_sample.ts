// Sample-only data for ODS T9 Batch 6 Part A (Dropship staff) staging fixtures.
import type { OfficePerms } from '@/app/ods/office/_lib/nav';
import { sanitizeCatalogReviewForRole } from '@/app/ods/office/dropship/_lib/dropship-core';
import type { CatalogProductRow, CatalogSupplierOption } from '@/app/ods/office/dropship/_components/catalog-screen';
import type { ReviewProductPayload } from '@/app/office/dropship/catalog-review-drawer';
import type { CustomsPolicy, DataCompleteness, DutyEntry, DutyVersion } from '@/app/office/dropship/compliance/compliance-client';
import type { FeeVersion } from '@/app/office/dropship/fees/fees-client';
import type { MarkupPage } from '@/app/office/dropship/fees/markup-card';
import type { StaffAccessRequestItem, StaffMerchantItem } from '@/app/office/dropship/merchants/merchants-client';
import type { RateCard, RateImport } from '@/app/office/dropship/rates/rates-client';
import type { StaffDropshipRequest } from '@/app/office/dropship/requests/requests-staff-client';
import type { ApprovalDetail, ApprovalsPage, DocsPage, InvoicesPage, PartnersPage, StaffSuppliers } from '@/lib/dropship-ds14';
import type { StaffBoard } from '@/lib/dropship-problems';
import { SAMPLE_OFFICE } from '../office-frame/sample-data';

export type DsRole = 'admin' | 'finance' | 'support';

export const DS_FIXTURE_SCREENS = [
  ['catalog', 'Products', '/office/dropship'],
  ['catalog-review', 'Products + Review', '/office/dropship'],
  ['merchants', 'Merchants', '/office/dropship/merchants'],
  ['requests', 'Product requests', '/office/dropship/requests'],
  ['compliance', 'Duty & customs', '/office/dropship/compliance'],
  ['rates', 'Shipping rates', '/office/dropship/rates'],
  ['fees', 'Fees & plans', '/office/dropship/fees'],
  ['problems', 'Order problems', '/office/dropship/problems'],
  ['approvals', 'Supplier approvals', '/office/dropship/approvals'],
  ['suppliers', 'Suppliers', '/office/dropship/suppliers'],
  ['partners', 'Sales partners', '/office/dropship/partners'],
  ['invoicing', 'Invoicing', '/office/dropship/invoicing'],
  ['docs', 'Docs', '/office/dropship/docs'],
  ['test-order', 'Test order', '/office/dropship/test-order'],
  ['moved', 'Queue handoff', '/office/dropship/queue'],
] as const;

export type DsFixtureScreen = (typeof DS_FIXTURE_SCREENS)[number][0];

export const DS_SAMPLE_ROLES: [DsRole, string][] = [
  ['admin', 'Owner (admin)'],
  ['finance', 'Finance'],
  ['support', 'Support (white-label / read only)'],
];

export const DS_PERMS: Record<DsRole, OfficePerms> = {
  admin: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: true,
    roles: ['admin'],
    canOpenDropship: true,
    canSeeRates: true,
    canSeeFeesDuty: true,
    canEditDropship: true,
    canSeeSaas: true,
    warehouseMember: true,
    dropshipV2Ui: true,
  },
  finance: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: false,
    roles: ['finance'],
    canOpenDropship: true,
    canSeeRates: true,
    canSeeFeesDuty: true,
    canEditDropship: false,
    canSeeSaas: true,
    warehouseMember: false,
    dropshipV2Ui: true,
  },
  support: {
    ...SAMPLE_OFFICE.perms,
    isAdmin: false,
    roles: ['support'],
    permissions: ['dashboard:view', 'customers:view', 'requests:view', 'orders:view', 'support:view', 'support:edit'],
    canOpenDropship: true,
    canSeeRates: false,
    canSeeFeesDuty: false,
    canEditDropship: false,
    canSeeSaas: false,
    warehouseMember: false,
    dropshipV2Ui: true,
  },
};

export const DS_USER: Record<DsRole, { name: string; role: string }> = {
  admin: { name: 'Ashif Abdul', role: 'Owner' },
  finance: { name: 'Priya Shah', role: 'Finance' },
  support: { name: 'Riya Patel', role: 'Support' },
};

export const SAMPLE_DS_SUPPLIERS: CatalogSupplierOption[] = [
  { id: 'sup-1', code: 'SUP-SZ-019', legal_name: 'Shenzhen ClearWave Acoustic Co.' },
  { id: 'sup-2', code: 'SUP-NB-004', legal_name: 'Ningbo Apex Craftwares Ltd.' },
];

export const SAMPLE_DS_ORGS = [
  { id: 'org-1', name: 'Anna Home Trading' },
  { id: 'org-2', name: 'Gulf Home Supplies LLC' },
];

const ALL_PRODUCTS: CatalogProductRow[] = [
  {
    id: 'p1',
    model_no: 'DS-000108',
    title: 'Insulated travel tumbler 600 ml',
    category: 'Drinkware',
    status: 'draft',
    fulfilment_type: 'warehouse',
    source_type: 'warehouse',
    visible_to_org_id: null,
    is_test: false,
    hs_code: '9617.00',
    hs_code_source: 'ai',
    needsHsReview: true,
    needsData: false,
    flags: [],
    stockText: '320 units',
    routeSummary: '3 routes (AE, GB, US)',
    supplierLabel: 'SUP-NB-004 · Ningbo Apex Craftwares Ltd.',
    sourcingSku: 'NB-TM-600B',
    unitCostCents: 640,
  },
  {
    id: 'p2',
    model_no: 'DS-000112',
    title: 'Magnetic desk lamp USB-C',
    category: 'Lighting',
    status: 'active',
    fulfilment_type: 'warehouse',
    source_type: 'warehouse',
    visible_to_org_id: null,
    is_test: false,
    hs_code: '9405.21',
    hs_code_source: 'manual',
    needsHsReview: false,
    needsData: false,
    flags: ['Battery', 'Magnet'],
    stockText: '148 units',
    routeSummary: '4 routes (AE, DE, GB, US)',
    supplierLabel: 'SUP-SZ-019 · Shenzhen ClearWave Acoustic Co.',
    sourcingSku: 'SZ-DL-220M',
    unitCostCents: 1180,
  },
  {
    id: 'p3',
    model_no: 'DS-000115',
    title: 'Silicone kitchen utensil 7-piece set',
    category: 'Kitchenware',
    status: 'draft',
    fulfilment_type: 'supplier_direct',
    source_type: 'direct',
    visible_to_org_id: 'org-1',
    is_test: false,
    hs_code: null,
    hs_code_source: null,
    needsHsReview: false,
    needsData: true,
    flags: [],
    stockText: '—',
    routeSummary: 'No routes',
    supplierLabel: 'SUP-NB-004 · Ningbo Apex Craftwares Ltd.',
    sourcingSku: null,
    unitCostCents: null,
  },
];

export function sampleCatalogRows(canSeeCosts: boolean): CatalogProductRow[] {
  if (canSeeCosts) return ALL_PRODUCTS;
  return ALL_PRODUCTS.map((r) => ({ ...r, supplierLabel: null, sourcingSku: null, unitCostCents: null }));
}

const RAW_REVIEW: ReviewProductPayload = {
  id: 'p1',
  model_no: 'DS-000108',
  title: 'Insulated travel tumbler 600 ml',
  status: 'draft',
  needs_review: true,
  needs_review_reason: 'Check suggested HS code 9617.00 against steel vacuum flask rules.',
  sourcing_sku: 'NB-TM-600B',
  hs_code: '9617.00',
  origin_country: 'CN',
  hs_verified: false,
  has_battery: false,
  has_liquid: false,
  has_magnet: false,
  has_powder: false,
  visible_to_org_id: null,
  checklist: {
    ok: true,
    ready: false,
    blockers: ['Verify HS code before publishing'],
    warnings: [],
    checks: [
      { key: 'weight', ok: true, label: 'Package weight and box dimensions recorded' },
      { key: 'hs', ok: false, label: 'HS code confirmed by compliance staff' },
      { key: 'photos', ok: true, label: 'At least 2 product images uploaded' },
    ],
  },
  routesSplit: [
    {
      country: 'AE',
      method: 'standard',
      incoterm: 'DDP',
      product_cents: 1290,
      processing_cents: 180,
      shipping_cents: 620,
      duties_cents: 105,
      duties_status: 'known',
      landed_cents: 2195,
      our_cost_cents: 640,
      margin_pct: 50.4,
      margin_below_min: false,
    },
    {
      country: 'GB',
      method: 'express',
      incoterm: 'DAP',
      product_cents: 1290,
      processing_cents: 180,
      shipping_cents: 940,
      duties_cents: null,
      duties_status: 'dap',
      landed_cents: null,
      our_cost_cents: 640,
      margin_pct: 50.4,
      margin_below_min: false,
    },
  ],
};

export const sampleCatalogReview = (canSeeCosts: boolean): ReviewProductPayload =>
  sanitizeCatalogReviewForRole(RAW_REVIEW, canSeeCosts);

export const SAMPLE_MERCHANT_REQUESTS: StaffAccessRequestItem[] = [
  {
    id: 'ar-1',
    org_id: 'org-3',
    org_name: 'Nordic Living AB',
    org_country: 'SE',
    kyc_status: 'verified',
    store_platform: 'shopify',
    store_address: 'nordicliving.myshopify.com',
    expected_orders_band: '100_500',
    countries: ['SE', 'DE', 'GB'],
    status: 'pending',
    decision_reason: null,
    created_at: '2026-11-26T09:15:00Z',
    decided_at: null,
  },
];

export const SAMPLE_MERCHANTS: StaffMerchantItem[] = [
  {
    org_id: 'org-1',
    org_name: 'Anna Home Trading',
    org_country: 'AE',
    kyc_status: 'verified',
    credit_eligible: true,
    dropship_status: 'on',
    status_reason: null,
    started_at: '2026-09-12T10:00:00Z',
    plan_label: 'Standard (free during preview)',
    stores_count: 1,
    wallet_cash_cents: 428_500,
    held_cents: 32_000,
    orders_30d: 84,
    hold_orders_count: 1,
    open_tickets_count: 0,
    account_manager_name: 'Omar Khalid',
    markets: ['AE', 'SA', 'GB'],
    markets_locked: false,
    seller_profile: {
      brand_name: 'Anna Home',
      return_name: 'Anna Home Returns',
      return_line1: 'Unit 14, Al Quoz Ind 3',
      return_line2: null,
      return_city: 'Dubai',
      return_region: 'Dubai',
      return_postal_code: null,
      return_country: 'AE',
      status: 'pending',
      customer_message: 'Include packing slip for exchanges.',
      review_note: null,
      reviewed_at: null,
    },
  },
  {
    org_id: 'org-2',
    org_name: 'Gulf Home Supplies LLC',
    org_country: 'SA',
    kyc_status: 'verified',
    credit_eligible: false,
    dropship_status: 'paused',
    status_reason: 'Awaiting wallet top-up reconciliation',
    started_at: '2026-10-03T10:00:00Z',
    plan_label: 'Standard',
    stores_count: 1,
    wallet_cash_cents: 1_200,
    held_cents: 0,
    orders_30d: 19,
    hold_orders_count: 3,
    open_tickets_count: 2,
    account_manager_name: null,
    markets: ['AE', 'KW'],
    markets_locked: true,
    seller_profile: null,
  },
];

export const SAMPLE_DS_REQUESTS: StaffDropshipRequest[] = [
  {
    rfq_id: 'rfq-ds-1',
    rfq_code: 'RFQ-1091',
    title: 'Portable espresso maker travel kit',
    rfq_status: 'submitted',
    merchant_label: 'Anna Home Trading',
    org_name: 'Anna Home Trading',
    product_link: 'https://example.com/espresso-kit',
    category_label: 'Kitchen & Coffee',
    monthly_volume_band: '200–500',
    ship_to_countries: ['AE', 'GB', 'US'],
    wants_brand: true,
    quoted_landed_cents: null,
    quoted_country: null,
    created_dropship_product_id: null,
    created_at: '2026-11-26T14:20:00Z',
    target_landed_cents: null,
    details: '[Dropship product request]\nMatte black finish requested, USB-C rechargeable 18650 cell.',
    org_kyc_status: 'verified',
    updated_at: '2026-11-26T14:20:00Z',
  },
  {
    rfq_id: 'rfq-ds-2',
    rfq_code: 'RFQ-1084',
    title: 'Ceramic pour-over dripper',
    rfq_status: 'quoted',
    merchant_label: 'Nordic Living AB',
    org_name: 'Nordic Living AB',
    product_link: null,
    category_label: 'Drinkware',
    monthly_volume_band: '100–200',
    ship_to_countries: ['SE', 'DE'],
    wants_brand: false,
    quoted_landed_cents: 1840,
    quoted_country: 'DE',
    created_dropship_product_id: 'p1',
    created_at: '2026-11-22T09:00:00Z',
    target_landed_cents: 2100,
    details: null,
    org_kyc_status: 'verified',
    updated_at: '2026-11-24T11:30:00Z',
  },
];

export const SAMPLE_DUTY_VERSIONS: DutyVersion[] = [
  {
    id: 'dv-1',
    version: 3,
    status: 'active',
    note: 'Q4 UAE and EU VAT confirmation',
    effective_from: '2026-11-01T00:00:00Z',
    created_by: 'u-1',
    created_by_name: 'Priya Shah',
    submitted_by: 'u-1',
    submitted_by_name: 'Priya Shah',
    submitted_at: '2026-10-30T10:00:00Z',
    activated_by_name: 'Ashif Abdul',
    created_at: '2026-10-29T10:00:00Z',
    entries: 3,
    confirmed: 2,
  },
];

export const SAMPLE_DUTY_ENTRIES: DutyEntry[] = [
  {
    id: 'de-1',
    version_id: 'dv-1',
    country: 'AE',
    hs_prefix: null,
    duty_bp: 500,
    tax_bp: 500,
    de_minimis_cents: 81_700,
    de_minimis_applies_to: 'all',
    source: 'https://www.fca.gov.ae/customs-tariff',
    status: 'confirmed',
    edited_by: 'u-1',
  },
  {
    id: 'de-2',
    version_id: 'dv-1',
    country: 'GB',
    hs_prefix: '9405',
    duty_bp: 270,
    tax_bp: 2000,
    de_minimis_cents: 17_200,
    de_minimis_applies_to: 'duty_only',
    source: 'https://www.trade-tariff.service.gov.uk',
    status: 'verify',
    edited_by: 'u-2',
  },
  {
    id: 'de-3',
    version_id: 'dv-1',
    country: 'KW',
    hs_prefix: null,
    duty_bp: null,
    tax_bp: null,
    de_minimis_cents: 0,
    de_minimis_applies_to: 'all',
    source: null,
    status: 'needs_data',
    edited_by: null,
  },
];

export const SAMPLE_CUSTOMS_POLICIES: CustomsPolicy[] = [
  {
    id: 'cp-1',
    version: 2,
    block_below_pct: 40,
    shipping_in_declared_value: 'follow_destination',
    status: 'active',
    note: 'Block if declared buyer price is below 40% of reference value',
    proposed_by: 'u-1',
    proposed_by_name: 'Priya Shah',
    approved_by_name: 'Ashif Abdul',
    effective_from: '2026-11-01T00:00:00Z',
    reject_reason: null,
    created_at: '2026-10-28T09:00:00Z',
  },
];

export const SAMPLE_COMPLETENESS: DataCompleteness = { published: 42, hs_verified: 39, weight_and_box: 41 };

export const SAMPLE_RATE_CARDS: RateCard[] = [
  {
    id: 'rc-1',
    carrier_code: 'yunexpress',
    carrier_name: 'YunExpress',
    method: 'standard',
    carrier_service_code: 'YTH-STD',
    service_label: 'YunExpress Tracked Line',
    country: 'AE',
    base_cents: 420,
    per_100g_cents: 95,
    step_g: 100,
    max_weight_g: 5000,
    volumetric_divisor: 5000,
    days_min: 6,
    days_max: 9,
    allows_battery: true,
    allows_liquid: false,
    allows_magnet: true,
    allows_powder: false,
    fuel_surcharge_bp: 500,
    remote_area_fee_cents: null,
    version: 4,
    active: true,
    used_count: 142,
    effective_from: '2026-11-01T00:00:00Z',
    import_id: 'ri-1',
    proposed_by_name: 'Priya Shah',
    approved_by_name: 'Ashif Abdul',
  },
];

export const SAMPLE_RATE_IMPORTS: RateImport[] = [
  {
    id: 'ri-2',
    source: 'csv',
    file_name: 'yunexpress-q4-gcc.csv',
    status: 'pending_approval',
    note: 'New KW standard lane weights',
    rows: [
      {
        carrier_code: 'yunexpress',
        method: 'standard',
        carrier_service_code: 'YTH-KW',
        service_label: 'YunExpress Kuwait Line',
        country: 'KW',
        base_cents: 510,
        per_100g_cents: 110,
        step_g: 100,
        max_weight_g: 5000,
        volumetric_divisor: 5000,
        days_min: 7,
        days_max: 11,
        allows_battery: true,
        allows_liquid: false,
        allows_magnet: true,
        allows_powder: false,
        fuel_surcharge_bp: 600,
        remote_area_fee_cents: null,
      },
    ],
    replace_keys: [],
    counts: { rows_in_file: 1, new: 1, changed: 0, unchanged: 0, errors: 0 },
    errors: [],
    proposed_by: 'u-other',
    proposed_by_name: 'Priya Shah',
    submitted_at: '2026-11-26T16:10:00Z',
    decided_by_name: null,
    decided_at: null,
    reject_reason: null,
    created_at: '2026-11-26T16:00:00Z',
  },
];

export const SAMPLE_FEE_VERSIONS: FeeVersion[] = [
  {
    id: 'fv-1',
    version: 2,
    status: 'active',
    pick_pack_first_cents: 150,
    pick_pack_extra_cents: 45,
    packaging_cents: 35,
    storage_per_cbm_day_cents: 120,
    return_handling_cents: 250,
    branded_packaging_cents: null,
    insurance_bp: 150,
    weigh_tolerance_g: 25,
    weigh_tolerance_pct: 5,
    dispute_window_days: 7,
    effective_from: '2026-10-15T00:00:00Z',
    superseded_at: null,
    note: 'Baseline launch tariff',
    proposed_by: 'u-other',
    proposed_by_name: 'Priya Shah',
    approved_by_name: 'Ashif Abdul',
    created_at: '2026-10-14T10:00:00Z',
  },
];

export const SAMPLE_MARKUP: MarkupPage = {
  pct: null,
  can_propose: true,
  can_approve: true,
  me: 'sample-admin',
  pending: null,
  history: [],
};

export const SAMPLE_PROBLEMS_BOARD: StaffBoard = {
  can_edit: true,
  can_approve: true,
  approval_limit_cents: 100_000,
  open: [
    {
      id: 'case-1',
      code: 'CLM-00018',
      store_order_id: 'so-1',
      kind: 'damaged',
      status: 'reported',
      merchant_choice: 'reship',
      description: 'Outer carton dented and glass inner broken on arrival.',
      return_to: null,
      return_reason: null,
      return_units: [],
      return_tracking: null,
      carrier_claim_ref: null,
      outcome: null,
      outcome_message: null,
      refund_cents: null,
      refund_destination: null,
      decided_at: null,
      created_at: '2026-11-26T08:00:00Z',
      history: [{ step: 'opened', text: 'Merchant submitted claim with 2 photos', at: '2026-11-26T08:00:00Z' }],
      order_number: 'DSO-000412',
      external_order_name: '#1049',
      reship: null,
      credit_note: null,
      ticket: { id: 't-1', code: 'SUP-0118', status: 'open' },
      photos: [],
      warehouse_return: null,
      photo_urls: [],
      merchant: 'Anna Home Trading',
      org_id: 'org-1',
      suggested_refund_cents: 2195,
      refund_cap_cents: 2195,
      order_total_cents: 2195,
      payment_option: 'wallet',
      protected_open: true,
      ticket_sla_due_at: '2026-11-28T08:00:00Z',
      ticket_owner: 'Riya Patel',
      wh_return_id: null,
      approval: null,
    },
  ],
  done: [],
  reweigh_candidates: [],
  reweigh_disputes: [],
};

export const SAMPLE_APPROVALS_PAGE: ApprovalsPage = {
  counts: { review: 2, changes: 1, approved: 14, rejected: 0 },
  rules: { price_auto_pct: 5, ship_within_days: 3, price_cum_30d_pct: 10 },
  rows: [
    {
      id: 'sub-1',
      kind: 'new_product',
      status: 'submitted',
      summary: 'Ceramic travel mug 400 ml · 2 variants',
      row_count: null,
      supplier_code: 'SUP-NB-004',
      supplier_name: 'Ningbo Apex Craftwares Ltd.',
      created_at: '2026-11-26T10:30:00Z',
      updated_at: '2026-11-26T10:30:00Z',
    },
  ],
};

export const SAMPLE_APPROVAL_DETAIL: ApprovalDetail = {
  ...SAMPLE_APPROVALS_PAGE.rows[0],
  payload: {
    name: 'Ceramic travel mug 400 ml',
    supplier_sku: 'NB-CM-400',
    variants: [
      { option: 'Matte Sand', sku: 'NB-CM-400-SND', cost_cents: 580, stock: 240, weight_g: 390 },
      { option: 'Slate Blue', sku: 'NB-CM-400-BLU', cost_cents: 580, stock: 180, weight_g: 390 },
    ],
    package: { weight_g: 440, length_cm: 12, width_cm: 12, height_cm: 18 },
    customs: { hs_code: '6912.00', origin: 'CN', battery: false, liquid: false },
    images: ['https://example.com/mug-1.jpg'],
  },
  checks: {},
  review_note: null,
  product_ids: [],
  auto: { ids_unique: true, hs_present: true, size_present: true, images_present: true },
};

export const SAMPLE_STAFF_SUPPLIERS: StaffSuppliers = {
  suppliers: [
    {
      id: 'sup-2',
      code: 'SUP-NB-004',
      name: 'Ningbo Apex Craftwares Ltd.',
      verified: true,
      portal_on: true,
      portal_user: 'ops@apexcraft.example',
      products: 18,
      open_orders: 2,
      in_review: 1,
    },
  ],
  link_candidates: [],
  unassigned: [
    { id: 'ord-u1', order: 'DSO-000430', country: 'DE', created_at: '2026-11-26T11:00:00Z', suppliers: 'SUP-NB-004', mixed: false },
  ],
  partner_orders: [],
};

export const SAMPLE_PARTNERS: PartnersPage = {
  plan_fees_on: false,
  can_edit: true,
  can_rules: true,
  default_rule: { kind: 'percent_of_plan_fee', rate_bps: 1000, fixed_cents: null, months: 6, payout: 'monthly' },
  partners: [
    {
      id: 'pt-1',
      code: 'PRT-001',
      name: 'Emirates Commerce Guild',
      kind: 'agency',
      status: 'active',
      contact_email: 'partners@ecg.example',
      contact_name: 'Tariq Hassan',
      invited_at: '2026-10-05T09:00:00Z',
      merchants: 1,
      earned_cents: 0,
      rule: null,
    },
  ],
  merchants: [
    { partner_id: 'pt-1', org_id: 'org-1', name: 'Anna Home Trading', attached_at: '2026-10-12T10:00:00Z', earned_cents: 0 },
  ],
  available_merchants: [{ id: 'org-2', name: 'Gulf Home Supplies LLC' }],
};

export const SAMPLE_INVOICES: InvoicesPage = {
  entity: {
    code: 'OCT-DXB',
    legal_name: 'Octopus Dropship FZCO',
    tax_id: 'TRN-100492817200003',
    registered_in: 'AE',
    currency: 'USD',
  },
  rows: [
    {
      id: 'inv-1',
      number: 'OCT-DS-2026-0041',
      type: 'commercial_invoice',
      created_at: '2026-11-24T12:00:00Z',
      amount_cents: 2195,
      currency: 'USD',
      status: 'paid',
      kind: 'order',
      merchant: 'Anna Home Trading',
    },
    {
      id: 'inv-2',
      number: 'CN-DS-2026-0003',
      type: 'credit_note',
      created_at: '2026-11-25T15:00:00Z',
      amount_cents: 1200,
      currency: 'USD',
      status: 'issued',
      kind: 'refund',
      merchant: 'Anna Home Trading',
    },
  ],
  limit: 200,
};

export const SAMPLE_DOCS: DocsPage = {
  can_edit: true,
  docs: [
    {
      id: 'doc-1',
      kind: 'test_report',
      title: 'UN38.3 Battery Test Report',
      doc_number: 'UN383-2026-881',
      issuer: 'SGS Shenzhen',
      status: 'verified',
      effective_status: 'verified',
      expires_on: '2027-06-30',
      mime: 'application/pdf',
      size_bytes: 248_192,
      review_note: null,
      created_at: '2026-10-18T08:30:00Z',
      product_id: 'p2',
      product: 'Magnetic desk lamp USB-C',
      model_no: 'DS-000112',
      supplier_code: 'SUP-SZ-019',
    },
  ],
  products: [
    { id: 'p1', model_no: 'DS-000108', title: 'Insulated travel tumbler 600 ml' },
    { id: 'p2', model_no: 'DS-000112', title: 'Magnetic desk lamp USB-C' },
  ],
};

import type { PricingDepartment } from './types';
import { PRICING_RATE_STATUSES } from './types';
import { GOVERNANCE_COLUMNS, zonedDateTimeToUtcIso, type GovernedTableMeta, type VersionRecord } from './versions';

/**
 * Pure schema-driven typed metadata, unit vocabulary, CHECK validation, tier validation,
 * and status-chip helpers for all 26 Pricing v2 governed rate tables.
 * Rate-free: zero commercial values or operating-expense literals anywhere.
 */

export const PRICING_VALID_UNITS = [
  'unset',
  'per_rfq',
  'per_request',
  'per_line',
  'per_order',
  'per_item',
  'per_unit',
  'per_carton',
  'per_pallet',
  'per_pallet_month',
  'per_cbm_month',
  'per_cbm_day',
  'per_bin_day',
  'per_kg',
  'per_100g',
  'per_step_g',
  'per_day',
  'per_person_day',
  'per_traveller_day',
  'per_trip',
  'per_month',
  'per_year',
  'per_sku',
  'per_asset',
  'per_package',
  'per_certificate',
  'per_revision',
  'per_drawing',
  'per_colour',
  'per_label',
  'per_kitting_order',
  'per_component',
  'per_disposal',
  'per_click',
  'percentage_bp',
  'fixed_flat',
  'per_transaction',
  'per_payout',
  'per_milestone',
  'per_document',
  'per_account',
  'per_store',
  'per_seat',
  'per_import',
] as const;

export type PricingValidUnit = (typeof PRICING_VALID_UNITS)[number];

export const UNIT_LABELS: Record<string, string> = {
  unset: 'Unset (no billing unit)',
  per_rfq: 'Per RFQ',
  per_request: 'Per request',
  per_line: 'Per line item',
  per_order: 'Per order',
  per_item: 'Per item',
  per_unit: 'Per unit',
  per_carton: 'Per carton (receiving / label)',
  per_pallet: 'Per pallet (receiving)',
  per_pallet_month: 'Per pallet per month (3PL monthly)',
  per_cbm_month: 'Per CBM (m³) per month (3PL monthly)',
  per_cbm_day: 'Per CBM (m³) per day (Private stock daily)',
  per_bin_day: 'Per bin per day (Daily bin)',
  per_kg: 'Per kg',
  per_100g: 'Per 100 g',
  per_step_g: 'Per weight step (g)',
  per_day: 'Per day',
  per_person_day: 'Per person-day',
  per_traveller_day: 'Per traveller-day',
  per_trip: 'Per trip',
  per_month: 'Per month',
  per_year: 'Per year',
  per_sku: 'Per SKU',
  per_asset: 'Per media asset',
  per_package: 'Per package',
  per_certificate: 'Per certificate',
  per_revision: 'Per revision',
  per_drawing: 'Per drawing',
  per_colour: 'Per colour',
  per_label: 'Per label',
  per_kitting_order: 'Per kitting order',
  per_component: 'Per kitting component',
  per_disposal: 'Per disposal',
  per_click: 'Per click',
  percentage_bp: 'Percentage (basis points, bp)',
  fixed_flat: 'Fixed flat fee',
  per_transaction: 'Per transaction',
  per_payout: 'Per payout',
  per_milestone: 'Per milestone',
  per_document: 'Per document',
  per_account: 'Per account / month',
  per_store: 'Per connected store',
  per_seat: 'Per seat',
  per_import: 'Per product import',
};

export const STORAGE_UNIT_OPTIONS = [
  'per_pallet_month',
  'per_cbm_month',
  'per_cbm_day',
  'per_bin_day',
] as const;

export function storageUnitLabel(unit: string | null | undefined): string | null {
  switch (unit) {
    case 'per_pallet_month':
      return 'Per pallet per month (3PL monthly)';
    case 'per_cbm_month':
      return 'Per CBM per month (3PL monthly)';
    case 'per_cbm_day':
      return 'Per CBM per day (Private stock daily)';
    case 'per_bin_day':
      return 'Per bin per day (Daily bin)';
    default:
      return null;
  }
}

export const PRICING_VALID_ROUNDINGS = [
  'half_up',
  'ceil_step',
  'floor',
  'exact_intermediate',
  'none',
] as const;

export const RATE_DEPARTMENT_CODES = [
  'SRC',
  'MMB',
  'POOL',
  'TK',
  '3PL',
  'SHIP',
  'DS',
  'ADS',
  'SAAS',
  'WALLET',
  'PLATFORM',
] as const;

export type RateDepartmentCode = (typeof RATE_DEPARTMENT_CODES)[number];

export interface RateDepartmentInfo {
  code: RateDepartmentCode;
  name: string;
  description: string;
  legacyHref: string;
  legacyLabel: string;
}

export const RATE_DEPARTMENT_INFO: Record<RateDepartmentCode, RateDepartmentInfo> = {
  SRC: {
    code: 'SRC',
    name: 'Sourcing & Services',
    description: 'Service request fees (RFQ, sample, QC, audit, cert, media, docs) & purchasing commissions with tier brackets.',
    legacyHref: '/admin/services',
    legacyLabel: 'Services & charges',
  },
  MMB: {
    code: 'MMB',
    name: 'Make My Brand',
    description: 'Artwork packages, revisions, custom packaging setup/MOQ, pack labour, and physical branding methods.',
    legacyHref: '/admin/brand-projects',
    legacyLabel: 'Brand projects',
  },
  POOL: {
    code: 'POOL',
    name: 'MOQ Pools',
    description: 'Group-buy pool participation fees, deposit/balance split (sum = 10000 bp), margin floors, and pledge expiry.',
    legacyHref: '/admin/pools',
    legacyLabel: 'Group buying',
  },
  TK: {
    code: 'TK',
    name: 'Turnkey & China Visits',
    description: 'Turnkey stage fees, drawings, inspections, Visit China rules, and role-based person-day & overtime rates.',
    legacyHref: '/admin/turnkey?tab=services',
    legacyLabel: 'Turnkey fees',
  },
  '3PL': {
    code: '3PL',
    name: 'Warehouse (3PL)',
    description: '3PL service rates (carton vs pallet receiving; monthly pallet/CBM vs daily bin storage), ageing tiers, special storage classes, and materials.',
    legacyHref: '/office/warehouse/rates',
    legacyLabel: 'Client rates (3PL)',
  },
  SHIP: {
    code: 'SHIP',
    name: 'Shipping, Surcharges & Insurance',
    description: 'Carrier rate versions (step weight & volumetric divisor), remote postcodes, peak surcharges, and cargo insurance.',
    legacyHref: '/office/shipping/rates',
    legacyLabel: 'Shipping rates',
  },
  DS: {
    code: 'DS',
    name: 'Dropshipping & Partners',
    description: 'Dropship pick/pack/packaging fees, daily CBM private-stock storage, reweigh tolerances, and sales partner commissions.',
    legacyHref: '/office/warehouse/fees',
    legacyLabel: 'Fees and plans',
  },
  ADS: {
    code: 'ADS',
    name: 'Advertising',
    description: 'CPC placement floors/caps and daily/total campaign budget bounds.',
    legacyHref: '/admin/ads',
    legacyLabel: 'Advertising',
  },
  SAAS: {
    code: 'SAAS',
    name: 'SaaS & Subscription Plans',
    description: 'Unified monthly/annual plan pricing, seat/store/import/order/AI/RFQ limits, and overage unit rates.',
    legacyHref: '/admin/finance/saas',
    legacyLabel: 'SaaS billing',
  },
  WALLET: {
    code: 'WALLET',
    name: 'Wallet, FX & Payment Processors',
    description: 'Multi-currency FX exchange rates & spreads, and strictly internal payment processor / bank cost tables.',
    legacyHref: '/admin/settings/payment',
    legacyLabel: 'Payment settings',
  },
  PLATFORM: {
    code: 'PLATFORM',
    name: 'Platform Rules, Contracts, Promos & Bounds',
    description: 'Global commercial rule defaults, inter-division transfer pricing, customer contracts, promotions, and min/max charge bounds.',
    legacyHref: '/admin/pricing/versions',
    legacyLabel: 'Versions (all)',
  },
};

export function normalizeRateDepartment(val: string | null | undefined): RateDepartmentCode | null {
  const up = (val ?? '').trim().toUpperCase();
  return (RATE_DEPARTMENT_CODES as readonly string[]).includes(up) ? (up as RateDepartmentCode) : null;
}

export function rateDepartmentForPricingDept(dept: PricingDepartment): RateDepartmentCode {
  return dept;
}

export type FieldKind =
  | 'rate_status'
  | 'currency'
  | 'country'
  | 'unit'
  | 'storage_unit'
  | 'storage_unit_label'
  | 'rounding_code'
  | 'accounting_code'
  | 'enum'
  | 'minor'
  | 'bp'
  | 'int'
  | 'decimal'
  | 'bool'
  | 'uuid'
  | 'timestamptz'
  | 'timezone'
  | 'text'
  | 'text_array';

export type FieldGroup = 'governance' | 'scope' | 'rate' | 'window';

export interface RateFieldSchema {
  key: string;
  label: string;
  kind: FieldKind;
  group: FieldGroup;
  udtName: string;
  unitHint?: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  exclusiveMin?: number;
  scale?: number;
  required?: boolean;
  readOnly?: boolean;
  nullable?: boolean;
  defaultValue?: string;
  hint?: string;
}

export interface GovernedRateTableSchema {
  tableName: string;
  department: RateDepartmentCode;
  title: string;
  description: string;
  unitCallout?: string;
  defaultUnit: string;
  defaultRounding: string;
  tierTable?: 'service_rate_tiers' | 'purchasing_commission_tiers';
  internalCostOnly?: boolean;
  shapeMode: 'standard' | 'custom_coal' | 'charge_bounds' | 'fx' | 'commercial_rules';
  shapeAmountFields?: readonly string[];
  shapeBpFields?: readonly string[];
  fields: readonly RateFieldSchema[];
}

export interface ServiceRateTierInput {
  min_qty: string;
  max_qty: string;
  amount_minor: string;
  rate_bp: string;
  currency: string;
}

export interface PurchasingCommissionTierInput {
  min_order_value_minor: string;
  max_order_value_minor: string;
  amount_minor: string;
  rate_bp: string;
  floor_amount_minor: string;
  currency: string;
}

const f = (
  key: string,
  label: string,
  kind: FieldKind,
  group: FieldGroup,
  extra: Partial<Omit<RateFieldSchema, 'key' | 'label' | 'kind' | 'group'>> = {},
): RateFieldSchema => ({
  key,
  label,
  kind,
  group,
  udtName:
    kind === 'minor'
      ? 'int8'
      : kind === 'bp' || kind === 'int'
        ? 'int4'
        : kind === 'decimal'
          ? 'numeric'
          : kind === 'bool'
            ? 'bool'
            : kind === 'uuid'
              ? 'uuid'
              : kind === 'timestamptz'
                ? 'timestamptz'
                : kind === 'rate_status'
                  ? 'pricing_rate_status'
                  : kind === 'text_array'
                    ? '_text'
                    : 'text',
  nullable: true,
  ...extra,
});

const commonHead = (opts: {
  defaultUnit: string;
  defaultRounding?: string;
  defaultAccountingCode?: string;
  storageUnitOptions?: readonly string[];
  defaultStorageUnit?: string;
  internalCostOnly?: boolean;
}): RateFieldSchema[] => {
  const fields: RateFieldSchema[] = [
    f('rate_status', 'Rate status', 'rate_status', 'governance', {
      options: opts.internalCostOnly ? ['INTERNAL_COST', 'UNSET', 'DISABLED'] : PRICING_RATE_STATUSES,
      nullable: false,
      defaultValue: opts.internalCostOnly ? 'INTERNAL_COST' : 'UNSET',
      hint: 'UNSET = NULL -> QUOTE_REQUIRED. FIXED/USAGE with 0 = FREE.',
    }),
    f('currency', 'Currency (ISO-3)', 'currency', 'governance', {
      udtName: 'bpchar',
      nullable: false,
      defaultValue: 'USD',
      unitHint: 'ISO-3',
    }),
    f('unit', 'Billing unit', 'unit', 'governance', {
      options: PRICING_VALID_UNITS,
      nullable: false,
      defaultValue: opts.defaultUnit,
      unitHint: UNIT_LABELS[opts.defaultUnit] ?? opts.defaultUnit,
    }),
  ];

  if (opts.storageUnitOptions) {
    const defSu = opts.defaultStorageUnit ?? opts.storageUnitOptions[0] ?? 'per_pallet_month';
    fields.push(
      f('storage_unit', 'Storage billing unit', 'storage_unit', 'governance', {
        options: opts.storageUnitOptions,
        nullable: false,
        defaultValue: defSu,
        unitHint: storageUnitLabel(defSu) ?? defSu,
        hint: 'Monthly 3PL (per pallet / per CBM per month) vs Daily private stock (per CBM per day) or Daily bin.',
      }),
      f('storage_unit_label', 'Storage unit label (DB synced)', 'storage_unit_label', 'governance', {
        readOnly: true,
        nullable: false,
        defaultValue: storageUnitLabel(defSu) ?? '',
        hint: 'Automatically synced by trigger sync_pricing_storage_unit_label().',
      }),
    );
  }

  fields.push(
    f('rounding_code', 'Rounding rule', 'rounding_code', 'governance', {
      options: PRICING_VALID_ROUNDINGS,
      nullable: false,
      defaultValue: opts.defaultRounding ?? 'half_up',
    }),
    f('accounting_code', 'GL accounting code', 'accounting_code', 'governance', {
      defaultValue: opts.defaultAccountingCode ?? '',
      hint: 'Lowercase alphanumeric + underscore/colon, e.g. rev:services',
    }),
    f('customer_visible', 'Customer visible when active & published', 'bool', 'governance', {
      nullable: false,
      defaultValue: 'false',
      readOnly: Boolean(opts.internalCostOnly),
      hint: opts.internalCostOnly
        ? 'Blocked: INTERNAL_COST records are never customer-visible or published.'
        : 'Only published + active + customer_visible rows appear in customer projections.',
    }),
    f('effective_from', 'Effective from (UTC ISO or local)', 'timestamptz', 'window'),
    f('effective_to', 'Effective to (exclusive)', 'timestamptz', 'window'),
    f('effective_timezone', 'Effective timezone (local input & schedule)', 'timezone', 'window', {
      nullable: false,
      defaultValue: 'UTC',
      hint: 'Converts local effective dates above to UTC; persisted via Schedule / Approve in Versions.',
    }),
  );

  return fields;
};

const commonRateBase = (): RateFieldSchema[] => [
  f('amount_minor', 'Base amount (minor units)', 'minor', 'rate', { min: 0, unitHint: 'minor units (0 = FREE)' }),
  f('rate_bp', 'Percentage rate (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp (100 bp = 1%)' }),
  f('min_amount_minor', 'Minimum charge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
  f('max_amount_minor', 'Maximum charge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units (>= min)' }),
];

const DIVISIONS_10 = ['SRC', 'MMB', 'POOL', 'TK', '3PL', 'SHIP', 'DS', 'ADS', 'SAAS', 'WALLET'] as const;
const DIVISIONS_ALL_6 = ['ALL', 'DS', 'SRC', 'TK', '3PL', 'SHIP'] as const;
const DIVISIONS_9 = ['SRC', 'MMB', 'POOL', 'TK', '3PL', 'SHIP', 'DS', 'ADS', 'SAAS'] as const;
const FREIGHT_MODES = ['parcel', 'air_freight', 'sea_fcl', 'sea_lcl', 'express_courier', 'rail', 'truck'] as const;
const SHIP_METHODS = ['economy', 'standard', 'express'] as const;
const RESET_PERIODS = ['none', 'daily', 'weekly', 'monthly', 'quarterly', 'annual', 'lifetime'] as const;

export const GOVERNED_RATE_TABLE_SCHEMAS: Record<string, GovernedRateTableSchema> = {
  service_rate_versions: {
    tableName: 'service_rate_versions',
    department: 'SRC',
    title: 'Service Rate Versions',
    description: 'Unified versioned service fees (RFQ, sample, QC, factory audit, certification, media, shipping docs, standalone Visit China).',
    unitCallout: 'Supports FIXED / USAGE (0 = FREE), PERCENTAGE, TIERED (via service_rate_tiers), QUOTE_REQUIRED, and UNSET.',
    defaultUnit: 'unset',
    defaultRounding: 'half_up',
    tierTable: 'service_rate_tiers',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'priority_surcharge_minor', 'special_line_minor', 'credit_unit_value_minor', 'per_manday_minor', 'per_sku_minor', 'per_asset_minor', 'package_minor'],
    shapeBpFields: ['rate_bp', 'priority_surcharge_bp', 'sample_credit_max_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'unset' }),
      f('service_code', 'Service code', 'enum', 'scope', {
        options: [
          '', 'rfq', 'sample', 'qc', 'factory_audit', 'certification', 'media',
          'media_photo', 'media_video', 'media_package', 'dropship_request',
          'doc_coo', 'doc_legalization', 'doc_export_decl', 'doc_bl_amendment',
          'visit_china_standalone', '3pl', 'dropship',
        ],
      }),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_10] }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('rfq_tier', 'RFQ tier', 'enum', 'scope', { options: ['', 'standard', 'special', 'priority'] }),
      f('location_tier', 'Audit location tier', 'enum', 'scope', { options: ['', 'local_factory', 'province', 'remote_province', 'cross_border'] }),
      f('certificate_scope', 'Certificate scope', 'enum', 'scope', { options: ['', 'doc_check', 'lab_test', 'compliance_audit', 'market_clearance'] }),
      f('media_scope', 'Media scope', 'enum', 'scope', { options: ['', 'photo', 'video', 'photo_video_package', 'lifestyle'] }),
      ...commonRateBase(),
      f('priority_surcharge_minor', 'Priority surcharge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / RFQ' }),
      f('priority_surcharge_bp', 'Priority surcharge (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('special_line_minor', 'Special line surcharge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / line' }),
      f('included_lines_cap', 'Included lines cap', 'int', 'rate', { min: 0, unitHint: 'lines' }),
      f('trial_allowance_lifetime', 'Lifetime trial RFQ allowance', 'int', 'rate', { min: 0, unitHint: 'RFQs (lifetime)' }),
      f('allowance_reset_period', 'Allowance reset period', 'enum', 'rate', { options: ['', ...RESET_PERIODS] }),
      f('credit_unit_value_minor', 'Credit unit value (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / credit' }),
      f('sample_credit_eligible', 'Sample credit eligible', 'bool', 'rate', { nullable: false, defaultValue: 'false' }),
      f('sample_credit_max_bp', 'Sample credit max (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('sample_max_qty', 'Sample max quantity', 'int', 'rate', { min: 1, unitHint: 'units (>= 1)' }),
      f('per_manday_minor', 'QC / Audit per man-day (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / person-day' }),
      f('per_sku_minor', 'Media per SKU (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / SKU' }),
      f('per_asset_minor', 'Media per asset (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / asset' }),
      f('package_minor', 'Media package (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / package' }),
    ],
  },

  purchasing_commission_versions: {
    tableName: 'purchasing_commission_versions',
    department: 'SRC',
    title: 'Purchasing Commission Versions',
    description: 'Sourcing purchasing commission rules (percentage bp, flat, max_of, sum, or tiered order-value brackets).',
    defaultUnit: 'percentage_bp',
    defaultRounding: 'half_up',
    tierTable: 'purchasing_commission_tiers',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'percentage_bp' }),
      f('org_id', 'Customer organization ID (UUID)', 'uuid', 'scope'),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_10] }),
      f('category_id', 'Product category ID (UUID)', 'uuid', 'scope'),
      f('commission_mode', 'Commission mode', 'enum', 'scope', { options: ['', 'bp', 'flat', 'max_of', 'sum', 'tiered'] }),
      ...commonRateBase(),
      f('min_order_value_minor', 'Min order value (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('max_order_value_minor', 'Max order value (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units (>= min)' }),
      f('min_margin_bp', 'Minimum margin floor (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp (staff floor)' }),
      f('disclose_to_customer', 'Disclose commission line to customer', 'bool', 'rate', { nullable: false, defaultValue: 'false' }),
    ],
  },

  brand_rate_versions: {
    tableName: 'brand_rate_versions',
    department: 'MMB',
    title: 'Make My Brand Rate Versions',
    description: 'Artwork package vs standalone fees, logo-only fees, revisions, custom packaging setup/MOQ, pack labour, and deposit %.',
    defaultUnit: 'per_package',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: [
      'amount_minor', 'artwork_package_minor', 'artwork_standalone_minor', 'logo_only_minor',
      'extra_revision_minor', 'custom_packaging_setup_minor', 'custom_packaging_unit_minor',
      'pack_labour_unit_minor', 'pack_labour_base_minor', 'sample_setup_minor',
    ],
    shapeBpFields: ['rate_bp', 'deposit_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'per_package' }),
      f('product_id', 'Product ID (UUID)', 'uuid', 'scope'),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', 'MMB', 'SRC', 'DS'] }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('plan_code', 'Plan code', 'text', 'scope'),
      ...commonRateBase(),
      f('artwork_package_minor', 'Artwork package fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / package' }),
      f('artwork_standalone_minor', 'Artwork standalone fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / standalone' }),
      f('logo_only_minor', 'Logo-only fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('included_revisions', 'Included revisions', 'int', 'rate', { min: 0, unitHint: 'revisions' }),
      f('extra_revision_minor', 'Extra revision fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / revision' }),
      f('custom_packaging_setup_minor', 'Custom packaging setup (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor (one-off)' }),
      f('custom_packaging_unit_minor', 'Custom packaging per unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('custom_packaging_moq', 'Custom packaging MOQ', 'int', 'rate', { min: 1, unitHint: 'units (>= 1)' }),
      f('pack_labour_base_minor', 'Pack labour base (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('pack_labour_unit_minor', 'Pack labour per unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('sample_setup_minor', 'MMB sample setup (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / sample' }),
      f('deposit_bp', 'Deposit percentage (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
    ],
  },

  brand_method_rates: {
    tableName: 'brand_method_rates',
    department: 'MMB',
    title: 'Physical Branding Method Rates',
    description: 'Per-method branding pricing (pad, laser, UV, screen, emboss, woven label, box, sticker) with setup plate, unit, colour, and lead days.',
    defaultUnit: 'per_unit',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'setup_plate_minor', 'per_unit_minor', 'per_colour_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'per_unit' }),
      f('method_code', 'Branding method', 'enum', 'scope', {
        options: ['', 'pad', 'laser', 'uv', 'screen', 'emboss', 'deboss', 'woven_label', 'heat_transfer', 'box', 'inserts', 'sticker', 'custom'],
      }),
      f('packaging_kind', 'Packaging kind', 'enum', 'scope', {
        options: ['', 'standard', 'colour_box', 'gift_box', 'custom_mailer', 'polybag'],
      }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      ...commonRateBase(),
      f('setup_plate_minor', 'Setup / plate fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor (one-off)' }),
      f('per_unit_minor', 'Per unit charge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('per_colour_minor', 'Per colour charge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / colour' }),
      f('min_qty', 'Minimum quantity (MOQ)', 'int', 'rate', { min: 1, unitHint: 'units (>= 1)' }),
      f('extra_lead_days', 'Extra lead days', 'int', 'rate', { min: 0, unitHint: 'days' }),
    ],
  },

  pool_rate_versions: {
    tableName: 'pool_rate_versions',
    department: 'POOL',
    title: 'MOQ Pool Rate Versions',
    description: 'Pool participation fee, deposit/balance split (must sum to 10000 bp when both set), minimum margin floor, and pledge/balance windows.',
    defaultUnit: 'percentage_bp',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'participation_fee_minor'],
    shapeBpFields: ['rate_bp', 'deposit_bp', 'balance_bp', 'min_margin_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'percentage_bp' }),
      f('product_id', 'Product ID (UUID)', 'uuid', 'scope'),
      f('category_id', 'Category ID (UUID)', 'uuid', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      ...commonRateBase(),
      f('participation_fee_minor', 'Participation fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pledge' }),
      f('deposit_bp', 'Deposit share (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (deposit + balance = 10000)' }),
      f('balance_bp', 'Balance share (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (deposit + balance = 10000)' }),
      f('min_margin_bp', 'Min margin floor (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('enforce_max_unit_price', 'Enforce pledge max unit price guard', 'bool', 'rate', { nullable: false, defaultValue: 'true' }),
      f('pledge_expiry_minutes', 'Pledge expiry (minutes)', 'int', 'rate', { min: 0, unitHint: 'minutes' }),
      f('balance_due_hours', 'Balance payment due window (hours)', 'int', 'rate', { min: 0, unitHint: 'hours' }),
    ],
  },

  tk_service_versions: {
    tableName: 'tk_service_versions',
    department: 'TK',
    title: 'Turnkey Service Versions',
    description: 'Turnkey consultation, layout drawings, process QC, PSI, factory audit, account manager waiver threshold, coordination/equipment markups, and Visit China.',
    defaultUnit: 'unset',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'extra_traveller_day_minor', 'extra_drawing_minor', 'extra_revision_minor', 'am_waiver_threshold_minor'],
    shapeBpFields: ['rate_bp', 'extra_drawing_bp', 'coordination_bp', 'equipment_markup_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'unset' }),
      f('service_code', 'Turnkey service code', 'enum', 'scope', {
        options: [
          '', 'consultation', 'consultation_report', 'layout_drawing', 'process_qc',
          'pre_shipment_inspection', 'factory_audit', 'account_manager', 'sourcing_quotes',
          'equipment', 'coordination', 'visit_china', 'visa_letter', 'car_driver',
          'airport_pickup', 'hotel_help',
        ],
      }),
      f('stage', 'Project stage', 'enum', 'scope', {
        options: ['', 'enquiry', 'consultation', 'design', 'sourcing', 'production_qc', 'pre_shipment', 'handover', 'trip', 'standalone'],
      }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', 'TK', 'SRC'] }),
      ...commonRateBase(),
      f('included_travellers', 'Included Visit China travellers', 'int', 'rate', { min: 0, unitHint: 'travellers' }),
      f('extra_traveller_day_minor', 'Extra traveller per day (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / traveller-day' }),
      f('free_drawings_allowance', 'Free layout drawings allowance', 'int', 'rate', { min: 0, unitHint: 'drawings' }),
      f('extra_drawing_minor', 'Extra drawing fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / drawing' }),
      f('extra_drawing_bp', 'Extra drawing % (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('extra_revision_minor', 'Extra revision fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / revision' }),
      f('coordination_bp', 'Coordination fee (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('equipment_markup_bp', 'Equipment markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('am_waiver_threshold_minor', 'Account manager waiver threshold (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor project value' }),
      f('approval_multiplier', 'Fee approval multiplier', 'decimal', 'rate', { min: 0, scale: 4, unitHint: 'multiplier (e.g. 2.0)' }),
      f('standalone_allowed', 'Allowed as standalone service request', 'bool', 'rate', { nullable: false, defaultValue: 'false' }),
    ],
  },

  tk_person_day_rates: {
    tableName: 'tk_person_day_rates',
    department: 'TK',
    title: 'Turnkey Person-Day Rates',
    description: 'Role-based person-day, overtime hourly, and travel allowance rates for Turnkey specialists, engineers, and inspectors.',
    defaultUnit: 'per_person_day',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'per_person_day' }),
      f('role_code', 'Specialist role', 'enum', 'scope', {
        options: ['', 'engineer', 'qc_inspector', 'project_manager', 'translator', 'sourcing_specialist', 'auditor'],
      }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('city', 'City', 'text', 'scope'),
      ...commonRateBase(),
      f('overtime_hourly_minor', 'Overtime hourly rate (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / hour' }),
      f('travel_allowance_day_minor', 'Travel allowance per day (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / day' }),
    ],
  },

  wh_service_rate_versions: {
    tableName: 'wh_service_rate_versions',
    department: '3PL',
    title: '3PL Service Rate Versions',
    description: 'Full Pricing v2 3PL rate card: carton vs pallet receiving, monthly pallet/CBM storage vs daily bin storage, pick/pack, counts, labels, kitting & disposals.',
    unitCallout: 'Distinguish carefully: Receiving PER CARTON vs PER PALLET; Storage PER PALLET/CBM PER MONTH (3PL) vs PER BIN PER DAY (daily bin) — separate from Dropship private stock PER CBM PER DAY.',
    defaultUnit: 'per_pallet_month',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: [
      'amount_minor', 'receiving_per_carton_minor', 'receiving_per_pallet_minor', 'checkin_per_carton_minor',
      'count_per_item_minor', 'cycle_count_per_sku_minor', 'inbound_count_per_carton_minor',
      'label_per_carton_minor', 'label_per_item_minor', 'barcode_per_unit_minor', 'relabel_per_unit_minor',
      'inbound_pickup_base_minor', 'inbound_pickup_per_cbm_minor', 'inbound_pickup_per_kg_minor',
      'storage_per_pallet_month_minor', 'storage_per_cbm_month_minor', 'storage_per_bin_day_minor',
      'pick_pack_first_minor', 'pick_pack_extra_minor', 'returns_per_item_minor',
      'kitting_order_base_minor', 'kitting_per_component_minor', 'disposal_base_minor',
      'disposal_per_unit_minor', 'disposal_per_kg_minor', 'min_monthly_minor', 'freight_pallet_base_minor',
    ],
    shapeBpFields: ['rate_bp', 'freight_postage_markup_bp'],
    fields: [
      ...commonHead({
        defaultUnit: 'per_pallet_month',
        storageUnitOptions: STORAGE_UNIT_OPTIONS,
        defaultStorageUnit: 'per_pallet_month',
      }),
      f('plan_code', '3PL plan code', 'text', 'scope'),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('org_id', 'Client organization ID (UUID)', 'uuid', 'scope'),
      ...commonRateBase(),
      f('receiving_per_carton_minor', 'Receiving per carton (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / carton' }),
      f('receiving_per_pallet_minor', 'Receiving per pallet (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pallet' }),
      f('checkin_per_carton_minor', 'Check-in per carton (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / carton' }),
      f('count_per_item_minor', 'Counting per item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / item' }),
      f('cycle_count_per_sku_minor', 'Cycle count per SKU (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / SKU' }),
      f('inbound_count_per_carton_minor', 'Inbound count per carton (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / carton' }),
      f('label_per_carton_minor', 'Label per carton (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / carton' }),
      f('label_per_item_minor', 'Label per item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / item' }),
      f('barcode_per_unit_minor', 'Barcode per unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('relabel_per_unit_minor', 'Relabel per unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('inbound_pickup_base_minor', 'Inbound pickup base (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pickup' }),
      f('inbound_pickup_per_cbm_minor', 'Inbound pickup per CBM (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / CBM' }),
      f('inbound_pickup_per_kg_minor', 'Inbound pickup per kg (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / kg' }),
      f('storage_per_pallet_month_minor', 'Storage per pallet per MONTH (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pallet / month' }),
      f('storage_per_cbm_month_minor', 'Storage per CBM per MONTH (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / CBM / month' }),
      f('storage_per_bin_day_minor', 'Storage per bin per DAY (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / bin / day' }),
      f('ageing_replace_day_threshold', 'Ageing replaces standard at day', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('pick_pack_first_minor', 'Pick & pack first item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('pick_pack_extra_minor', 'Pick & pack extra item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / extra item' }),
      f('returns_per_item_minor', 'Returns per item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / item' }),
      f('kitting_order_base_minor', 'Kitting order base (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / kitting order' }),
      f('kitting_per_component_minor', 'Kitting per component (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / component' }),
      f('disposal_base_minor', 'Stock disposal base (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / disposal' }),
      f('disposal_per_unit_minor', 'Stock disposal per unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('disposal_per_kg_minor', 'Stock disposal per kg (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / kg' }),
      f('min_monthly_minor', 'Minimum monthly charge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / month' }),
      f('freight_postage_markup_bp', '3PL postage markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('freight_pallet_base_minor', '3PL pallet freight base (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pallet' }),
    ],
  },

  wh_storage_age_tiers: {
    tableName: 'wh_storage_age_tiers',
    department: '3PL',
    title: '3PL Storage Ageing Tiers',
    description: 'Disjoint day-interval ageing surcharges or replacement rates with explicit storage_unit (per month vs per day).',
    unitCallout: 'Intervals [min_age_days, max_age_days] must not overlap across active/draft tiers in the same warehouse/plan/org/storage_unit.',
    defaultUnit: 'per_pallet_month',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'replacement_rate_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({
        defaultUnit: 'per_pallet_month',
        storageUnitOptions: STORAGE_UNIT_OPTIONS,
        defaultStorageUnit: 'per_pallet_month',
      }),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('org_id', 'Client organization ID (UUID)', 'uuid', 'scope'),
      f('rate_application_mode', 'Ageing application mode', 'enum', 'scope', {
        nullable: false,
        defaultValue: 'additive_surcharge',
        options: ['additive_surcharge', 'replace_standard_rate'],
      }),
      ...commonRateBase(),
      f('min_age_days', 'Min age (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('max_age_days', 'Max age (days, blank = open)', 'int', 'rate', { min: 0, unitHint: 'days (>= min_age_days)' }),
      f('day_threshold_replaces_standard', 'Day threshold replaces standard', 'int', 'rate', { min: 0, unitHint: 'days (min_age_days >= threshold in replace mode)' }),
      f('replacement_rate_minor', 'Replacement storage rate (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / storage unit' }),
    ],
  },

  wh_storage_class_surcharges: {
    tableName: 'wh_storage_class_surcharges',
    department: '3PL',
    title: '3PL Special Storage Class Surcharges',
    description: 'DG, battery, liquid, magnet, powder, climate-controlled, cold-chain, hazmat, and oversize storage surcharges.',
    unitCallout: 'Specify per-pallet/month, per-CBM/month, or per-CBM/day surcharges with matching storage_unit.',
    defaultUnit: 'per_pallet_month',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'surcharge_per_pallet_month_minor', 'surcharge_per_cbm_month_minor', 'surcharge_per_cbm_day_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({
        defaultUnit: 'per_pallet_month',
        storageUnitOptions: STORAGE_UNIT_OPTIONS,
        defaultStorageUnit: 'per_pallet_month',
      }),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('storage_class', 'Storage class', 'enum', 'scope', {
        nullable: false,
        defaultValue: 'general',
        options: ['general', 'dg', 'battery', 'liquid', 'magnet', 'powder', 'climate_controlled', 'cold_chain', 'hazmat', 'oversize'],
      }),
      ...commonRateBase(),
      f('surcharge_per_pallet_month_minor', 'Surcharge per pallet per MONTH (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / pallet / month' }),
      f('surcharge_per_cbm_month_minor', 'Surcharge per CBM per MONTH (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / CBM / month' }),
      f('surcharge_per_cbm_day_minor', 'Surcharge per CBM per DAY (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / CBM / day' }),
    ],
  },

  wh_material_rate_versions: {
    tableName: 'wh_material_rate_versions',
    department: '3PL',
    title: '3PL Packaging Material Rate Versions',
    description: 'Two-person governed unit rates for 3PL packaging materials.',
    defaultUnit: 'per_unit',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'per_unit', defaultAccountingCode: 'rev:warehouse:packaging' }),
      f('material_id', 'Material ID (UUID)', 'uuid', 'scope'),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('material_code', 'Material code', 'text', 'scope'),
      ...commonRateBase(),
    ],
  },

  shipping_rate_versions: {
    tableName: 'shipping_rate_versions',
    department: 'SHIP',
    title: 'Shipping Rate Versions',
    description: 'Carrier & division freight rates with step weight, volumetric divisor, ceil_step rounding, freight markup, and fuel/remote/DG/oversize/signature surcharges.',
    defaultUnit: 'per_step_g',
    defaultRounding: 'ceil_step',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'per_step_minor', 'freight_markup_fixed_minor', 'remote_area_fee_minor', 'dg_surcharge_minor', 'oversize_surcharge_minor', 'signature_fee_minor'],
    shapeBpFields: ['rate_bp', 'freight_markup_bp', 'fuel_surcharge_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'per_step_g', defaultRounding: 'ceil_step' }),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_ALL_6] }),
      f('freight_mode', 'Freight mode', 'enum', 'scope', { options: ['', ...FREIGHT_MODES] }),
      f('method', 'Shipping method', 'enum', 'scope', { options: ['', ...SHIP_METHODS] }),
      f('country', 'Destination country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('carrier_code', 'Carrier code', 'text', 'scope'),
      f('carrier_service_code', 'Carrier service code', 'text', 'scope'),
      f('warehouse_code', 'Origin warehouse code', 'text', 'scope'),
      ...commonRateBase(),
      f('per_step_minor', 'Rate per weight step (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / step_g' }),
      f('step_g', 'Weight step (grams)', 'int', 'rate', { exclusiveMin: 0, unitHint: 'grams (> 0)' }),
      f('max_weight_g', 'Max parcel weight (grams)', 'int', 'rate', { exclusiveMin: 0, unitHint: 'grams (> 0)' }),
      f('volumetric_divisor', 'Volumetric divisor', 'decimal', 'rate', { exclusiveMin: 0, scale: 2, unitHint: 'cm³/kg (> 0)' }),
      f('freight_markup_type', 'Freight markup type', 'enum', 'rate', { options: ['', 'percentage', 'fixed'] }),
      f('freight_markup_bp', 'Freight markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('freight_markup_fixed_minor', 'Freight markup fixed (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('fuel_surcharge_bp', 'Fuel surcharge (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('remote_area_fee_minor', 'Remote area fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('dg_surcharge_minor', 'Dangerous goods surcharge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('oversize_surcharge_minor', 'Oversize surcharge (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('signature_fee_minor', 'Signature fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('days_min', 'Transit days min', 'int', 'rate', { exclusiveMin: 0, unitHint: 'days (> 0)' }),
      f('days_max', 'Transit days max', 'int', 'rate', { exclusiveMin: 0, unitHint: 'days (>= days_min)' }),
    ],
  },

  shipping_remote_postcodes: {
    tableName: 'shipping_remote_postcodes',
    department: 'SHIP',
    title: 'Shipping Remote Postcode Surcharges',
    description: 'Country + postcode prefix/range remote-area surcharge rules.',
    defaultUnit: 'fixed_flat',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'fixed_flat' }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('postcode_prefix', 'Postcode prefix', 'text', 'scope'),
      f('postcode_from', 'Postcode range from', 'text', 'scope'),
      f('postcode_to', 'Postcode range to', 'text', 'scope', { hint: 'Must be >= postcode_from when both set' }),
      f('carrier_code', 'Carrier code', 'text', 'scope'),
      f('zone_label', 'Zone label', 'text', 'scope'),
      ...commonRateBase(),
    ],
  },

  shipping_peak_surcharges: {
    tableName: 'shipping_peak_surcharges',
    department: 'SHIP',
    title: 'Shipping Peak Surcharges',
    description: 'Time-windowed seasonal/peak freight surcharges with customer-safe notice metadata.',
    defaultUnit: 'per_kg',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'per_kg' }),
      f('season_code', 'Season code', 'text', 'scope'),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_ALL_6] }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('method', 'Method', 'enum', 'scope', { options: ['', ...SHIP_METHODS] }),
      f('freight_mode', 'Freight mode', 'enum', 'scope', { options: ['', ...FREIGHT_MODES] }),
      f('carrier_code', 'Carrier code', 'text', 'scope'),
      f('notice_title', 'Peak notice title', 'text', 'scope'),
      f('notice_message', 'Peak notice message', 'text', 'scope'),
      ...commonRateBase(),
    ],
  },

  insurance_rate_versions: {
    tableName: 'insurance_rate_versions',
    department: 'SHIP',
    title: 'Insurance Rate Versions',
    description: 'Shipping & cargo insurance premium rates (unconstrained non-negative bp, min premium, max coverage, deductible).',
    defaultUnit: 'percentage_bp',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'percentage_bp' }),
      f('insurance_scope', 'Insurance scope', 'enum', 'scope', {
        nullable: false,
        defaultValue: 'all',
        options: ['all', 'dropship', 'b2b_sourcing', 'turnkey', '3pl', 'freight'],
      }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('freight_mode', 'Freight mode', 'enum', 'scope', { options: ['', ...FREIGHT_MODES] }),
      f('underwriter_code', 'Underwriter code', 'text', 'scope'),
      ...commonRateBase(),
      f('min_premium_minor', 'Minimum premium (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('max_coverage_minor', 'Maximum coverage (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units (>= min_premium)' }),
      f('deductible_bp', 'Deductible (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
    ],
  },

  dropship_fee_versions: {
    tableName: 'dropship_fee_versions',
    department: 'DS',
    title: 'Dropship Fee Versions',
    description: 'Dropship pick/pack, standard vs protective vs branded packaging, inserts/stickers/signature, protection fee, daily private-stock CBM storage, and reweigh tolerances.',
    unitCallout: 'Private stock storage on dropship_fee_versions is strictly PER CBM PER DAY (per_cbm_day) — never monthly!',
    defaultUnit: 'per_order',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: [
      'amount_minor', 'pick_pack_first_minor', 'pick_pack_extra_minor', 'standard_packaging_minor',
      'protective_packaging_minor', 'branded_packaging_minor', 'insert_handling_minor',
      'sticker_handling_minor', 'signature_handling_minor', 'return_handling_minor',
      'storage_per_cbm_day_minor', 'protection_fee_fixed_minor', 'store_integration_minor', 'onboarding_minor',
    ],
    shapeBpFields: ['rate_bp', 'protection_fee_bp'],
    fields: [
      ...commonHead({
        defaultUnit: 'per_order',
        storageUnitOptions: ['per_cbm_day'],
        defaultStorageUnit: 'per_cbm_day',
      }),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      ...commonRateBase(),
      f('pick_pack_first_minor', 'Pick & pack first item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('pick_pack_extra_minor', 'Pick & pack extra item (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / extra item' }),
      f('standard_packaging_minor', 'Standard packaging (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('protective_packaging_minor', 'Protective packaging (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('branded_packaging_minor', 'Branded packaging (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('insert_handling_minor', 'Insert handling (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / insert' }),
      f('sticker_handling_minor', 'Sticker handling (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / sticker' }),
      f('signature_handling_minor', 'Signature handling (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('return_handling_minor', 'Return handling (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / return' }),
      f('storage_per_cbm_day_minor', 'Private stock storage per CBM per DAY (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / CBM / day' }),
      f('protection_fee_bp', 'Payment protection fee (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('protection_fee_fixed_minor', 'Payment protection fixed fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / tx' }),
      f('store_integration_minor', 'Store integration fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / store' }),
      f('onboarding_minor', 'Onboarding fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / account' }),
      f('weigh_tolerance_g', 'Reweigh tolerance (grams)', 'int', 'rate', { min: 0, unitHint: 'grams' }),
      f('weigh_tolerance_pct', 'Reweigh tolerance (%)', 'decimal', 'rate', { min: 0, max: 100, scale: 2, unitHint: '% (0–100)' }),
      f('dispute_window_days', 'Reweigh dispute window (days)', 'int', 'rate', { min: 0, max: 90, unitHint: 'days (0–90)' }),
    ],
  },

  partner_rule_versions: {
    tableName: 'partner_rule_versions',
    department: 'DS',
    title: 'Sales Partner Commission Rules',
    description: 'Multi-currency sales partner commissions (percent of plan fee / fixed per merchant / percent of GMV) & refund clawbacks.',
    defaultUnit: 'per_payout',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'per_payout', defaultAccountingCode: 'exp:partner_commission' }),
      f('partner_id', 'Partner ID (UUID)', 'uuid', 'scope'),
      f('rule_kind', 'Commission rule kind', 'enum', 'scope', {
        options: ['', 'percent_of_plan_fee', 'fixed_per_merchant', 'percent_of_gmv'],
      }),
      ...commonRateBase(),
      f('duration_months', 'Commission duration (months)', 'int', 'rate', { min: 1, max: 120, unitHint: 'months (1–120)' }),
      f('clawback_on_refund', 'Claw back commission on refund', 'bool', 'rate', { nullable: false, defaultValue: 'true' }),
    ],
  },

  ad_placement_versions: {
    tableName: 'ad_placement_versions',
    department: 'ADS',
    title: 'Ad Placement Rate Versions',
    description: 'CPC placement floors/caps and daily/total campaign budget limits per slot and country.',
    defaultUnit: 'per_click',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'min_cpc_minor', 'max_cpc_minor', 'min_daily_budget_minor', 'max_daily_budget_minor', 'min_total_budget_minor', 'max_total_budget_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'per_click' }),
      f('placement_code', 'Placement code', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      ...commonRateBase(),
      f('min_cpc_minor', 'Min CPC (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / click' }),
      f('max_cpc_minor', 'Max CPC (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / click (>= min_cpc)' }),
      f('min_daily_budget_minor', 'Min daily budget (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / day' }),
      f('max_daily_budget_minor', 'Max daily budget (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / day (>= min_daily)' }),
      f('min_total_budget_minor', 'Min total budget (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor total' }),
      f('max_total_budget_minor', 'Max total budget (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor total (>= min_total)' }),
    ],
  },

  subscription_plan_versions: {
    tableName: 'subscription_plan_versions',
    department: 'SAAS',
    title: 'Unified Subscription Plan Versions',
    description: 'Platform SaaS & Dropship unified plan prices (monthly/annual), resource limits, RFQ allowance & reset period, and overage unit rates.',
    defaultUnit: 'per_month',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'annual_amount_minor', 'overage_seat_minor', 'overage_store_minor', 'overage_import_minor', 'overage_order_minor', 'overage_ai_unit_minor', 'overage_rfq_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'per_month' }),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('service_scope', 'Service scope', 'enum', 'scope', {
        options: ['', 'platform', 'dropship', 'sourcing', 'warehouse', 'brand', 'turnkey', 'all'],
      }),
      f('billing_interval', 'Billing interval', 'enum', 'scope', { options: ['', 'monthly', 'annual'] }),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      ...commonRateBase(),
      f('annual_amount_minor', 'Annual plan amount (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / year' }),
      f('seats_limit', 'Seats limit', 'int', 'rate', { min: 0, unitHint: 'seats' }),
      f('stores_limit', 'Stores limit', 'int', 'rate', { min: 0, unitHint: 'stores' }),
      f('live_products_limit', 'Live products limit', 'int', 'rate', { min: 0, unitHint: 'products' }),
      f('imports_month_limit', 'Monthly imports limit', 'int', 'rate', { min: 0, unitHint: 'imports / month' }),
      f('orders_month_limit', 'Monthly orders limit', 'int', 'rate', { min: 0, unitHint: 'orders / month' }),
      f('ai_usage_limit', 'AI usage limit', 'int', 'rate', { min: 0, unitHint: 'units' }),
      f('rfq_allowance_count', 'RFQ allowance count', 'int', 'rate', { min: 0, unitHint: 'RFQs' }),
      f('rfq_allowance_reset_period', 'RFQ allowance reset period', 'enum', 'rate', { options: ['', ...RESET_PERIODS] }),
      f('trial_days', 'Trial days', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('overage_seat_minor', 'Overage per seat (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / seat' }),
      f('overage_store_minor', 'Overage per store (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / store' }),
      f('overage_import_minor', 'Overage per import (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / import' }),
      f('overage_order_minor', 'Overage per order (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / order' }),
      f('overage_ai_unit_minor', 'Overage per AI unit (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / unit' }),
      f('overage_rfq_minor', 'Overage per RFQ (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / RFQ' }),
      f('features', 'Feature codes (comma-separated)', 'text_array', 'rate', { nullable: false, defaultValue: '', hint: 'Stored as text[]' }),
    ],
  },

  fx_rate_entries: {
    tableName: 'fx_rate_entries',
    department: 'WALLET',
    title: 'FX Rate Entries',
    description: 'Multi-currency governed exchange rates (exact 8-decimal precision, inverse rate, spread bp, and source classification).',
    defaultUnit: 'fixed_flat',
    defaultRounding: 'exact_intermediate',
    shapeMode: 'fx',
    fields: [
      ...commonHead({ defaultUnit: 'fixed_flat', defaultRounding: 'exact_intermediate' }),
      f('base_currency', 'Base currency (ISO-3)', 'currency', 'scope', { udtName: 'bpchar', nullable: false, defaultValue: 'USD', unitHint: 'ISO-3' }),
      f('quote_currency', 'Quote currency (ISO-3)', 'currency', 'scope', { udtName: 'bpchar', nullable: false, defaultValue: 'USD', unitHint: 'ISO-3' }),
      f('source_name', 'Rate source', 'enum', 'scope', { options: ['', 'ecb', 'central_bank_peg', 'manual', 'provider_feed', 'internal_treasury'] }),
      ...commonRateBase(),
      f('exchange_rate', 'Exchange rate (quote per 1 base)', 'decimal', 'rate', { exclusiveMin: 0, scale: 8, unitHint: '8 decimals (> 0)' }),
      f('inverse_rate', 'Inverse rate (base per 1 quote)', 'decimal', 'rate', { exclusiveMin: 0, scale: 8, unitHint: '8 decimals (> 0)' }),
    ],
  },

  processor_cost_versions: {
    tableName: 'processor_cost_versions',
    department: 'WALLET',
    title: 'Processor & Bank Cost Versions',
    description: 'Payment processor & bank fee costs (strictly INTERNAL_COST when cost_internal — never published to customers).',
    unitCallout: 'INTERNAL_COST records are strictly staff-only, unpublishable (published = false), and stripped from all customer APIs/bundles.',
    defaultUnit: 'per_transaction',
    defaultRounding: 'half_up',
    internalCostOnly: true,
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'fixed_cost_minor'],
    shapeBpFields: ['rate_bp'],
    fields: [
      ...commonHead({
        defaultUnit: 'per_transaction',
        defaultAccountingCode: 'exp:processor_fees',
        internalCostOnly: true,
      }),
      f('provider_code', 'Payment provider', 'enum', 'scope', {
        options: ['', 'stripe', 'airwallex', 'mock', 'bank_wire', 'alipay', 'wechat_pay'],
      }),
      f('payment_method', 'Payment method', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('fee_direction', 'Fee direction', 'enum', 'scope', {
        nullable: false,
        defaultValue: 'cost_internal',
        options: ['cost_internal', 'customer_surcharge'],
      }),
      ...commonRateBase(),
      f('fixed_cost_minor', 'Fixed cost per transaction (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / tx' }),
      f('settlement_delay_days', 'Settlement delay (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
    ],
  },

  commercial_rule_versions: {
    tableName: 'commercial_rule_versions',
    department: 'PLATFORM',
    title: 'Commercial Rule Versions',
    description: 'Platform-wide defaults for sourcing, MMB, MOQ pools, Turnkey, Dropship, shipping markups, wallets, credit grace windows, and billing policies.',
    defaultUnit: 'unset',
    defaultRounding: 'half_up',
    shapeMode: 'commercial_rules',
    fields: [
      ...commonHead({ defaultUnit: 'unset' }),
      f('sourcing_commission_mode', 'Sourcing commission mode', 'enum', 'rate', { options: ['', 'bp', 'flat', 'max_of', 'sum'] }),
      f('sourcing_commission_bp', 'Sourcing commission (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('sourcing_commission_flat_minor', 'Sourcing commission flat (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('sourcing_min_margin_bp', 'Sourcing min margin floor (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('sourcing_deposit_bp', 'Sourcing deposit (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('default_catalog_markup_bp', 'Default catalog markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('catalog_max_markup_bp', 'Catalog max markup cap (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('rfq_expiry_days', 'RFQ expiry (days)', 'int', 'rate', { min: 1, unitHint: 'days (>= 1)' }),
      f('quote_validity_days', 'Quote validity (days)', 'int', 'rate', { min: 1, unitHint: 'days (>= 1)' }),
      f('rfq_trial_allowance_lifetime', 'RFQ lifetime trial allowance', 'int', 'rate', { min: 0, unitHint: 'RFQs' }),
      f('orders_claim_window_days', 'Orders claim window (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('pool_markup_bp', 'Pool markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('pool_min_margin_bp', 'Pool min margin (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('pool_deposit_bp', 'Pool deposit (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('pool_pledge_expiry_minutes', 'Pool pledge expiry (minutes)', 'int', 'rate', { min: 0, unitHint: 'minutes' }),
      f('pool_default_free_storage_days', 'Pool default free storage (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('pool_min_pledge_default', 'Pool min pledge qty default', 'int', 'rate', { min: 1, unitHint: 'units (>= 1)' }),
      f('pool_max_buyers_default', 'Pool max buyers default', 'int', 'rate', { min: 1, unitHint: 'buyers (>= 1)' }),
      f('pool_balance_window_hours', 'Pool balance window (hours)', 'int', 'rate', { min: 1, unitHint: 'hours (>= 1)' }),
      f('pp_abandonment_days', 'Private pool abandonment (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('tk_am_waiver_threshold_minor', 'Turnkey AM waiver threshold (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('tk_deposit_bp', 'Turnkey deposit (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('tk_deposit_custom_bp', 'Turnkey custom deposit (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('tk_approval_multiplier', 'Turnkey approval multiplier', 'decimal', 'rate', { min: 0, scale: 4, unitHint: 'multiplier' }),
      f('tk_interest_threshold_minor', 'Turnkey interest threshold (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('tk_free_drawing_allowance', 'Turnkey free drawing allowance', 'int', 'rate', { min: 0, unitHint: 'drawings' }),
      f('tk_extra_drawing_bp', 'Turnkey extra drawing (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('tk_passport_retention_days', 'Turnkey passport retention (days)', 'int', 'rate', { min: 1, unitHint: 'days (>= 1)' }),
      f('tk_trip_max_days', 'Visit China max days', 'int', 'rate', { min: 1, unitHint: 'days (>= 1)' }),
      f('tk_trip_max_travellers', 'Visit China max travellers', 'int', 'rate', { min: 1, unitHint: 'travellers (>= 1)' }),
      f('tk_trip_max_pickups', 'Visit China max pickups', 'int', 'rate', { min: 1, unitHint: 'pickups (>= 1)' }),
      f('tk_fee_cap_minor', 'Turnkey fee cap (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('shipping_freight_markup_type', 'Freight markup type', 'enum', 'rate', { options: ['', 'percentage', 'fixed'] }),
      f('shipping_b2b_markup_bp', 'Shipping B2B markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('shipping_b2b_markup_fixed_minor', 'Shipping B2B markup fixed (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('shipping_tk_markup_bp', 'Shipping Turnkey markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('shipping_tk_markup_fixed_minor', 'Shipping Turnkey markup fixed (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('shipping_3pl_markup_bp', 'Shipping 3PL markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('shipping_3pl_markup_fixed_minor', 'Shipping 3PL markup fixed (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('ds_shipping_markup_bp', 'Dropship shipping markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('ds_shipping_markup_fixed_minor', 'Dropship shipping markup fixed (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('ds_markup_bp', 'Dropship markup (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('ds_min_margin_bp', 'Dropship min margin (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('ds_handling_days', 'Dropship handling (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('ds_claim_window_days', 'Dropship claim window (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('ds_lost_after_days', 'Dropship lost-in-transit threshold (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('ds_reweigh_dispute_days', 'Dropship reweigh dispute window (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('ds_supplier_price_auto_bp', 'Dropship supplier auto-accept delta (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('ds_supplier_price_30d_bp', 'Dropship supplier 30d delta (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('fx_spread_bp', 'FX spread (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('wallet_min_topup_minor', 'Wallet min top-up (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('wallet_max_topup_minor', 'Wallet max top-up (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor (>= min)' }),
      f('wallet_topup_fee_bp', 'Wallet top-up fee (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('wallet_topup_fee_fixed_minor', 'Wallet top-up fixed fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('wallet_withdrawal_min_minor', 'Wallet withdrawal min (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('wallet_withdrawal_fee_bp', 'Wallet withdrawal fee (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('wallet_withdrawal_fee_fixed_minor', 'Wallet withdrawal fixed fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('wallet_auto_release_days', 'Wallet auto-release (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('escrow_auto_release_days', 'Escrow auto-release (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('payment_protection_fee_bp', 'Payment protection fee (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('payment_protection_fee_fixed_minor', 'Payment protection fixed fee (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('late_fee_enabled', 'Late fee enabled', 'bool', 'rate', { nullable: false, defaultValue: 'false' }),
      f('late_fee_bp', 'Late fee (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('late_fee_grace_days', 'Late fee grace (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('pay_later_grace_days', 'Pay-later grace (days)', 'int', 'rate', { min: 0, unitHint: 'days' }),
      f('approval_threshold_minor', 'Approval threshold (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('approval_threshold_currency', 'Approval threshold currency (ISO-3)', 'currency', 'rate', { udtName: 'bpchar', unitHint: 'ISO-3' }),
      f('refund_approval_threshold_minor', 'Refund approval threshold (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor' }),
      f('subscription_proration_rule', 'Subscription proration rule', 'enum', 'rate', { options: ['', 'off', 'pro_rata_half_up', 'next_cycle', 'none'] }),
      f('subscription_downgrade_rule', 'Subscription downgrade rule', 'enum', 'rate', { options: ['', 'off', 'end_of_period', 'immediate_prorate'] }),
      f('allowance_rollover_enabled', 'Allowance rollover enabled', 'bool', 'rate'),
      f('allowance_rollover_cap', 'Allowance rollover cap', 'int', 'rate', { min: 0, unitHint: 'units' }),
      f('pool_rollover_rule', 'Pool rollover rule', 'enum', 'rate', { options: ['', 'off', 'auto_successor', 'manual_opt_in'] }),
      f('rfq_fee_refund_rule', 'RFQ fee refund rule', 'enum', 'rate', { options: ['', 'off', 'octopus_cancel_only', 'always', 'never'] }),
      f('service_fee_refund_rule', 'Service fee refund rule', 'enum', 'rate', { options: ['', 'off', 'before_start_only', 'octopus_cancel_only', 'never'] }),
      f('subscription_refund_rule', 'Subscription refund rule', 'enum', 'rate', { options: ['', 'off', 'prorated', 'unused_full_days', 'non_refundable'] }),
      f('disputed_rules_status', 'Disputed billing rules status', 'text', 'rate'),
      f('internal_cost_only_note', 'Internal cost note (staff only)', 'text', 'rate'),
    ],
  },

  internal_charge_rule_versions: {
    tableName: 'internal_charge_rule_versions',
    department: 'PLATFORM',
    title: 'Internal Inter-Division Charge Rules',
    description: 'Inter-division transfer pricing rules (from_division_code must differ from to_division_code).',
    defaultUnit: 'per_order',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'per_order' }),
      f('rule_code', 'Rule code', 'text', 'scope'),
      f('from_division_code', 'From division', 'enum', 'scope', { options: ['', ...DIVISIONS_9] }),
      f('to_division_code', 'To division (must differ)', 'enum', 'scope', { options: ['', ...DIVISIONS_9] }),
      f('charge_kind', 'Charge kind', 'enum', 'scope', {
        options: ['', 'pick_pack_handling', 'outbound_freight_passthrough', 'sourcing_goods_transfer', 'return_restocking'],
      }),
      ...commonRateBase(),
    ],
  },

  customer_contract_rates: {
    tableName: 'customer_contract_rates',
    department: 'PLATFORM',
    title: 'Customer Contractual Rates',
    description: 'Highest-precedence org-specific contractual overrides & discounts per service, plan, warehouse, country, or product.',
    defaultUnit: 'unset',
    defaultRounding: 'half_up',
    shapeMode: 'custom_coal',
    shapeAmountFields: ['amount_minor', 'min_monthly_minor'],
    shapeBpFields: ['rate_bp', 'discount_bp', 'min_margin_bp'],
    fields: [
      ...commonHead({ defaultUnit: 'unset' }),
      f('org_id', 'Customer organization ID (UUID)', 'uuid', 'scope'),
      f('service_code', 'Service code', 'text', 'scope'),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('product_id', 'Product ID (UUID)', 'uuid', 'scope'),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_10] }),
      f('precedence_priority', 'Precedence priority (>= 1)', 'int', 'scope', { nullable: false, min: 1, defaultValue: '1' }),
      ...commonRateBase(),
      f('discount_bp', 'Contract discount (bp)', 'bp', 'rate', { min: 0, max: 10000, unitHint: 'bp (<= 10000)' }),
      f('min_margin_bp', 'Min margin floor (bp)', 'bp', 'rate', { min: 0, unitHint: 'bp' }),
      f('min_monthly_minor', 'Min monthly commitment (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / month' }),
    ],
  },

  promotion_rules: {
    tableName: 'promotion_rules',
    department: 'PLATFORM',
    title: 'Promotion Rules',
    description: 'Typed promotional rules (non-stacking by default; stackable=true permits max 1 per stack_group up to margin floor).',
    defaultUnit: 'fixed_flat',
    defaultRounding: 'half_up',
    shapeMode: 'standard',
    fields: [
      ...commonHead({ defaultUnit: 'fixed_flat' }),
      f('promo_code', 'Promo code', 'text', 'scope'),
      f('service_code', 'Service code', 'text', 'scope'),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_10] }),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      f('org_id', 'Target organization ID (UUID)', 'uuid', 'scope'),
      f('discount_kind', 'Discount kind', 'enum', 'scope', { options: ['', 'percentage', 'fixed', 'free_trial_extension', 'waiver'] }),
      ...commonRateBase(),
      f('stackable', 'Stackable across groups', 'bool', 'rate', { nullable: false, defaultValue: 'false' }),
      f('stack_group', 'Stack group key', 'text', 'rate'),
      f('requires_min_margin_check', 'Enforce minimum margin floor', 'bool', 'rate', { nullable: false, defaultValue: 'true' }),
      f('min_order_minor', 'Minimum qualifying order (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor units' }),
      f('max_redemptions', 'Max redemptions', 'int', 'rate', { min: 1, unitHint: 'redemptions (>= 1)' }),
    ],
  },

  charge_bound_rules: {
    tableName: 'charge_bound_rules',
    department: 'PLATFORM',
    title: 'Charge Bound Rules (Min / Max)',
    description: 'Line, order, monthly-account, invoice, shipment, and withdrawal min/max charge bounds.',
    defaultUnit: 'per_order',
    defaultRounding: 'half_up',
    shapeMode: 'charge_bounds',
    fields: [
      ...commonHead({ defaultUnit: 'per_order' }),
      f('target_scope', 'Target bound scope', 'enum', 'scope', {
        nullable: false,
        defaultValue: 'line',
        options: ['line', 'order', 'monthly_account', 'invoice', 'shipment', 'withdrawal'],
      }),
      f('division_code', 'Division scope', 'enum', 'scope', { options: ['', ...DIVISIONS_10] }),
      f('service_code', 'Service code', 'text', 'scope'),
      f('org_id', 'Organization ID (UUID)', 'uuid', 'scope'),
      f('warehouse_code', 'Warehouse code', 'text', 'scope'),
      f('plan_code', 'Plan code', 'text', 'scope'),
      f('country', 'Country (ISO-2)', 'country', 'scope', { udtName: 'bpchar', unitHint: 'ISO-2' }),
      ...commonRateBase(),
      f('min_monthly_minor', 'Min monthly bound (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / month' }),
      f('max_monthly_minor', 'Max monthly bound (minor)', 'minor', 'rate', { min: 0, unitHint: 'minor / month (>= min_monthly)' }),
    ],
  },
};

export function getRateTablesForDepartment(dept: RateDepartmentCode): GovernedRateTableSchema[] {
  return Object.values(GOVERNED_RATE_TABLE_SCHEMAS).filter((s) => s.department === dept);
}

/**
 * Merges live pricing_governed_tables metadata with our typed schema definitions,
 * adding any extra non-governance columns observed on existing DB rows.
 */
export function resolveRateTableSchema(
  tableName: string,
  governedTables: GovernedTableMeta[],
  sampleRows?: VersionRecord[],
): GovernedRateTableSchema | null {
  const isRegistered = governedTables.length === 0 || governedTables.some((g) => g.table_name === tableName);
  if (!isRegistered) return null;
  const base = GOVERNED_RATE_TABLE_SCHEMAS[tableName];
  if (!base) return null;
  if (!sampleRows || sampleRows.length === 0) return base;

  const known = new Set(base.fields.map((fld) => fld.key));
  const extras: RateFieldSchema[] = [];
  for (const row of sampleRows) {
    for (const key of Object.keys(row)) {
      if (GOVERNANCE_COLUMNS.has(key) || known.has(key)) continue;
      known.add(key);
      const val = row[key];
      const kind: FieldKind =
        typeof val === 'boolean'
          ? 'bool'
          : key.endsWith('_bp')
            ? 'bp'
            : key.endsWith('_minor')
              ? 'minor'
              : key.endsWith('_days') || key.endsWith('_limit') || key.endsWith('_qty')
                ? 'int'
                : 'text';
      extras.push(f(key, key.replace(/_/g, ' '), kind, 'rate'));
    }
  }
  if (!extras.length) return base;
  return { ...base, fields: [...base.fields, ...extras] };
}

export interface RateStatusChip {
  code: string;
  label: string;
  tone: 'green' | 'amber' | 'red' | 'blue' | 'gray' | 'navy';
}

export const ALL_STATUS_CHIPS_LEGEND: readonly RateStatusChip[] = [
  { code: 'UNSET', label: 'UNSET (NULL → Quote required)', tone: 'amber' },
  { code: 'FREE', label: 'FREE (0) · stored zero', tone: 'green' },
  { code: 'FIXED', label: 'FIXED', tone: 'blue' },
  { code: 'USAGE', label: 'USAGE', tone: 'blue' },
  { code: 'PERCENTAGE', label: 'PERCENTAGE', tone: 'blue' },
  { code: 'TIERED', label: 'TIERED', tone: 'navy' },
  { code: 'QUOTE_REQUIRED', label: 'QUOTE_REQUIRED', tone: 'blue' },
  { code: 'DISABLED', label: 'DISABLED', tone: 'gray' },
  { code: 'INCLUDED', label: 'INCLUDED', tone: 'green' },
  { code: 'PASS_THROUGH', label: 'PASS_THROUGH', tone: 'navy' },
  { code: 'INTERNAL_COST', label: 'INTERNAL_COST (staff only)', tone: 'red' },
];

export function deriveRateStatusChips(row: VersionRecord, schema: GovernedRateTableSchema): RateStatusChip[] {
  const rs = String(row.rate_status ?? 'UNSET').toUpperCase();
  const chips: RateStatusChip[] = [];

  const toneFor = (st: string): RateStatusChip['tone'] => {
    switch (st) {
      case 'UNSET':
        return 'amber';
      case 'FIXED':
      case 'USAGE':
      case 'PERCENTAGE':
      case 'QUOTE_REQUIRED':
        return 'blue';
      case 'INCLUDED':
        return 'green';
      case 'TIERED':
      case 'PASS_THROUGH':
        return 'navy';
      case 'INTERNAL_COST':
        return 'red';
      default:
        return 'gray';
    }
  };

  chips.push({ code: rs, label: rs, tone: toneFor(rs) });

  if (rs === 'FIXED' || rs === 'USAGE') {
    const rateKeys = schema.fields
      .filter((fld) => fld.group === 'rate' && (fld.kind === 'minor' || fld.kind === 'bp'))
      .map((fld) => fld.key);
    const hasZero = rateKeys.some((k) => row[k] === 0);
    const hasPositive = rateKeys.some((k) => typeof row[k] === 'number' && (row[k] as number) > 0);
    if (hasZero && !hasPositive) {
      chips.push({ code: 'FREE', label: 'FREE (0)', tone: 'green' });
    } else if (hasZero) {
      chips.push({ code: 'FREE', label: 'Includes FREE (0)', tone: 'green' });
    }
  }

  return chips;
}

export function describeVersionUnits(row: VersionRecord, schema: GovernedRateTableSchema): string[] {
  const badges: string[] = [];
  const unit = typeof row.unit === 'string' && row.unit ? row.unit : schema.defaultUnit;
  if (unit) {
    badges.push(UNIT_LABELS[unit] ? `${unit} — ${UNIT_LABELS[unit]}` : unit);
  }
  const su = typeof row.storage_unit === 'string' ? row.storage_unit : null;
  if (su) {
    const sl = (typeof row.storage_unit_label === 'string' && row.storage_unit_label) || storageUnitLabel(su) || su;
    badges.push(`Storage: ${su} (${sl})`);
  }
  const cur = typeof row.currency === 'string' && row.currency ? row.currency : null;
  if (cur) badges.push(`Currency: ${cur}`);
  return badges;
}

export interface RateMissingAnalysis {
  hasMissingRate: boolean;
  isInternalCost: boolean;
  isExplicitFree: boolean;
  reasons: string[];
  unsetFields: string[];
  freeFields: string[];
  configuredFields: string[];
}

export function analyzeRateVersionMissingRates(row: VersionRecord, schema: GovernedRateTableSchema): RateMissingAnalysis {
  const unsetFields: string[] = [];
  const freeFields: string[] = [];
  const configuredFields: string[] = [];

  for (const fld of schema.fields) {
    if (fld.group !== 'rate') continue;
    if (fld.kind === 'bool' || fld.kind === 'text' || fld.kind === 'text_array' || fld.kind === 'currency' || fld.kind === 'enum') {
      continue;
    }
    const val = row[fld.key];
    if (val === null || val === undefined || val === '') {
      unsetFields.push(fld.key);
    } else if (Number(val) === 0) {
      freeFields.push(fld.key);
    } else {
      configuredFields.push(fld.key);
    }
  }

  const rs = String(row.rate_status ?? 'UNSET').toUpperCase();
  const isInternalCost = rs === 'INTERNAL_COST';
  const isExplicitFree = (rs === 'FIXED' || rs === 'USAGE') && freeFields.length > 0 && configuredFields.length === 0;
  const reasons: string[] = [];

  if (rs === 'UNSET') {
    reasons.push('rate_status is UNSET (NULL -> routes to QUOTE_REQUIRED; never treated as 0/FREE).');
  } else if (rs === 'QUOTE_REQUIRED') {
    reasons.push('rate_status is QUOTE_REQUIRED (manual quote required).');
  } else if (['FIXED', 'USAGE', 'PERCENTAGE'].includes(rs) && configuredFields.length === 0 && freeFields.length === 0) {
    reasons.push(`All rate parameters are NULL under ${rs}.`);
  }

  return {
    hasMissingRate: reasons.length > 0,
    isInternalCost,
    isExplicitFree,
    reasons,
    unsetFields,
    freeFields,
    configuredFields,
  };
}

export function parseRateFormPayload(
  entries: Record<string, string | null | undefined>,
  schema: GovernedRateTableSchema,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const payload: Record<string, unknown> = {};
  const tz = String(entries.effective_timezone ?? 'UTC').trim() || 'UTC';

  for (const fld of schema.fields) {
    if (fld.readOnly && fld.key === 'storage_unit_label') continue;
    // _pricing_apply_payload rejects effective_timezone in draft payload (DB positional param typo); effective_timezone is set on schedule/approval RPCs.
    if (fld.key === 'effective_timezone') continue;
    if (!(fld.key in entries) && fld.kind !== 'bool') continue;

    const raw = String(entries[fld.key] ?? '').trim();

    if (fld.kind === 'bool') {
      if (fld.key in entries) {
        if (fld.key === 'customer_visible' && schema.internalCostOnly) {
          payload[fld.key] = false;
        } else if (raw === '' && fld.nullable) {
          payload[fld.key] = null;
        } else {
          payload[fld.key] = raw === 'true' || raw === 'on' || raw === '1';
        }
      }
      continue;
    }

    if (fld.kind === 'text_array') {
      payload[fld.key] = raw
        ? raw
            .split(/[\n,]+/)
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
      continue;
    }

    if (raw === '') {
      if (!fld.nullable && fld.defaultValue !== undefined) {
        payload[fld.key] = fld.defaultValue;
      } else {
        payload[fld.key] = null;
      }
      continue;
    }

    switch (fld.kind) {
      case 'rate_status': {
        const up = raw.toUpperCase();
        if (!(PRICING_RATE_STATUSES as readonly string[]).includes(up)) {
          return { ok: false, error: `Invalid rate_status: ${raw}` };
        }
        payload[fld.key] = up;
        break;
      }
      case 'currency': {
        const cur = raw.toUpperCase();
        if (!/^[A-Z]{3}$/.test(cur)) {
          return { ok: false, error: `${fld.label} must be a 3-letter ISO currency code.` };
        }
        payload[fld.key] = cur;
        break;
      }
      case 'country': {
        const c = raw.toUpperCase();
        if (!/^[A-Z]{2}$/.test(c)) {
          return { ok: false, error: `${fld.label} must be a 2-letter ISO country code.` };
        }
        payload[fld.key] = c;
        break;
      }
      case 'unit': {
        const u = raw.toLowerCase();
        if (!(PRICING_VALID_UNITS as readonly string[]).includes(u)) {
          return { ok: false, error: `${fld.label}: "${raw}" is not in pricing_valid_unit vocabulary.` };
        }
        payload[fld.key] = u;
        break;
      }
      case 'storage_unit': {
        const su = raw.toLowerCase();
        const allowed = fld.options ?? STORAGE_UNIT_OPTIONS;
        if (!allowed.includes(su)) {
          return { ok: false, error: `${fld.label}: "${raw}" is not allowed on ${schema.tableName}.` };
        }
        payload[fld.key] = su;
        break;
      }
      case 'rounding_code': {
        const rc = raw.toLowerCase();
        if (!(PRICING_VALID_ROUNDINGS as readonly string[]).includes(rc)) {
          return { ok: false, error: `${fld.label}: "${raw}" is not in pricing_valid_rounding vocabulary.` };
        }
        payload[fld.key] = rc;
        break;
      }
      case 'accounting_code': {
        if (!/^[a-z0-9_:]+$/.test(raw)) {
          return { ok: false, error: `${fld.label} must match ^[a-z0-9_:]+$.` };
        }
        payload[fld.key] = raw;
        break;
      }
      case 'enum': {
        if (fld.options && !fld.options.includes(raw)) {
          return { ok: false, error: `${fld.label} has an invalid option "${raw}".` };
        }
        payload[fld.key] = raw;
        break;
      }
      case 'minor':
      case 'bp':
      case 'int': {
        if (!/^-?\d+$/.test(raw)) {
          return { ok: false, error: `${fld.label} must be a whole integer (blank = UNSET, 0 = FREE).` };
        }
        const n = Number(raw);
        if (!Number.isSafeInteger(n)) {
          return { ok: false, error: `${fld.label} exceeds safe integer range.` };
        }
        if (n < 0 || (fld.min != null && n < fld.min)) {
          return { ok: false, error: `${fld.label} must be >= ${fld.min ?? 0}.` };
        }
        if (fld.exclusiveMin != null && n <= fld.exclusiveMin) {
          return { ok: false, error: `${fld.label} must be > ${fld.exclusiveMin}.` };
        }
        if (fld.max != null && n > fld.max) {
          return { ok: false, error: `${fld.label} must be <= ${fld.max}.` };
        }
        payload[fld.key] = n;
        break;
      }
      case 'decimal': {
        if (!/^-?\d+(\.\d+)?$/.test(raw)) {
          return { ok: false, error: `${fld.label} must be a valid decimal number.` };
        }
        if (fld.scale != null && raw.includes('.') && raw.split('.')[1]!.length > fld.scale) {
          return { ok: false, error: `${fld.label} supports at most ${fld.scale} decimal places.` };
        }
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || (fld.min != null && n < fld.min)) {
          return { ok: false, error: `${fld.label} must be >= ${fld.min ?? 0}.` };
        }
        if (fld.exclusiveMin != null && n <= fld.exclusiveMin) {
          return { ok: false, error: `${fld.label} must be > ${fld.exclusiveMin}.` };
        }
        if (fld.max != null && n > fld.max) {
          return { ok: false, error: `${fld.label} must be <= ${fld.max}.` };
        }
        payload[fld.key] = n;
        break;
      }
      case 'uuid': {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
          return { ok: false, error: `${fld.label} must be a valid UUID.` };
        }
        payload[fld.key] = raw;
        break;
      }
      case 'timestamptz': {
        const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)
          ? zonedDateTimeToUtcIso(raw, tz)
          : raw;
        if (!iso || Number.isNaN(new Date(iso).getTime())) {
          return { ok: false, error: `${fld.label} must be a valid date/time.` };
        }
        payload[fld.key] = iso;
        break;
      }
      default:
        payload[fld.key] = raw;
    }
  }

  // Enforce INTERNAL_COST non-visibility
  if (payload.rate_status === 'INTERNAL_COST') {
    payload.customer_visible = false;
  }

  // Cross-field checks matching DB constraints
  const effFrom = typeof payload.effective_from === 'string' ? Date.parse(payload.effective_from) : NaN;
  const effTo = typeof payload.effective_to === 'string' ? Date.parse(payload.effective_to) : NaN;
  if (Number.isFinite(effFrom) && Number.isFinite(effTo) && effTo <= effFrom) {
    return { ok: false, error: 'effective_to must be after effective_from.' };
  }

  const pairChecks: Array<[string, string, string]> = [
    ['min_amount_minor', 'max_amount_minor', 'max_amount_minor must be >= min_amount_minor.'],
    ['min_monthly_minor', 'max_monthly_minor', 'max_monthly_minor must be >= min_monthly_minor.'],
    ['min_cpc_minor', 'max_cpc_minor', 'max_cpc_minor must be >= min_cpc_minor.'],
    ['min_daily_budget_minor', 'max_daily_budget_minor', 'max_daily_budget_minor must be >= min_daily_budget_minor.'],
    ['min_total_budget_minor', 'max_total_budget_minor', 'max_total_budget_minor must be >= min_total_budget_minor.'],
    ['min_order_value_minor', 'max_order_value_minor', 'max_order_value_minor must be >= min_order_value_minor.'],
    ['wallet_min_topup_minor', 'wallet_max_topup_minor', 'wallet_max_topup_minor must be >= wallet_min_topup_minor.'],
    ['min_premium_minor', 'max_coverage_minor', 'max_coverage_minor must be >= min_premium_minor.'],
  ];
  for (const [loK, hiK, msg] of pairChecks) {
    const lo = payload[loK];
    const hi = payload[hiK];
    if (typeof lo === 'number' && typeof hi === 'number' && hi < lo) {
      return { ok: false, error: msg };
    }
  }

  if (schema.tableName === 'wh_storage_age_tiers') {
    const minA = payload.min_age_days as number | null | undefined;
    const maxA = payload.max_age_days as number | null | undefined;
    if (maxA != null && (minA == null || maxA < minA)) {
      return { ok: false, error: 'max_age_days requires min_age_days and must be >= min_age_days.' };
    }
    const mode = payload.rate_application_mode;
    const thresh = payload.day_threshold_replaces_standard as number | null | undefined;
    if (mode === 'replace_standard_rate' && thresh != null && minA != null && minA < thresh) {
      return { ok: false, error: 'Under replace_standard_rate, min_age_days must be >= day_threshold_replaces_standard.' };
    }
  }

  if (schema.tableName === 'shipping_rate_versions') {
    const dMin = payload.days_min as number | null | undefined;
    const dMax = payload.days_max as number | null | undefined;
    if (dMax != null && (dMin == null || dMax < dMin)) {
      return { ok: false, error: 'days_max requires days_min and must be >= days_min.' };
    }
  }

  if (schema.tableName === 'shipping_remote_postcodes') {
    const pf = payload.postcode_from;
    const pt = payload.postcode_to;
    if (typeof pf === 'string' && typeof pt === 'string' && pt < pf) {
      return { ok: false, error: 'postcode_to must be >= postcode_from.' };
    }
  }

  if (schema.tableName === 'pool_rate_versions') {
    const dep = payload.deposit_bp;
    const bal = payload.balance_bp;
    if (typeof dep === 'number' && typeof bal === 'number' && dep + bal !== 10000) {
      return { ok: false, error: 'deposit_bp + balance_bp must equal 10000 (100%).' };
    }
  }

  if (schema.tableName === 'internal_charge_rule_versions') {
    if (payload.from_division_code && payload.to_division_code && payload.from_division_code === payload.to_division_code) {
      return { ok: false, error: 'from_division_code and to_division_code must be different divisions.' };
    }
  }

  // Shape constraint check matching pricing_rate_shape_valid()
  const rs = String(payload.rate_status ?? 'UNSET');
  if (schema.shapeMode !== 'commercial_rules') {
    const amtKeys = schema.shapeAmountFields ?? ['amount_minor'];
    const bpKeys = schema.shapeBpFields ?? ['rate_bp'];
    const anyAmtSet = amtKeys.some((k) => payload[k] !== null && payload[k] !== undefined);
    const anyBpSet = bpKeys.some((k) => payload[k] !== null && payload[k] !== undefined);

    if (['UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED'].includes(rs)) {
      if (anyAmtSet || anyBpSet || payload.min_amount_minor != null || payload.max_amount_minor != null) {
        return { ok: false, error: `Status ${rs} requires all amount, rate_bp, and min/max fields to remain empty (NULL).` };
      }
      if (schema.tableName === 'charge_bound_rules' && (payload.min_monthly_minor != null || payload.max_monthly_minor != null)) {
        return { ok: false, error: `Status ${rs} requires min_monthly_minor and max_monthly_minor to remain empty.` };
      }
      if (schema.tableName === 'fx_rate_entries' && (payload.exchange_rate != null || payload.inverse_rate != null)) {
        return { ok: false, error: `Status ${rs} requires exchange_rate and inverse_rate to remain empty.` };
      }
    } else if (rs === 'FIXED' || rs === 'USAGE') {
      let hasPrimaryAmt = amtKeys.some((k) => payload[k] !== null && payload[k] !== undefined);
      if (schema.tableName === 'charge_bound_rules') {
        hasPrimaryAmt = [payload.amount_minor, payload.min_amount_minor, payload.max_amount_minor, payload.min_monthly_minor].some((v) => v != null);
      } else if (schema.tableName === 'fx_rate_entries') {
        hasPrimaryAmt = payload.amount_minor != null || payload.exchange_rate != null;
      }
      if (!hasPrimaryAmt) {
        return { ok: false, error: `Status ${rs} requires a non-negative amount field (enter 0 for FREE).` };
      }
    } else if (rs === 'PERCENTAGE') {
      if (!anyBpSet) {
        return { ok: false, error: 'Status PERCENTAGE requires a non-negative basis points (bp) value.' };
      }
    } else if ((rs === 'TIERED' || rs === 'PASS_THROUGH') && payload.amount_minor != null) {
      return { ok: false, error: `Status ${rs} requires base amount_minor to remain empty.` };
    }
  }

  return { ok: true, payload };
}

export function validateServiceRateTiers(
  rows: ServiceRateTierInput[],
): { ok: true; tiers: Array<{ min_qty: number; max_qty: number | null; amount_minor: number | null; rate_bp: number | null; currency: string }> } | { ok: false; error: string } {
  if (!rows.length) return { ok: false, error: 'Add at least one tier row.' };
  const parsed: Array<{ min_qty: number; max_qty: number | null; amount_minor: number | null; rate_bp: number | null; currency: string }> = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const minStr = r.min_qty.trim();
    const maxStr = r.max_qty.trim();
    const amtStr = r.amount_minor.trim();
    const bpStr = r.rate_bp.trim();
    const cur = (r.currency || 'USD').trim().toUpperCase();

    if (!minStr || !/^\d+(\.\d{1,4})?$/.test(minStr)) {
      return { ok: false, error: `Tier ${i + 1}: min_qty must be a non-negative number.` };
    }
    const minQ = Number(minStr);
    let maxQ: number | null = null;
    if (maxStr !== '') {
      if (!/^\d+(\.\d{1,4})?$/.test(maxStr)) {
        return { ok: false, error: `Tier ${i + 1}: max_qty must be a non-negative number or blank.` };
      }
      maxQ = Number(maxStr);
      if (maxQ < minQ) {
        return { ok: false, error: `Tier ${i + 1}: max_qty must be >= min_qty.` };
      }
    }
    let amt: number | null = null;
    if (amtStr !== '') {
      if (!/^\d+$/.test(amtStr)) return { ok: false, error: `Tier ${i + 1}: amount_minor must be a non-negative integer.` };
      amt = Number(amtStr);
    }
    let bp: number | null = null;
    if (bpStr !== '') {
      if (!/^\d+$/.test(bpStr)) return { ok: false, error: `Tier ${i + 1}: rate_bp must be a non-negative integer.` };
      bp = Number(bpStr);
    }
    if (amt === null && bp === null) {
      return { ok: false, error: `Tier ${i + 1}: enter amount_minor or rate_bp (0 = FREE).` };
    }
    if (!/^[A-Z]{3}$/.test(cur)) {
      return { ok: false, error: `Tier ${i + 1}: currency must be a 3-letter ISO code.` };
    }
    parsed.push({ min_qty: minQ, max_qty: maxQ, amount_minor: amt, rate_bp: bp, currency: cur });
  }

  parsed.sort((a, b) => a.min_qty - b.min_qty);
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1]!;
    const cur = parsed[i]!;
    if (prev.max_qty === null || cur.min_qty <= prev.max_qty) {
      return { ok: false, error: `Tier ${i + 1} overlaps the previous bracket (min_qty must exceed prior max_qty).` };
    }
  }

  return { ok: true, tiers: parsed };
}

export function validatePurchasingCommissionTiers(
  rows: PurchasingCommissionTierInput[],
): {
  ok: true;
  tiers: Array<{
    min_order_value_minor: number;
    max_order_value_minor: number | null;
    amount_minor: number | null;
    rate_bp: number | null;
    floor_amount_minor: number | null;
    currency: string;
  }>;
} | { ok: false; error: string } {
  if (!rows.length) return { ok: false, error: 'Add at least one commission tier row.' };
  const parsed: Array<{
    min_order_value_minor: number;
    max_order_value_minor: number | null;
    amount_minor: number | null;
    rate_bp: number | null;
    floor_amount_minor: number | null;
    currency: string;
  }> = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const minStr = r.min_order_value_minor.trim();
    const maxStr = r.max_order_value_minor.trim();
    const amtStr = r.amount_minor.trim();
    const bpStr = r.rate_bp.trim();
    const floorStr = r.floor_amount_minor.trim();
    const cur = (r.currency || 'USD').trim().toUpperCase();

    if (!minStr || !/^\d+$/.test(minStr)) {
      return { ok: false, error: `Tier ${i + 1}: min_order_value_minor must be a non-negative integer.` };
    }
    const minV = Number(minStr);
    let maxV: number | null = null;
    if (maxStr !== '') {
      if (!/^\d+$/.test(maxStr)) return { ok: false, error: `Tier ${i + 1}: max_order_value_minor must be a non-negative integer or blank.` };
      maxV = Number(maxStr);
      if (maxV < minV) return { ok: false, error: `Tier ${i + 1}: max_order_value_minor must be >= min_order_value_minor.` };
    }
    let amt: number | null = null;
    if (amtStr !== '') {
      if (!/^\d+$/.test(amtStr)) return { ok: false, error: `Tier ${i + 1}: amount_minor must be a non-negative integer.` };
      amt = Number(amtStr);
    }
    let bp: number | null = null;
    if (bpStr !== '') {
      if (!/^\d+$/.test(bpStr)) return { ok: false, error: `Tier ${i + 1}: rate_bp must be a non-negative integer.` };
      bp = Number(bpStr);
    }
    let floorAmt: number | null = null;
    if (floorStr !== '') {
      if (!/^\d+$/.test(floorStr)) return { ok: false, error: `Tier ${i + 1}: floor_amount_minor must be a non-negative integer.` };
      floorAmt = Number(floorStr);
    }
    if (amt === null && bp === null) {
      return { ok: false, error: `Tier ${i + 1}: enter amount_minor or rate_bp (0 = FREE).` };
    }
    if (!/^[A-Z]{3}$/.test(cur)) {
      return { ok: false, error: `Tier ${i + 1}: currency must be a 3-letter ISO code.` };
    }
    parsed.push({
      min_order_value_minor: minV,
      max_order_value_minor: maxV,
      amount_minor: amt,
      rate_bp: bp,
      floor_amount_minor: floorAmt,
      currency: cur,
    });
  }

  parsed.sort((a, b) => a.min_order_value_minor - b.min_order_value_minor);
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1]!;
    const cur = parsed[i]!;
    if (prev.max_order_value_minor === null || cur.min_order_value_minor <= prev.max_order_value_minor) {
      return { ok: false, error: `Tier ${i + 1} overlaps the previous bracket.` };
    }
  }

  return { ok: true, tiers: parsed };
}

/**
 * Generates a value-free CSV header row for bulk draft import (zero commercial values).
 */
export function buildEmptyCsvTemplate(schema: GovernedRateTableSchema): string {
  const cols = [
    'scope_key',
    'note',
    ...schema.fields
      .filter((fld) => !fld.readOnly && fld.kind !== 'text_array' && fld.key !== 'effective_timezone')
      .slice(0, 14)
      .map((fld) => fld.key),
  ];
  return `${cols.join(',')}\n`;
}

export interface BulkDraftValidationError {
  row_number: number;
  field: string;
  code: string;
  message: string;
}

export interface BulkDraftImportResult {
  ok: boolean;
  status: string;
  batch_id: string | null;
  created_count: number;
  draft_ids: string[];
  error_count: number;
  errors: BulkDraftValidationError[];
}

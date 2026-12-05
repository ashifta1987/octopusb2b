/**
 * View models for the ODS Shop & Public Product Page (client-safe; what the presentational components receive as props).
 * Money is in MINOR units (cents) of `currency`; components divide by 100 cleanly.
 * White-label guarantee: ZERO supplier legal name, address, street city, supplier_id, factory_model, cost, or margin
 * may ever enter this type or props. On Sourcing product pages ONLY, `factoryCode` carries suppliers.code (e.g. OCT-1132).
 */
import type { ProductCardImage } from '@octopus/ui/components/product-card';
import type { SourcingCardModel } from '../../_lib/cards';
import type { PriceTier } from './price';
import type { CertEntry } from './white-label';

export type CategoryOption = { slug: string; name: string; level: number; count: number };

export type ProductListVM = {
  items: SourcingCardModel[];
  total: number;
  page: number;
  pages: number;
  currency: string;
};

export type CustomiseOption = { value: string; label: string; minimum: string; description: string };
export type ProductQuestion = { q: string; a: string };

export type OpenPoolSummary = {
  id: string;
  code: string;
  targetQty: number;
  filledQty: number;
  minPledge: number;
  poolPriceCents: number | null;
  depositPct: number;
  buyers: number;
  deadlineAt: string;
};

export type PoolRuleConfig = {
  enabled: boolean;
  depositPct: number;
  minDays: number;
  maxDays: number;
  defaultDays: number;
  minPledgeDefault: number;
  maxBuyers: number;
};

export type ProductLogisticsVM = {
  productSizeMm: string | null;
  colourBoxMm: string | null;
  cartonSizeMm: string | null;
  qtyPerCarton: string | null;
  netWeight: string | null;
  grossWeight: string | null;
};

export type RequestPathKind = 'rfq' | 'pool' | 'sample' | 'brand' | 'dropship';

export type ProductPageVM = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  sellingPoints: string[];
  images: ProductCardImage[];
  verified: boolean;
  /** Octopus Factory No. (suppliers.code e.g. OCT-1132), surfaced ONLY on Sourcing product pages. */
  factoryCode: string | null;
  factoryCountry: string;
  factoryProvince: string | null;
  factoryVideoUrl: string | null;
  inTheBox: string | null;
  certifications: CertEntry[];
  logistics: ProductLogisticsVM;
  customisable: boolean;
  samplesAvailable: boolean;
  dropshipReady: boolean;
  readyToShip: boolean;
  unit: string;
  unitPlural: string;
  moq: number;
  leadDays: number | null;
  tiers: PriceTier[];
  currency: string;
  currencyCode: string;
  rfqFeeCents: number | null;
  sampleCents: number | null;
  shipsFrom: string;
  shippingEstimate: { sea: string | null; air: string | null } | null;
  shippingNotes: string[];
  incoterm: string | null;
  hsCode: string | null;
  hsIndicative: boolean;
  packing: string | null;
  specs: { name: string; value: string }[];
  breadcrumbs: { label: string; href?: string }[];
  categoryId: string | null;
  categoryName: string | null;
  categorySlug: string | null;
  pool: { code: string } | null;
  poolMinPledge: number | null;
  openPools: OpenPoolSummary[];
  poolRules: PoolRuleConfig;
  customise: CustomiseOption[];
  questions: ProductQuestion[];
  similar: SourcingCardModel[];
};

export type ActorAddress = { id: string; label: string | null; line1: string; city: string; country: string };

/** Viewer context + form defaults (safe for both signed-in shop and public /p/[slug]). */
export type ShopActor = {
  signedIn?: boolean;
  orgId?: string | null;
  canAct: boolean;
  reason: string | null;
  country: string | null;
  cartCount: number;
  walletAvailableCents?: number | null;
  walletEnabled?: boolean;
  cardEnabled?: boolean;
  managerName?: string | null;
  addresses?: ActorAddress[];
  termsId?: string | null;
  area?: 'shop' | 'public';
  /** 298: signed-in owner/buyer whose company is approved for dropshipping (company_services dropship 'on') — may ask for
   * private dropshipping (their own stock pool). Anyone else never sees that option. */
  privateDropship?: boolean;
};

export type ActionFail = { ok: false; error: string; field?: string };
export type AddToCartFn = (productId: string, quantity?: number) => Promise<{ ok: true; count: number } | ActionFail>;

export type SubmitRfqFn = (input: {
  productId: string;
  quantity: number;
  targetPrice: string;
  incoterm?: 'EXW' | 'FOB' | 'CIF' | 'DDP';
  country: string;
  city: string;
  certifications?: string[];
  customisation: string[];
  notes: string;
  idem: string;
}) => Promise<{ ok: true; id: string; code: string; managerName?: string | null } | ActionFail>;

export type SubmitSampleFn = (input: {
  productId: string;
  productTitle: string;
  quantity: number;
  sampleType?: 'standard' | 'branded';
  courier?: string;
  courierBilling?: 'wallet' | 'buyer_account';
  courierAccount?: string;
  addressLine?: string;
  country: string;
  city: string;
  notes: string;
  idem: string;
}) => Promise<{ ok: true; id: string; code: string | null; managerName?: string | null } | ActionFail>;

export type SubmitDropshipFn = (input: {
  productId: string;
  productTitle: string;
  salesChannel: 'shopify' | 'woocommerce' | 'wix' | 'amazon' | 'ebay' | 'tiktok' | 'other';
  storeUrl: string;
  ordersPerMonth: string;
  parcelBranding: 'neutral' | 'brand_label_insert' | 'make_my_brand';
  retailPriceRule?: string;
  carrierPreference: 'cheapest' | 'yunexpress' | '4px' | 'express';
  notes?: string;
  idem: string;
}) => Promise<{ ok: true; id: string; code: string | null; managerName?: string | null } | ActionFail>;

export type SubmitPrivatePoolFn = (input: {
  productId: string;
  quantity: number;
  branding: boolean;
  market: string;
  notes?: string;
}) => Promise<{ ok: true; id: string; code: string } | ActionFail>;

export type LoadSimilarFn = (productId: string, categoryId: string | null) => Promise<{ items: SourcingCardModel[] } | { error: string }>;

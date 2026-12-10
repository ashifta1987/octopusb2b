/**
 * Warehouse OS · W4 — carrier adapter interface (lib/carriers). Business code depends only on this; YunExpress / 4PX / sandbox
 * are swappable per warehouse account. Credentials are never in the database: an account names the server environment-variable
 * PREFIX (e.g. FOURPX_FS01) and the adapter reads `${prefix}_APP_KEY` / `${prefix}_APP_SECRET` at call time (YunExpress:
 * `${prefix}_APP_ID` / `${prefix}_APP_SECRET`, see lib/carriers/yunexpress.ts).
 */
export type CarrierCode = 'yunexpress' | '4px';
export type AccountMode = 'sandbox' | 'live';

export type CarrierAccountRef = { id: string; carrier: CarrierCode; name: string; mode: AccountMode; credentialEnv: string | null };

/**
 * Which environment-variable names an account's credential PREFIX expands to, per carrier. The header above
 * states this in prose; screens need it as data, so it lives here instead of as a `carrier === 'yunexpress'`
 * conditional in a React component — CLAUDE.md rule 1 ("no partner name in a conditional outside an adapter"),
 * which two carrier screens were breaking with a duplicated copy of the same ternary.
 *
 * Names only. Values are read server-side by the adapters (lib/carriers/yunexpress.ts, fourpx.ts) and never
 * reach a client component. Keep these in step with those two credential readers.
 */
export const CARRIER_CREDENTIAL_SUFFIXES: Record<CarrierCode, { id: string; secret: string }> = {
  yunexpress: { id: '_APP_ID', secret: '_APP_SECRET' },
  '4px': { id: '_APP_KEY', secret: '_APP_SECRET' },
};

/** "YUNEXPRESS_FS01_APP_ID and _APP_SECRET" — what a screen tells an admin to set for this account. */
export function carrierCredentialNames(carrier: CarrierCode, credentialEnv: string | null): string {
  const s = CARRIER_CREDENTIAL_SUFFIXES[carrier];
  return `${credentialEnv ?? ''}${s.id} and ${s.secret}`;
}

export type LabelAddress = { name: string; phone?: string | null; line1?: string | null; line2?: string | null; city?: string | null; region?: string | null; postcode?: string | null; country: string };

export type LabelRequest = {
  orderCode: string;
  /** client / store order reference shown on the label (never a supplier name) */
  reference: string;
  parcelSeq: number;
  parcelCount: number;
  weightG: number | null;
  serviceCode: string;
  serviceName: string;
  dangerousGoods: string[];
  shipTo: LabelAddress;
  shipFrom: { name: string; city: string; province?: string | null; country: string; address?: string | null; phone?: string | null };
  items: { sku: string; name: string; qty: number; unitWeightG: number | null }[];
  /**
   * C0 · customs declaration from wh_customs_check() (Dropship parcels: required; the database refuses the label without it).
   * Declared value = what the buyer paid (locked at intake), never the cost. Integer US cents.
   */
  customs?: LabelCustoms | null;
};

export type LabelCustomsItem = {
  sku: string; descriptionEn: string; hsCode: string | null; qty: number; unitValueCents: number | null; valueCents: number | null;
  originCountry: string | null; unitWeightG: number | null; battery: boolean; liquid: boolean; magnet: boolean;
};
export type LabelCustoms = {
  scope: 'dropship' | 'client_order' | 'domestic';
  currency: 'USD';
  declaredValueCents: number | null;
  /** Declaration term: DDP = duties paid by the sender (the carrier clears and pays them, included in its rate); DAP = paid by the receiver. */
  dutyType: 'DDP' | 'DAP' | null;
  items: LabelCustomsItem[];
};

export type LabelResult = { trackingNo: string; pdf: Uint8Array; carrierRef?: string };

export type CarrierTrackingEvent = {
  providerEventId: string;
  status: 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception' | 'returned' | 'info';
  description: string;
  location?: string | null;
  occurredAt: string;
};

export interface CarrierAdapter {
  readonly carrier: CarrierCode;
  readonly mode: AccountMode;
  createLabel(req: LabelRequest): Promise<LabelResult>;
  cancelLabel(trackingNo: string): Promise<void>;
  fetchTracking(trackingNo: string): Promise<CarrierTrackingEvent[]>;
  /** CONN S4 · "Test connection": do the server credentials work? Plain words for staff; never contains a key. */
  validateCredentials(): Promise<{ ok: boolean; message: string }>;
  /** Live freight quote from the carrier, where the carrier offers one. Optional: adapters without it fall back to rate cards. */
  quote?(req: QuoteRequest, opts?: { timeoutMs?: number }): Promise<QuoteOption[]>;
  /**
   * True when a LIVE-mode adapter is pointed at the carrier's own test system (its sandbox host): labels are real carrier
   * test waybills, nothing is billable, and its prices are test prices that must never reach a customer.
   */
  readonly testEndpoint?: boolean;
  /** The carrier's shipping products available to this account (for importing services), where the carrier offers a list. */
  listServices?(country?: string): Promise<{ code: string; name: string }[]>;
}

/** Carrier-neutral freight quote request. Weights in grams, sizes in centimetres. */
export type QuoteRequest = {
  country: string;
  weightG: number;
  postcode?: string | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  battery?: boolean;
  liquid?: boolean;
  magnet?: boolean;
};

/** One priced option. `source` says where the number came from: the carrier's live API or our rate card. */
export type QuoteOption = {
  serviceCode: string;
  serviceName: string;
  /** total price in the currency's minor units (cents, fen) */
  priceMinor: number;
  /** ISO 4217 */
  currency: string;
  source: 'live' | 'rate_card';
  daysMin?: number | null;
  daysMax?: number | null;
};

/** One outbound carrier HTTP call, for integration_logs (the caller writes the row; adapters never touch the database). */
export type CarrierCallLog = {
  endpoint: string;
  status: number;
  durationMs: number;
  error?: string;
  /**
   * What happened, in words for the log summary: "no answer (timed out after N ms)", "refused (<carrier code>): <message>",
   * "no price for this lane". Carrier text is redacted by the adapter first: never a key, token, signature or signed date.
   */
  outcome?: string;
};
export type CarrierAdapterOptions = { onCall?: (c: CarrierCallLog) => void | Promise<void> };

/** A carrier problem in words for staff (never contains credentials). */
export class CarrierError extends Error {
  constructor(
    public readonly code: 'NOT_CONNECTED' | 'SANDBOX_STAGING_ONLY' | 'NOT_BUILT' | 'CARRIER_REFUSED' | 'CARRIER_UNREACHABLE',
    message: string,
    /** Set when the carrier already created a (billable) order before the failure, so the caller can cancel it. */
    public readonly createdTrackingNo?: string,
    /** Why, where known: the carrier's own refusal code and message (redacted), or the time budget that ran out. */
    public readonly detail?: { carrierCode?: string; carrierMessage?: string; timedOutMs?: number },
  ) {
    super(message);
    this.name = 'CarrierError';
  }
}

export const CARRIER_NAME: Record<CarrierCode, string> = { yunexpress: 'YunExpress', '4px': '4PX' };

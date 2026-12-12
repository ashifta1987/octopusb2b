import 'server-only';
import crypto from 'node:crypto';
import { asciiText } from './fourpx';
import {
  CarrierError, type CarrierAdapter, type CarrierAdapterOptions, type CarrierTrackingEvent, type LabelRequest, type LabelResult, type QuoteOption,
  type QuoteRequest,
} from './types';
import type { CarrierAccountCredentials } from './credentials';

/**
 * Warehouse OS · YunExpress adapter — YunExpress OPEN API (open.yunexpress.cn, "云途开放平台"), the newer system that issues an
 * AppID + API key ("appSecret") per customer account. Verified against the official docs on 4 Dec 2026:
 *   - token:  POST {base}/openapi/oauth2/token  { grantType: 'client_credentials', appId, appSecret }  → { accessToken, expiresIn: 7200 }
 *             (`sourceKey` is only for ERP/platform integrations; a direct customer account must NOT send it — verified, it is refused)
 *   - every call: headers `token`, `date` (ms), `sign` = base64(HMAC-SHA256(appSecret, "body={json}&date={ms}&method={M}&uri={path}"))
 *             ("body=…&" only when there is a body; uri = path without the query string), plus `Accept-Language: en-US`
 *             (without it the gateway refuses with 02050024 "regional language not supported" — verified)
 *   - production https://openapi.yunexpress.cn · sandbox https://openapi-sbx.yunexpress.cn (separate sandbox AppID/secret)
 *   - envelope { success, code, msg, result | detail }
 *
 * Credentials are never in the database. The carrier account names an env-var PREFIX (wh_carrier_accounts.credential_env, e.g.
 * YUNEXPRESS_FS01); the CALLER resolves `${prefix}_APP_ID`, `${prefix}_APP_SECRET` and optional `${prefix}_API_BASE` (point it at
 * the sandbox host while testing with sandbox keys) through lib/carriers/credentials.ts and passes the values in — this adapter
 * never reads process.env (CLAUDE.md rule 2). Without them it refuses with "not connected" — it never invents a label.
 */
export const YUNEXPRESS_PROD_BASE = 'https://openapi.yunexpress.cn';
export const YUNEXPRESS_SANDBOX_BASE = 'https://openapi-sbx.yunexpress.cn';

type YunCreds = { appId: string; appSecret: string; base: string };

/** Is this base URL YunExpress' sandbox (test) host? */
export function isYunExpressSandboxBase(base: string): boolean {
  try {
    return new URL(base).host === new URL(YUNEXPRESS_SANDBOX_BASE).host;
  } catch {
    return false;
  }
}

/** The resolved account values as this adapter uses them (production host unless the account names another). */
function yunExpressCreds(a: CarrierAccountCredentials): YunCreds | null {
  const c = a.credentials;
  if (!c) return null;
  return { appId: c.id, appSecret: c.secret, base: (c.base || YUNEXPRESS_PROD_BASE).replace(/\/+$/, '') };
}

/** YunExpress OPEN API request signature (docs: "Signature algorithm"). */
export function yunExpressSign(p: { method: string; uri: string; date: string; body?: string | null; appSecret: string }): string {
  const content = `${p.body ? `body=${p.body}&` : ''}date=${p.date}&method=${p.method.toUpperCase()}&uri=${p.uri}`;
  return crypto.createHmac('sha256', p.appSecret).update(content, 'utf8').digest('base64');
}

/**
 * YunExpress track node codes (docs: "Trajectory Node Table") → our statuses. The package_status letter
 * (T in transit, D delivered, E exception, R returned) is the fallback for nodes we have not listed.
 */
export function yunExpressStatus(node: string | null | undefined, packageStatus?: string | null): CarrierTrackingEvent['status'] {
  const n = (node ?? '').toUpperCase();
  if (n === 'DELIVERED') return 'delivered';
  if (n === 'DELIVERY_ATTEMPT') return 'out_for_delivery';
  if (/^RETURN/.test(n)) return 'returned';
  if (/^(PACKAGE_EXCEPTION|PACKAGE_LOST|DELIVERY_FAILURE|CUSTOMS_HOLD|CUSTOMS_DELAY|AIRPORT_HOLD)$/.test(n)) return 'exception';
  if (/^(ORDER_CREATION|PRE_ADVICING|PRE_INFO|EDD|CHANGE_WAYBILL_INFO|OTHER)$/.test(n)) return 'info';
  if (n) return 'in_transit';
  const s = (packageStatus ?? '').toUpperCase();
  if (s === 'D') return 'delivered';
  if (s === 'R') return 'returned';
  if (s === 'E') return 'exception';
  if (s === 'T') return 'in_transit';
  return 'info';
}

type Envelope<T> = { success?: boolean; code?: string | null; msg?: string | null; result?: T; detail?: T };

type TrackEvent = {
  process_time?: string; process_utc_time?: string; process_content?: string; process_location?: string; process_city?: string;
  process_province?: string; process_country?: string; track_node_code?: string;
};
type TrackResult = { order_number?: string; package_status?: string; track_Info?: { waybill_number?: string; track_events?: TrackEvent[] | null } | null };

/** YunExpress writes Chinese yuan as "RMB"; everything else is already ISO 4217. */
export function yunExpressCurrency(c: string | null | undefined): string {
  const u = (c ?? '').trim().toUpperCase();
  return u === 'RMB' ? 'CNY' : u || 'CNY';
}

/** Access tokens last 2 hours; reuse one per AppID until 5 minutes before it expires. */
const tokenCache = new Map<string, { token: string; expiresAt: number }>();
export function clearYunExpressTokenCache() {
  tokenCache.clear();
}

/** YunExpress' own error codes that mean "this waybill is not (or no longer) there". */
const ORDER_GONE = new Set(['02039006', '02031002', '02041002', '02041003']);
/** Create refused because this customer order number was already used (a retry after a lost response). */
const DUPLICATE_ORDER = new Set(['02039066', '02039015']);
/** Price trial: YunExpress' "no suitable price" codes (02060004–02060019) — no live option for this lane, not a fault. */
const NO_PRICE = /^02060(00[4-9]|01\d)$/;

export class YunExpressAdapter implements CarrierAdapter {
  readonly carrier = 'yunexpress' as const;
  readonly mode = 'live' as const;
  /** Pointed at https://openapi-sbx.yunexpress.cn (the account's `_API_BASE`): free test waybills, test prices. */
  readonly testEndpoint: boolean;
  private readonly creds: YunCreds;
  constructor(account: CarrierAccountCredentials, private readonly fetchImpl: typeof fetch = fetch, private readonly opts: CarrierAdapterOptions = {}) {
    const c = yunExpressCreds(account);
    if (!c) throw new CarrierError('NOT_CONNECTED', `YunExpress is not connected: the server settings ${account.credentialEnv ?? '(none named)'}_APP_ID / _APP_SECRET are missing.`);
    this.creds = c;
    this.testEndpoint = isYunExpressSandboxBase(c.base);
  }

  /** One integration_logs row per outbound call, through the caller's hook. Never contains a key or a token. */
  private async log(endpoint: string, status: number, t0: number, error?: string, outcome?: string) {
    if (!this.opts.onCall) return;
    try {
      await this.opts.onCall({ endpoint, status, durationMs: Date.now() - t0, error, outcome });
    } catch {
      /* logging never breaks a carrier call */
    }
  }

  /** Carrier text for a log row: the app secret, the access token and this call's signed headers are cut out first. */
  private redact(text: string, extra: (string | null | undefined)[] = []): string {
    let out = text;
    for (const s of [this.creds.appSecret, ...extra]) if (s && s.length >= 4) out = out.split(s).join('[redacted]');
    return out;
  }

  /** Why fetch threw: our own time budget ran out (AbortSignal.timeout) or the connection failed. */
  private unreachable(e: unknown, endpoint: string, t0: number, budgetMs: number): Promise<never> {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    const outcome = timedOut ? `no answer (timed out after ${budgetMs} ms)` : 'no answer (connection failed)';
    return this.log(endpoint, 0, t0, 'no answer', outcome).then(() => {
      throw new CarrierError(
        'CARRIER_UNREACHABLE',
        timedOut ? `YunExpress did not answer within ${budgetMs} ms.` : 'YunExpress did not answer. Try again in a minute.',
        undefined,
        timedOut ? { timedOutMs: budgetMs } : undefined,
      );
    });
  }

  /** Time left before `deadlineAt` (at least 1 ms), or `fallbackMs` when the caller set no deadline. */
  private static budget(deadlineAt: number | undefined, fallbackMs: number): number {
    return deadlineAt === undefined ? fallbackMs : Math.max(1, deadlineAt - Date.now());
  }

  private async token(deadlineAt?: number): Promise<string> {
    const key = `${this.creds.base}|${this.creds.appId}`;
    const hit = tokenCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.token;
    let res: Response;
    const t0 = Date.now();
    const budgetMs = YunExpressAdapter.budget(deadlineAt, 20_000);
    try {
      res = await this.fetchImpl(`${this.creds.base}/openapi/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grantType: 'client_credentials', appId: this.creds.appId, appSecret: this.creds.appSecret }),
        signal: AbortSignal.timeout(budgetMs),
      });
    } catch (e) {
      return this.unreachable(e, 'POST /openapi/oauth2/token', t0, budgetMs);
    }
    const json = (await res.json().catch(() => null)) as { accessToken?: string; expiresIn?: number; message?: string; code?: string } | null;
    if (!res.ok || !json?.accessToken) {
      const why = res.status === 412 ? 'the AppID or API key is wrong' : json?.message || `HTTP ${res.status}`;
      const code = json?.code ? String(json.code) : undefined;
      const said = this.redact(String(why)).slice(0, 160);
      await this.log('POST /openapi/oauth2/token', res.status, t0, 'refused', `refused${code ? ` (${code})` : ''}: ${said}`);
      throw new CarrierError('CARRIER_REFUSED', `YunExpress refused the credentials: ${said}`, undefined, { carrierCode: code, carrierMessage: said });
    }
    await this.log('POST /openapi/oauth2/token', res.status, t0);
    const ttl = Math.max(60, (json.expiresIn ?? 7200) - 300) * 1000;
    tokenCache.set(key, { token: json.accessToken, expiresAt: Date.now() + ttl });
    return json.accessToken;
  }

  /**
   * One signed call. Returns the envelope's `result` (or `detail`); throws CarrierError with YunExpress' code in the message.
   * Logged once, after the answer is read, so the row carries YunExpress' own refusal code and message (redacted).
   * `deadlineAt` (epoch ms) bounds the whole call including a token fetch, so the caller's own guard never fires first.
   * `describe` lets a method name the outcome in its own words (e.g. "no price for this lane").
   */
  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: {
      query?: Record<string, string>; body?: unknown; deadlineAt?: number;
      describe?: (r: { ok: boolean; code?: string; message: string; result: T | undefined }) => string | undefined;
    } = {},
  ): Promise<T> {
    const tok = await this.token(opts.deadlineAt);
    const body = opts.body === undefined ? null : JSON.stringify(opts.body);
    const date = String(Date.now());
    const sign = yunExpressSign({ method, uri: path, date, body, appSecret: this.creds.appSecret });
    const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : '';
    const endpoint = `${method} ${path}`;
    let res: Response;
    let json: (Envelope<T> & { message?: string }) | null;
    const t0 = Date.now();
    const budgetMs = YunExpressAdapter.budget(opts.deadlineAt, 25_000);
    try {
      res = await this.fetchImpl(`${this.creds.base}${path}${qs}`, {
        method,
        headers: { 'content-type': 'application/json', 'accept-language': 'en-US', token: tok, date, sign },
        body: body ?? undefined,
        signal: AbortSignal.timeout(budgetMs),
      });
      json = (await res.json().catch((e: unknown) => {
        if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw e; // body cut off by our budget
        return null;
      })) as (Envelope<T> & { message?: string }) | null;
    } catch (e) {
      return this.unreachable(e, endpoint, t0, budgetMs);
    }
    if (res.status === 401) tokenCache.delete(`${this.creds.base}|${this.creds.appId}`);
    const refused = !json || !res.ok || json.success === false;
    const code = json?.code ? String(json.code) : undefined;
    const message = this.redact(String(json?.msg || json?.message || (json ? `HTTP ${res.status}` : `HTTP ${res.status}, no readable answer`)), [tok, sign, date]).slice(0, 200);
    const result = json ? (json.result ?? json.detail) : undefined;
    const own = opts.describe?.({ ok: !refused, code, message, result });
    const outcome = own ?? (refused ? `refused${code ? ` (${code})` : ''}: ${message}` : undefined);
    await this.log(endpoint, res.status, t0, refused ? 'refused' : undefined, outcome);
    if (refused) {
      throw new CarrierError(
        res.status >= 500 ? 'CARRIER_UNREACHABLE' : 'CARRIER_REFUSED',
        `YunExpress refused${code ? ` (${code})` : ''}: ${message}`,
        undefined,
        { carrierCode: code, carrierMessage: message },
      );
    }
    return result as T;
  }

  async createLabel(req: LabelRequest): Promise<LabelResult> {
    const to = req.shipTo;
    const c = req.customs;
    if (!c || (c.scope === 'dropship' && (c.declaredValueCents == null || !c.dutyType || c.items.length === 0))) {
      throw new CarrierError('CARRIER_REFUSED', 'The customs declaration is missing for this parcel. Run the customs check again.');
    }
    if (!req.weightG || req.weightG <= 0) throw new CarrierError('CARRIER_REFUSED', 'Weigh the parcel first: YunExpress needs the weight.');
    if (!to.city || !to.line1 || !to.postcode) {
      throw new CarrierError('CARRIER_REFUSED', 'YunExpress needs the street, city and postcode of the receiver. Complete the address.');
    }
    // YunExpress requires a unit price and unit weight on every customs line.
    const totalQty = c.items.reduce((n, i) => n + i.qty, 0) || 1;
    const lines = c.items.map((i) => {
      const unitCents = i.unitValueCents ?? (i.valueCents != null && i.qty ? Math.round(i.valueCents / i.qty) : null);
      const unitG = i.unitWeightG ?? Math.max(1, Math.round(req.weightG! / totalQty));
      return { i, unitCents, unitG };
    });
    if (lines.length === 0 || lines.some((l) => l.unitCents == null)) {
      throw new CarrierError('CARRIER_REFUSED', 'YunExpress needs a declared value for every item. Add the value in the customs check.');
    }
    // Restricted goods must be declared on the waybill, not inferred from the quote's package_type. The flags
    // reach us on req.dangerousGoods (warehouse plan) and on each customs line (battery / liquid / magnet);
    // 4PX consumes them (fourpx.ts: include_battery), this adapter historically did not and sent every parcel
    // as sensitive_type 'W'. YunExpress does classify these — OMS spec 1.5.0 §3.3 lists 816/817/818/820 for
    // lithium batteries and 821 for magnetised materials — but our Open API field reference does not give the
    // values `sensitive_type` accepts beyond ordinary goods. Until YunExpress confirms them we refuse the
    // label: a parcel shipped under a declaration that does not mention its lithium cell is worse than no
    // label. Replace this guard with the mapping once the carrier supplies the vocabulary.
    const restricted = new Set<string>();
    for (const d of req.dangerousGoods) if (d?.trim()) restricted.add(d.trim().toLowerCase());
    for (const i of c.items) {
      if (i.battery) restricted.add('battery');
      if (i.liquid) restricted.add('liquid');
      if (i.magnet) restricted.add('magnet');
    }
    if (restricted.size > 0) {
      throw new CarrierError(
        'CARRIER_REFUSED',
        `This parcel declares restricted goods (${[...restricted].sort().join(', ')}). YunExpress needs them declared on the waybill and Octopus cannot do that yet, so the label is refused rather than sent as ordinary goods. Ask YunExpress which sensitive_type value applies on the Open API.`,
      );
    }
    const orderNo = `${req.orderCode}-P${req.parcelSeq}`;
    const kg = (g: number) => Math.round(g) / 1000;
    const body = {
      product_code: req.serviceCode,
      customer_order_number: orderNo,
      weight_unit: 'KG',
      size_unit: 'CM',
      sensitive_type: 'W', // ordinary goods; restricted parcels are refused above until the carrier confirms the other values
      label_type: 'PDF',
      packages: [{ weight: kg(req.weightG) }],
      receiver: {
        first_name: asciiText(to.name).slice(0, 50) || 'Receiver',
        country_code: to.country.toUpperCase(),
        province: to.region ?? undefined,
        city: to.city,
        address_lines: [to.line1, to.line2].filter((l): l is string => Boolean(l && l.trim())).slice(0, 3),
        postal_code: to.postcode,
        phone_number: to.phone ?? undefined,
      },
      declaration_info: lines.map(({ i, unitCents, unitG }) => ({
        sku_code: i.sku,
        name_en: asciiText(i.descriptionEn).slice(0, 100) || 'Goods',
        quantity: i.qty,
        unit_price: Number((unitCents! / 100).toFixed(2)),
        unit_weight: kg(unitG),
        currency: c.currency,
        hs_code: i.hsCode ?? undefined,
        origin_country: i.originCountry ?? undefined,
      })),
      // No `sender`: YunExpress uses the account's registered pickup/public sender (02039160/02039161 if it has none).
    };

    let waybill = '';
    let lastMile: string | undefined;
    try {
      const r = await this.call<{ waybill_number?: string; tracking_number?: string }>('POST', '/v1/order/package/create', { body });
      waybill = (r?.waybill_number ?? '').trim();
      lastMile = r?.tracking_number?.trim() || undefined;
    } catch (e) {
      // A retry after a lost response: YunExpress already holds this order number → find its waybill instead of failing.
      const code = e instanceof CarrierError ? /\((\d+)\)/.exec(e.message)?.[1] : undefined;
      if (!code || !DUPLICATE_ORDER.has(code)) throw e;
      const info = await this.call<{ waybill_number?: string; tracking_number?: string } | { waybill_number?: string; tracking_number?: string }[]>(
        'GET', '/v1/order/info/get', { query: { order_number: orderNo } });
      const one = Array.isArray(info) ? info[0] : info;
      waybill = (one?.waybill_number ?? '').trim();
      lastMile = one?.tracking_number?.trim() || undefined;
    }
    if (!waybill) throw new CarrierError('CARRIER_REFUSED', 'YunExpress created the order but returned no waybill number.');

    // From here YunExpress holds a billable order: any failure carries the waybill so the caller cancels it.
    try {
      return { trackingNo: waybill, pdf: await this.labelPdf(waybill), carrierRef: lastMile };
    } catch (e) {
      const ce = e instanceof CarrierError ? e : new CarrierError('CARRIER_UNREACHABLE', 'The YunExpress label could not be fetched.');
      throw new CarrierError(ce.code, ce.message, waybill);
    }
  }

  /** GET /v1/order/label/get → a file URL (or a base64 string); returns the PDF bytes. */
  private async labelPdf(waybill: string): Promise<Uint8Array> {
    const r = await this.call<{ url?: string; label_type?: string; label_string?: string }>('GET', '/v1/order/label/get', { query: { order_number: waybill } });
    if (r?.label_string) return new Uint8Array(Buffer.from(r.label_string, 'base64'));
    if (!r?.url) throw new CarrierError('CARRIER_REFUSED', 'YunExpress returned no label file.');
    const file = await this.fetchImpl(r.url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!file || !file.ok) throw new CarrierError('CARRIER_UNREACHABLE', 'The YunExpress label file could not be downloaded.');
    return new Uint8Array(await file.arrayBuffer());
  }

  /**
   * Idempotent: a waybill YunExpress no longer has counts as cancelled. YunExpress only cancels waybills that are still
   * forecast/draft; once scanned in, the refusal is passed on to staff (use the carrier's intercept instead).
   */
  async cancelLabel(trackingNo: string): Promise<void> {
    try {
      await this.call('POST', '/v1/order/cancel', { body: { waybill_number: trackingNo } });
    } catch (e) {
      const code = e instanceof CarrierError ? /\((\d+)\)/.exec(e.message)?.[1] : undefined;
      if (code && ORDER_GONE.has(code)) return;
      throw e;
    }
  }

  async fetchTracking(trackingNo: string): Promise<CarrierTrackingEvent[]> {
    let data: TrackResult | TrackResult[] | undefined;
    try {
      data = await this.call<TrackResult | TrackResult[]>('GET', '/v1/track-service/info/get', { query: { order_number: trackingNo } });
    } catch (e) {
      const code = e instanceof CarrierError ? /\((\d+)\)/.exec(e.message)?.[1] : undefined;
      if (code && ORDER_GONE.has(code)) return [];
      throw e;
    }
    const one = Array.isArray(data) ? data.find((d) => d.order_number === trackingNo) ?? data[0] : data;
    if (!one || one.package_status === 'N') return [];
    return (one.track_Info?.track_events ?? [])
      .filter((t) => t.process_utc_time || t.process_time)
      .map((t) => {
        const when = t.process_utc_time || t.process_time!;
        const at = new Date(when);
        return {
          providerEventId: `${trackingNo}:${t.track_node_code ?? ''}:${when}`,
          status: yunExpressStatus(t.track_node_code, one.package_status),
          description: (t.process_content || 'Tracking update').slice(0, 300),
          location: t.process_location || [t.process_city, t.process_province, t.process_country].filter(Boolean).join(', ') || null,
          occurredAt: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
        };
      });
  }

  /**
   * Live freight quote: GET /v1/price-trial/get (query: country_code, weight, weight_unit, package_type, postal_code, length,
   * width, height, size_unit — checked against the API dictionary and the live API on 4 Dec 2026). YunExpress answers one row
   * per FEE LINE (E1 freight, E2 registration, …) per product, so a product's price is the sum of its lines. Box sizes are
   * sent as they are: YunExpress applies its own volumetric rule (verified: 40×30×20 cm at 0.64 kg is priced as ~4 kg).
   * package_type: C ordinary goods · E with battery · F special goods (liquids/cosmetics — verified it returns the cosmetics
   * products). "No suitable price" (0206xxxx) means no live option for this lane → [] so the caller can fall back.
   */
  async quote(req: QuoteRequest, opts: { timeoutMs?: number } = {}): Promise<QuoteOption[]> {
    if (!(req.weightG > 0)) throw new CarrierError('CARRIER_REFUSED', 'A weight is needed for a YunExpress quote.');
    const country = (req.country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new CarrierError('CARRIER_REFUSED', 'A two-letter destination country is needed.');
    const query: Record<string, string> = {
      country_code: country,
      weight: (Math.round(req.weightG) / 1000).toFixed(3),
      weight_unit: 'KG',
      // MAGNETS — deliberate, do not "fix": YunExpress' price trial has goods types for batteries (E) and for
      // liquids/cosmetics (F) but NONE for magnets, so a magnet-only parcel is quoted as ordinary goods (C). YunExpress may
      // surcharge or refuse it at booking. Whether magnets need a special declaration is an open question for YunExpress
      // (owner decision, 4 Dec 2026), not a code change; our own limit is wh_carrier_services.accepts_magnet.
      package_type: req.battery ? 'E' : req.liquid ? 'F' : 'C',
    };
    if (req.postcode?.trim()) query.postal_code = req.postcode.trim().slice(0, 20);
    if (req.lengthCm && req.widthCm && req.heightCm && req.lengthCm > 0 && req.widthCm > 0 && req.heightCm > 0) {
      Object.assign(query, { length: String(req.lengthCm), width: String(req.widthCm), height: String(req.heightCm), size_unit: 'CM' });
    }
    type PriceRow = { product_code?: string; product_name?: string; calculate_amount?: number; currency?: string; interval_day?: string };
    const priceable = (r: PriceRow) => Boolean(r.product_code) && typeof r.calculate_amount === 'number';
    let rows: PriceRow[] | undefined;
    try {
      rows = await this.call<PriceRow[] | undefined>('GET', '/v1/price-trial/get', {
        query,
        // The whole quote (token included) fits the caller's budget, so our abort fires before the caller's own guard.
        deadlineAt: opts.timeoutMs ? Date.now() + opts.timeoutMs : undefined,
        describe: (r) => {
          if (!r.ok) return r.code && NO_PRICE.test(r.code) ? `no price for this lane (${r.code}): ${r.message}` : undefined;
          const n = new Set((Array.isArray(r.result) ? r.result : []).filter(priceable).map((x) => x.product_code)).size;
          return n === 0 ? 'no price for this lane' : `priced: ${n} product${n === 1 ? '' : 's'}`;
        },
      });
    } catch (e) {
      const code = e instanceof CarrierError ? e.detail?.carrierCode : undefined;
      if (code && NO_PRICE.test(code)) return [];
      throw e;
    }
    const byProduct = new Map<string, { name: string; amount: number; currency: string; days?: string; mixed: boolean }>();
    for (const r of rows ?? []) {
      if (!r.product_code || typeof r.calculate_amount !== 'number') continue;
      const cur = yunExpressCurrency(r.currency);
      const p = byProduct.get(r.product_code);
      if (!p) byProduct.set(r.product_code, { name: r.product_name || r.product_code, amount: r.calculate_amount, currency: cur, days: r.interval_day, mixed: false });
      else if (p.currency !== cur) p.mixed = true;
      else p.amount += r.calculate_amount;
    }
    const out: QuoteOption[] = [];
    for (const [code, p] of byProduct) {
      if (p.mixed) continue; // never add amounts in two currencies
      const [dMin, dMax] = (p.days ?? '').split('-').map((d) => Number.parseInt(d, 10));
      out.push({
        serviceCode: code,
        serviceName: p.name,
        priceMinor: Math.round(p.amount * 100),
        currency: p.currency,
        source: 'live',
        daysMin: Number.isFinite(dMin) ? dMin : null,
        daysMax: Number.isFinite(dMax) ? dMax : Number.isFinite(dMin) ? dMin : null,
      });
    }
    return out.sort((a, b) => a.priceMinor - b.priceMinor);
  }

  /** "Test connection": get a token and read the product list — harmless, creates nothing. */
  async validateCredentials(): Promise<{ ok: boolean; message: string }> {
    try {
      const products = await this.call<{ product_code: string }[]>('GET', '/v1/basic-data/products/getlist');
      const where = this.testEndpoint ? ' — YunExpress TEST system: labels are free test waybills, nothing is billed' : ' — LIVE YunExpress system: every label is a billable shipment';
      return { ok: true, message: `YunExpress accepted the credentials (${Array.isArray(products) ? products.length : 0} shipping products on the account)${where}.` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message.slice(0, 280) : 'YunExpress could not be checked.' };
    }
  }

  /** CarrierAdapter.listServices: the account's products, for importing services on the carriers screen. */
  async listServices(country?: string): Promise<{ code: string; name: string }[]> {
    return this.listProducts(country);
  }

  /** The YunExpress shipping product codes this account may use (for setting up services). */
  async listProducts(country?: string): Promise<{ code: string; name: string }[]> {
    const rows = await this.call<{ product_code: string; product_name: string }[]>('GET', '/v1/basic-data/products/getlist', country ? { query: { country_code: country } } : {});
    return (rows ?? []).map((r) => ({ code: r.product_code, name: r.product_name }));
  }
}

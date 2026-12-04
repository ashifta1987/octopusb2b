import 'server-only';
import crypto from 'node:crypto';
import { logIntegration } from '@/lib/adapters/traced';
import { CarrierError, type CarrierAdapter, type CarrierTrackingEvent, type LabelRequest, type LabelResult } from './types';

/**
 * Warehouse OS · W4 — 4PX adapter (4PX open platform, "router/api/service"). It calls 4PX ONLY when the account's credentials
 * exist on the server: `${prefix}_APP_KEY` and `${prefix}_APP_SECRET` (prefix = wh_carrier_accounts.credential_env, e.g.
 * FOURPX_FS01), optional `${prefix}_API_BASE` (defaults to the 4PX production router; 4PX's documented test router is
 * https://open-test.4px.com/router/api/service). Without them it refuses with "not connected" — it never invents a label.
 *
 * VERIFIED 4 Dec 2026 against 4PX's own documentation (open.4px.com API dictionary, "全球直发服务") and 4PX's official Java
 * SDK (fpx-api-sdk 1.0.0, SignUtil/MD5Util): the signature formula, the four method names and their versions, the request and
 * response field names (snake_case for ds.xms.*, camelCase for tr.order.tracking.get — both are as documented), the response
 * envelope, the duty/battery/label field values, the tracking-code table, and how the gateway refuses a bad key (HTTP 500,
 * non-envelope body). See the notes on each item below.
 *
 * STILL UNVERIFIED (needs a live call with this account's real credentials — none were on the server on 4 Dec 2026):
 *   - which of the four methods this merchant account is entitled to call (4PX gates them per account);
 *   - the response to good credentials + an unknown tracking number (documented as result "0", error_code "0");
 *   - whether the label URL (an Aliyun OSS link in the documented example) is public, as the example suggests;
 *   - the business choices marked "OWNER/4PX" below (deliver_type, return handling).
 */
const DEFAULT_BASE = 'https://open.4px.com/router/api/service';
export const FOURPX_TEST_BASE = 'https://open-test.4px.com/router/api/service';

/** Documented version per method (the API dictionary lists one current version each; a single default was wrong for label.get). */
export const FOURPX_METHOD_VERSION = {
  'ds.xms.order.create': '1.1.0',
  'ds.xms.label.get': '1.1.0',
  'ds.xms.order.cancel': '1.0.0',
  'tr.order.tracking.get': '1.0.0',
  'ds.xms.logistics_product.getlist': '1.0.0',
} as const;
type FourPxMethod = keyof typeof FOURPX_METHOD_VERSION;

type FourPxCreds = { appKey: string; appSecret: string; base: string };

export function fourPxCredentials(prefix: string | null): FourPxCreds | null {
  if (!prefix) return null;
  const appKey = process.env[`${prefix}_APP_KEY`];
  const appSecret = process.env[`${prefix}_APP_SECRET`];
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret, base: process.env[`${prefix}_API_BASE`] || DEFAULT_BASE };
}

/**
 * 4PX open-platform signature — VERIFIED against 4PX's official SDK (SignUtil.getSign): lowercase hex MD5 of
 * String.format("app_key%sformat%smethod%stimestamp%sv%s%s%s", appKey, format, method, timestamp, v, body, appSecret).
 * Literal parameter names included, secret appended once (not prefixed), body is the exact JSON sent.
 */
export function fourPxSign(p: { appKey: string; format: string; method: string; timestamp: string; v: string; body: string; appSecret: string }): string {
  const base = `app_key${p.appKey}format${p.format}method${p.method}timestamp${p.timestamp}v${p.v}${p.body}${p.appSecret}`;
  return crypto.createHash('md5').update(base, 'utf8').digest('hex').toLowerCase();
}

/**
 * 4PX tracking codes (businessLinkCode) → our statuses. Every code in 4PX's published "轨迹代码" table (429 codes, 4 Dec 2026),
 * written without the "FPX_" prefix. Families: L first-mile pickup, F domestic line, C 4PX warehouse (its many hold reasons are
 * exceptions), Q export customs, M main line / airline, I import customs, D last-mile delivery, S signed, R returns, O service
 * provider, Y manual close. Delays stay in_transit; failures, holds, refusals, losses and damage are exceptions.
 * Unknown codes → 'info' (never a raw 4PX code in the status column).
 */
const FOURPX_TRACK_CODES: Record<CarrierTrackingEvent['status'], string[]> = {
  delivered: [
    'S_OK S_OKCC',
  ],
  out_for_delivery: [
    'D_ACC D_ADWP D_AP D_ATDE D_ATFA D_CZCP D_DSRT D_FAD D_FDWP D_HQ D_ODBP D_OFD D_POD D_PR D_SASPS D_SD',
  ],
  returned: [
    'C_AOW C_BTC C_FI C_HF C_RMRD C_RT C_SPCR D_ATLNP D_ATLUS D_FDR D_LNP D_SR I_CFRT I_CR M_ATR M_PRTS Q_ECR',
    'R_RDOW R_RPDF',
  ],
  exception: [
    'C_AII C_BGUP C_BTIS C_CB C_CBRTL C_CIM C_CKGZ C_CPBZX C_CRC C_CRCM C_CRCP C_CRFT C_CRLD C_CRM C_CRPS C_CRPW',
    'C_CRS C_CRT C_CRYPN C_CX C_DCNM C_DCT C_DDC C_DECLV C_DJJ C_DJL C_DKB C_DS C_DSL C_DT C_DTCQ C_DTTM C_EA',
    'C_FFZ C_FL C_HDI C_HGXZ C_HGZC C_INVC C_IPI C_JYQ C_JZ C_LDI C_LZ C_MSDS C_NC C_NZDC C_OP C_OTHE C_OVER',
    'C_PCCM C_PD C_PGF C_PIC C_PKDM C_PKLS C_PO C_PRHB C_PT C_PTB C_PTC C_PTF C_PTS C_QFCS C_SCE C_SRTD C_SSB',
    'C_SSP C_ULP C_UP C_WD C_WO C_WRJ C_WRPH C_WSE C_WZDC C_XS C_ZQD C_ZYJ D_BH D_BI D_CARR D_CBD D_CNFR D_CZPS',
    'D_DAE D_DC D_DCC D_DDA D_DDCN D_DDF D_DDIA D_DDRC D_DDRH D_DDRR D_DDRS D_DECE D_DEFA D_DEFB D_DEFC D_DEFD',
    'D_DEFH D_DEFJ D_DEFK D_DFCR D_DFRA D_DFSR D_DFTP D_DIFL D_DP D_DPM D_DRD D_DWMP D_ENVI D_FCCA D_FCCD D_FCCL',
    'D_FCCO D_FCCR D_FD D_FDF D_FDIA D_FDLO D_FDNC D_FDNR D_FDO D_FDPL D_FDSD D_FDVO D_FDWR D_FID D_FIPA D_FIPD',
    'D_FIPO D_FIPW D_FPD D_FPS D_FROD D_HG D_ICPD D_LC D_LMD D_ND D_PC D_PDF D_PFPE D_PHLN D_PIN D_PINN D_PO',
    'D_PRI D_PS D_RA D_RCA D_RDWP D_RR D_SA D_SCDF D_SF D_SFI D_SH D_SHAP D_SHND D_SHOA D_UNSF D_VN I_AC I_CE',
    'I_CIC I_CSF I_DE I_DG I_ER I_HC I_HCAD I_HCAI I_HCAP I_HCCB I_HCCC I_HCCD I_HCCF I_HCCI I_HCCR I_HCDN I_HCFE',
    'I_HCIT I_HCLE I_HCNR I_HCPA I_HCPC I_HCPI I_HCPR I_HCPW I_HCRC I_HCRR I_HCTI I_HCUG I_HCVC I_HCVV I_HCWC',
    'I_HCWI I_HGXH I_HGZK I_HL I_ICCI I_ICFO I_ICRF I_ICRI I_IES I_IH I_IP I_IRNP I_MN I_MOR I_NR I_NW I_PD',
    'I_PDCC I_PINC I_QGYC I_RRP I_UEQU I_VE I_YSWTG L_AD L_CC L_CH L_FI L_NC L_TA M_AE M_AOB M_CIM M_CR M_CRA',
    'M_CRC M_CRCM M_CRCP M_CRFT M_CRL M_CRLD M_CRM M_CRP M_CRPS M_CRPW M_CRS M_HAF M_HCSC M_IP M_IPI M_IPR M_LDI',
    'M_NC M_NPI M_OP M_PD M_PDM M_PGF M_PIC M_PL M_PO M_PRT M_PTB M_PTC M_PTF M_PTS M_RAI M_RT M_RZM M_SE M_SEP',
    'M_SP M_SPE M_SR M_SRE M_SSP M_ULP M_UP M_UPN M_WD M_WVD Q_AC Q_DE Q_ER Q_HEC Q_HL Q_IH Q_IP Q_MN Q_NW Q_PD',
    'Q_VE Y_DS Y_OVER',
  ],
  info: [
    'I_NI L_CA L_CR L_RPIF L_SD O_NM',
  ],
  in_transit: [
    'C_AAF C_ADFF C_SPLS D_AAD D_AOV D_CZKC D_DD D_DDAR D_DDBW D_DDCA D_DDCC D_DDCM D_DDDC D_DDES D_DDMD D_DDMS',
    'D_DDNI D_DDOH D_DDPH D_DDSR D_DDTP D_DFD D_DOV D_OCPT D_PI D_SP D_STPP D_TDS D_TRAA F_VA F_VD I_CC I_CDSH',
    'I_CP I_CPC I_CPCM I_DDAP I_DELAY I_HGZS I_ICI I_II I_MIL I_PEN I_PTCO I_PTCW I_RCUK I_RDBV I_UCC L_DL L_NR',
    'L_SC M_ATA M_ATP M_AWP M_CRSD M_DFOA M_FDD M_GXLS M_HA M_IT M_LDTP M_PPRL M_PT M_SCTC M_TD M_TDAC M_TDBW',
    'M_TDDB M_TDFC M_TDFD M_TDFM M_TDHM M_TDMF M_TDNF M_TDOL M_TDOP M_TDPH M_TDSA M_TDSC M_TDWF O_DW O_IR O_IRD',
    'O_IRO O_RC O_RR Q_AAEC Q_DFEC Q_ECC Q_ECCD Q_ECI Q_UEPC',
  ],
};
const FOURPX_STATUS_BY_CODE = new Map<string, CarrierTrackingEvent['status']>(
  (Object.entries(FOURPX_TRACK_CODES) as [CarrierTrackingEvent['status'], string[]][])
    .flatMap(([status, lines]) => lines.join(' ').split(/\s+/).filter(Boolean).map((c) => [`FPX_${c}`, status] as const)),
);

export function fourPxStatus(code: string): CarrierTrackingEvent['status'] {
  return FOURPX_STATUS_BY_CODE.get((code ?? '').trim().toUpperCase()) ?? 'info';
}

/** All documented codes (for tests). */
export function fourPxDocumentedCodes(): string[] {
  return [...FOURPX_STATUS_BY_CODE.keys()];
}

/**
 * C0 · duty_type — VERIFIED: "U：DDU 由收件人支付关税; P：DDP 由寄件方支付关税; F：DDP_Platform" (4PX order.create doc).
 * DDP → 'P' (sender pays), DAP → 'U' (receiver pays). Domestic / unknown → 'U'.
 */
export function fourPxDutyType(d: 'DDP' | 'DAP' | null | undefined): 'P' | 'U' {
  return d === 'DDP' ? 'P' : 'U';
}

/** Carrier customs fields take plain ASCII: "TEST – Lamp ×2" → "TEST - Lamp x2" (the database already refused non-Latin text). */
export function asciiText(s: string): string {
  return s.replace(/[\u2010-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u00d7/g, 'x')
    .normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * tr.order.tracking.get returns occurDatetime as "2015-06-30 11:25:52" with a separate timeZone "UTC-05:00" (documented
 * example). Parsing the bare string would use the server's own zone, so build an explicit offset. No zone → treat as UTC.
 */
export function fourPxTime(occurDatetime: string, timeZone?: string | null): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(occurDatetime.trim());
  if (!m) {
    const d = new Date(occurDatetime);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  const time = m[2].length === 5 ? `${m[2]}:00` : m[2];
  const z = /UTC\s*([+-])(\d{1,2})(?::?(\d{2}))?/i.exec(timeZone ?? '');
  const offset = z ? `${z[1]}${z[2].padStart(2, '0')}:${z[3] ?? '00'}` : 'Z';
  const d = new Date(`${m[1]}T${time}${offset}`);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/**
 * Response shapes, VERIFIED:
 *  - business envelope: { result: "1" | "0" (string), msg, errors: [{ error_code, error_msg, reference_code }] | null, data };
 *    success is result "1"; there is no partial-success value (each call is one order).
 *  - gateway refusals (unknown app key, bad signature, missing parameters) are NOT an envelope: HTTP 500 with a Spring error
 *    body { status: 500, error, message: "com.fpx.openapi.oauth2.exception.ApiException: APP不存在" } (observed live, 4 Dec 2026).
 */
type Envelope<T> = { result?: string | number; msg?: string; errors?: { error_code?: string | number; error_msg?: string }[] | null; data?: T };
/**
 * How 4PX answered: `envelope` = its business answer (result 1/0); `gateway` = its API gateway refused the call with a JSON
 * error (unknown app key, bad signature …); `down` = no usable answer at all (e.g. the test router's nginx "503 Service
 * Temporarily Unavailable" HTML, observed 4 Dec 2026) — a server problem, NOT a credentials problem.
 */
type Answer<T> = { status: number; kind: 'envelope' | 'gateway' | 'down'; envelope: Envelope<T> | null; gatewayMessage: string | null };

export class FourPxAdapter implements CarrierAdapter {
  readonly carrier = '4px' as const;
  readonly mode = 'live' as const;
  private readonly creds: FourPxCreds;
  constructor(prefix: string | null, private readonly fetchImpl: typeof fetch = fetch) {
    const c = fourPxCredentials(prefix);
    if (!c) throw new CarrierError('NOT_CONNECTED', `4PX is not connected: the server settings ${prefix ?? '(none named)'}_APP_KEY / _APP_SECRET are missing.`);
    this.creds = c;
  }

  /**
   * One signed call; returns what 4PX answered without judging it. Every call writes one integration_logs row (rule 4):
   * endpoint = the 4PX method name only (the query string carries app_key and sign, so it is never logged), request/response
   * as SHA-256 only, trace_id from the current request. A failed log never breaks the call.
   */
  private async request<T>(method: FourPxMethod, payload: unknown): Promise<Answer<T>> {
    const v = FOURPX_METHOD_VERSION[method];
    const body = JSON.stringify(payload);
    const timestamp = String(Date.now());
    const sign = fourPxSign({ appKey: this.creds.appKey, format: 'json', method, timestamp, v, body, appSecret: this.creds.appSecret });
    const qs = new URLSearchParams({ method, app_key: this.creds.appKey, v, timestamp, format: 'json', sign, language: 'en' });
    const t0 = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.creds.base}?${qs.toString()}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(20_000),
      });
    } catch {
      await logIntegration({ code: '4px', direction: 'out', endpoint: method, status: 0, durationMs: Date.now() - t0, request: body, summary: `4PX ${method}: no answer` });
      throw new CarrierError('CARRIER_UNREACHABLE', '4PX did not answer. Try again in a minute.');
    }
    const text = await res.text().catch(() => '');
    let json: (Envelope<T> & { message?: string }) | null = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    const envelope = json && 'result' in json ? json : null;
    const gatewayMessage = envelope ? null : (json?.message ?? null);
    const kind: Answer<T>['kind'] = envelope ? 'envelope' : gatewayMessage ? 'gateway' : 'down';
    const err = envelope?.errors?.[0];
    await logIntegration({
      code: '4px', direction: 'out', endpoint: method, status: res.status, durationMs: Date.now() - t0, request: body, response: text,
      summary: `4PX ${method}: ${envelope ? (String(envelope.result) === '1' ? 'ok' : `refused${err?.error_code != null ? ` (${err.error_code})` : ''}`) : kind === 'gateway' ? `gateway refused (HTTP ${res.status})` : `server not answering properly (HTTP ${res.status})`}`,
    });
    return { status: res.status, kind, envelope, gatewayMessage };
  }

  /** Pointed at 4PX's test router? Tracking (tr.order.tracking.get) is production-only per 4PX's integration guide. */
  private onTestRouter(): boolean {
    try {
      return new URL(this.creds.base).host === new URL(FOURPX_TEST_BASE).host;
    } catch {
      return false;
    }
  }

  /** request() + judgement: result "1" → data; anything else → CarrierError carrying 4PX's error code. */
  private async call<T>(method: FourPxMethod, payload: unknown): Promise<T> {
    const a = await this.request<T>(method, payload);
    if (a.kind === 'down') {
      throw new CarrierError('CARRIER_UNREACHABLE', `4PX's server is not answering properly (HTTP ${a.status}). Try again later.`);
    }
    if (!a.envelope) {
      throw new CarrierError('CARRIER_REFUSED',
        `4PX refused the request at its gateway (HTTP ${a.status})${a.gatewayMessage ? `: ${a.gatewayMessage.replace(/^.*ApiException:\s*/, '').slice(0, 120)}` : ''}. Check the app key, app secret and API address.`);
    }
    if (String(a.envelope.result) !== '1') {
      const e = a.envelope.errors?.[0];
      const code = e?.error_code != null ? ` (${e.error_code})` : '';
      throw new CarrierError('CARRIER_REFUSED', `4PX refused${code}: ${String(e?.error_msg || a.envelope.msg || 'no reason given').slice(0, 200)}`);
    }
    return a.envelope.data as T;
  }

  async createLabel(req: LabelRequest): Promise<LabelResult> {
    const to = req.shipTo;
    const c = req.customs;
    // C0: a Dropship label always carries the customs declaration (declared value = what the buyer paid, HS code, duty type).
    // Client (3PL) orders: Warehouse OS has no customer price yet (open question) → items without a value, as before.
    if (!c || (c.scope === 'dropship' && (c.declaredValueCents == null || !c.dutyType || c.items.length === 0))) {
      throw new CarrierError('CARRIER_REFUSED', 'The customs declaration is missing for this parcel. Run the customs check again.');
    }
    const usd = (cents: number | null) => (cents == null ? undefined : (cents / 100).toFixed(2));
    const digits = (s: string | null) => (s ? s.replace(/\D/g, '') || undefined : undefined); // 4PX HS codes: digits only
    const created = await this.call<{ '4px_tracking_no'?: string; logistics_channel_no?: string; ds_consignment_no?: string }>('ds.xms.order.create', {
      ref_no: `${req.orderCode}-P${req.parcelSeq}`,
      business_type: 'BDS', // VERIFIED: documented default "BDS"
      duty_type: fourPxDutyType(c.dutyType), // VERIFIED: U / P (see fourPxDutyType)
      logistics_service_info: { logistics_product_code: req.serviceCode },
      // OWNER/4PX: required by 4PX. U = hold the parcel and wait for our instruction (4PX's default N would DESTROY it).
      return_info: { is_return_on_domestic: 'U', is_return_on_oversea: 'U' },
      is_insure: 'N', // VERIFIED: Y / N
      parcel_list: [{
        weight: req.weightG ?? undefined, // grams (VERIFIED)
        parcel_value: usd(c.declaredValueCents),
        currency: c.currency,
        include_battery: req.dangerousGoods.includes('battery') ? 'Y' : 'N', // VERIFIED: Y / N
        declare_product_info: c.items.map((i) => ({
          declare_product_name_en: asciiText(i.descriptionEn).slice(0, 100),
          declare_product_code_qty: i.qty,
          // VERIFIED: export AND import unit price + currency + brand are all required ("brand: none" when there is none)
          declare_unit_price_export: usd(i.unitValueCents),
          currency_export: c.currency,
          declare_unit_price_import: usd(i.unitValueCents),
          currency_import: c.currency,
          brand_export: 'none',
          brand_import: 'none',
          hscode_export: digits(i.hsCode),
          origin_country: i.originCountry ?? undefined,
          unit_net_weight: i.unitWeightG ?? undefined,
        })),
      }],
      recipient_info: {
        first_name: to.name, phone: to.phone ?? '', country: to.country, state: to.region ?? '', city: to.city ?? '',
        street: [to.line1, to.line2].filter(Boolean).join(' '), post_code: to.postcode ?? '',
      },
      sender: { first_name: `${req.shipFrom.name} warehouse`, country: req.shipFrom.country, city: req.shipFrom.city, street: req.shipFrom.address ?? '', phone: req.shipFrom.phone ?? '' },
      // OWNER/4PX: 1 = 4PX collects from us (others: 2 courier to 4PX, 3 we deliver to 4PX, 5 drop at a 4PX store).
      deliver_type_info: { deliver_type: '1' },
      deliver_to_recipient_info: { deliver_type: 'HOME_DELIVERY' }, // VERIFIED: required object; home delivery is the default
    });
    // VERIFIED: 4px_tracking_no is 4PX's own number, always returned and trackable with tr.order.tracking.get; the last-mile
    // number (logistics_channel_no) is often empty at create time (filled later, see ds.xms.order.get), so it is the fallback.
    const trackingNo = (created['4px_tracking_no'] || created.logistics_channel_no || '').toUpperCase();
    if (!trackingNo) throw new CarrierError('CARRIER_REFUSED', '4PX created the order but returned no tracking number.');
    // VERIFIED (re-checked 4 Dec, 23:33 IST): label.get takes request_no + response_label_format (PDF | IMG) and has no size field.
    // label_size exists only inside order.create's label_config_info (1.1.0 pre-generated labels, "open to some customers").
    const label = await this.call<{ label_url_info?: { logistics_label?: string } }>('ds.xms.label.get', { request_no: trackingNo, response_label_format: 'PDF' });
    const url = label.label_url_info?.logistics_label;
    if (!url) throw new CarrierError('CARRIER_REFUSED', '4PX returned no label file.');
    // Documented example: a plain Aliyun OSS link (no signature) — fetched without headers. Confirm with the first live label.
    const pdfRes = await this.fetchImpl(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!pdfRes || !pdfRes.ok) throw new CarrierError('CARRIER_UNREACHABLE', 'The 4PX label file could not be downloaded.');
    return { trackingNo, pdf: new Uint8Array(await pdfRes.arrayBuffer()), carrierRef: created.ds_consignment_no };
  }

  async cancelLabel(trackingNo: string): Promise<void> {
    await this.call('ds.xms.order.cancel', { request_no: trackingNo, cancel_reason: 'Label voided at the warehouse' });
  }

  /**
   * CONN S4 · "Test connection" — fails CLOSED, never on English wording:
   *  1. ds.xms.logistics_product.getlist (harmless read): result "1" → the credentials work.
   *  2. Otherwise, if 4PX answered with a business envelope (so its gateway accepted the key and signature), ask the tracking of
   *     a number that cannot exist: result "0" with 4PX's documented not-found code "0" also proves the credentials work.
   *     Skipped on 4PX's TEST router: tracking is production-only there (4PX integration guide), so it could never confirm.
   *  3. Anything else — a gateway refusal (non-envelope HTTP 500), an unknown error code, no answer — is reported as failed.
   *     A server that is down (non-JSON answer) is reported as "not answering", not as bad credentials.
   */
  async validateCredentials(): Promise<{ ok: boolean; message: string }> {
    try {
      const p = await this.request<unknown[]>('ds.xms.logistics_product.getlist', { transport_mode: '1' });
      if (p.envelope && String(p.envelope.result) === '1') {
        return { ok: true, message: `4PX accepted the credentials (${Array.isArray(p.envelope.data) ? p.envelope.data.length : 0} logistics products on the account).` };
      }
      if (p.kind === 'down') {
        return { ok: false, message: `4PX's server is not answering properly (HTTP ${p.status}) — this says nothing about the credentials. Try again later.` };
      }
      if (!p.envelope) {
        return { ok: false, message: `4PX refused the credentials at its gateway (HTTP ${p.status}${p.gatewayMessage ? `: ${p.gatewayMessage.replace(/^.*ApiException:\s*/, '').slice(0, 80)}` : ''}). Check the app key, app secret and API address.` };
      }
      if (this.onTestRouter()) {
        const e0 = p.envelope.errors?.[0];
        return { ok: false, message: `4PX's test router answered but refused the product list${e0?.error_code != null ? ` (code ${e0.error_code})` : ''}; tracking cannot confirm on the test router (production-only).` };
      }
      const t = await this.request<unknown>('tr.order.tracking.get', { deliveryOrderNo: 'OCTOPUSTEST000000' });
      if (t.envelope && (String(t.envelope.result) === '1' || String(t.envelope.errors?.[0]?.error_code) === '0')) {
        return { ok: true, message: '4PX accepted the credentials (product list not available to this account; tracking works).' };
      }
      const e = (t.envelope ?? p.envelope)?.errors?.[0];
      return { ok: false, message: `4PX did not confirm the credentials${e?.error_code != null ? ` (code ${e.error_code})` : ''}. Ask 4PX which API methods this account may call.` };
    } catch (e) {
      return { ok: false, message: e instanceof CarrierError ? e.message : '4PX could not be checked.' };
    }
  }

  async fetchTracking(trackingNo: string): Promise<CarrierTrackingEvent[]> {
    const data = await this.call<{ trackingList?: { businessLinkCode?: string; trackingContent?: string; occurDatetime?: string; occurLocation?: string; timeZone?: string }[] }>(
      'tr.order.tracking.get', { deliveryOrderNo: trackingNo });
    return (data?.trackingList ?? []).filter((t) => t.occurDatetime).map((t) => ({
      providerEventId: `${trackingNo}:${t.businessLinkCode ?? ''}:${t.occurDatetime}`,
      status: fourPxStatus(t.businessLinkCode ?? ''),
      description: (t.trackingContent || 'Tracking update').slice(0, 300),
      location: t.occurLocation ?? null,
      occurredAt: fourPxTime(t.occurDatetime!, t.timeZone),
    }));
  }
}

/** Supported platform currencies (SPEC §15.1). Amounts are integer minor units (cents / fen) + a currency code. */
export type Currency = 'USD' | 'CNY';
export const CURRENCIES: Currency[] = ['USD', 'CNY'];
/** Code-style symbols avoid confusing CNY with JPY: "US$ 190.00", "CN¥ 1,368.00". */
export const CURRENCY_PREFIX: Record<Currency, string> = { USD: 'US$', CNY: 'CN¥' };

export function asCurrency(c: string | null | undefined): Currency {
  return c === 'CNY' ? 'CNY' : 'USD';
}

/** Format minor units in the record's currency, e.g. money(19000, 'USD') → "US$ 190.00". */
export function money(minor: number | null | undefined, currency: string | null | undefined = 'USD', opts: { compact?: boolean } = {}) {
  if (minor == null) return '—';
  const cur = asCurrency(currency);
  const v = Number(minor) / 100;
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  const num = opts.compact && abs >= 10000
    ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(abs)
    : new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: abs < 1 && abs !== 0 ? 3 : 2 }).format(abs);
  return `${sign}${CURRENCY_PREFIX[cur]} ${num}`;
}

/** @deprecated use money(minor, currency). Kept for USD-only call sites. */
export function usd(cents: number | null | undefined, opts: { compact?: boolean } = {}) {
  return money(cents, 'USD', opts);
}

/** Mirror of SQL convert_amount(): rate = CNY per 1 USD; rounds to the target currency step (minor units). */
export function convertMinor(minor: number, from: string, to: string, rate: number, stepMinor = 1) {
  const f = asCurrency(from), t = asCurrency(to);
  if (f === t) return minor;
  const raw = f === 'USD' ? minor * rate : minor / rate;
  const step = Math.max(1, stepMinor);
  return Math.round(raw / step) * step;
}

/** Replace "{currency}" in CMS text with the active currency code. */
export function withCurrency(text: string, currency: string) {
  return text.replaceAll('{currency}', asCurrency(currency));
}

export function toCents(input: string | number) {
  const n = typeof input === 'number' ? input : parseFloat(String(input).replace(/[^0-9.\-]/g, ''));
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

export function fmtDate(d: string | Date | null | undefined, withTime = false) {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: withTime ? undefined : 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

export function humanize(s: string | null | undefined) {
  if (!s) return '';
  return s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/** Price tier selection: the highest min_qty tier that the quantity reaches. */
export function tierFor<T extends { min_qty: number; unit_price_cents: number }>(tiers: T[], qty: number): T | undefined {
  const sorted = [...tiers].sort((a, b) => a.min_qty - b.min_qty);
  let pick: T | undefined;
  for (const t of sorted) if (qty >= t.min_qty) pick = t;
  return pick;
}

/** Maps DB error codes raised by RPCs to user-facing messages (CMS-overridable later). */
export function mapDbError(e: { message?: string } | null | undefined): string {
  const m = e?.message ?? 'Something went wrong';
  const code = m.split(':')[0].trim();
  const map: Record<string, string> = {
    WALLET_INSUFFICIENT: 'Not enough available in your wallet (balance plus any credit limit). Top up your wallet and try again.',
    WALLET_DISABLED: 'The wallet is switched off. This will be invoiced instead.',
    FORBIDDEN: 'You do not have permission to do this.',
    NO_ORG: 'Please complete your company profile first.',
    QUOTE_EXPIRED: 'This quote has expired.',
    MAKER_CANNOT_APPROVE: 'You cannot approve a request you created (maker–checker).',
    OVER_LIMIT_NEEDS_ADMIN: 'This amount is over your approval limit and needs an Admin.',
    SUPPLIER_LISTINGS_OFF: 'This supplier’s “listings live” switch is off.',
    SUPPLIER_RFQ_REPLIES_OFF: 'This supplier’s “RFQ replies” switch is off.',
    INVALID_TRANSITION: 'That status change is not allowed from the current status.',
    DEPOSIT_NOT_PAID: 'The deposit has not been paid yet.',
    BALANCE_NOT_PAID: 'The balance has not cleared yet.',
    INVALID_AMOUNT: 'Invalid amount.',
    KYC_NOT_VERIFIED: 'Complete company verification (KYC) first to top up for Dropshipping, order samples or place real orders.',
    DROPSHIP_NOT_ENABLED: 'Open Dropshipping from your account first.',
    KYC_INVALID_TRANSITION: 'KYC cannot be changed from its current status.',
    USE_TRANSITION_PRODUCT: 'Publishing must go through moderation.',
    // Inspection, payment & document gates (migration 271)
    DEFECT_UNRESOLVED: 'An inspection defect is still open. Resolve it before moving forward.',
    DEFECT_ALREADY_OPEN: 'An inspection defect has already been raised and is waiting for staff review.',
    INSPECTION_WINDOW_NOT_OPEN: 'Defects can only be raised while the inspection window is open.',
    INSPECTION_WINDOW_CLOSED: 'The inspection window has already ended.',
    ORDER_BL_REQUIRED: 'FOB and CIF orders require an ORDER Bill of Lading (consignee "To order"), not consigned to the buyer.',
    BL_RELEASE_BLOCKED: 'Bill of Lading release, telex release, and surrender are blocked until the balance has cleared.',
    BL_NUMBER_REQUIRED: 'Enter the Bill of Lading number before releasing or surrendering it.',
    BL_ALREADY_RELEASED: 'The Bill of Lading has already been released.',
    QC_REPORT_NOT_FOUND: 'Upload a QC report first before issuing it to the buyer.',
    RESOLUTION_REQUIRED: 'Explain how the defect was resolved.',
    NOT_DELIVERED_YET: 'Goods conformity confirmation is available only after delivery.',
    // ADDON-41 shared parts
    INSUFFICIENT_FUNDS: 'Not enough in the wallet. Add funds by bank transfer and try again.',
    SLIP_REQUIRED: 'Attach the transfer slip (PDF, JPG or PNG) before sending.',
    BANK_REF_REQUIRED: 'Enter the bank reference from the statement.',
    DIFFERENCE_REASON_REQUIRED: 'The amount received differs from the claim: add the reason (e.g. bank charges).',
    REASON_REQUIRED: 'Add a reason.',
    NOTE_REQUIRED: 'Add a note explaining the decision.',
    ALREADY_DECIDED: 'This approval was already decided.',
    STEP_UP_REQUIRED: 'Enter your 2FA code again to do this.',
    SECOND_APPROVER_REQUIRED: 'Payments above the approval limit require a second Finance approver.',
    APPROVAL_REQUIRED: 'A second Finance approver must approve this before it can be recorded.',
    SECOND_PERSON_REQUIRED: 'A different colleague must approve this (two-person rule).',
    MANAGER_LIMITS_NOT_SET: 'Ask the owner to set your own approval limit first.',
    ABOVE_MANAGER_LIMIT: 'The order limit is above your own amount limit. The owner has to set it.',
    BELOW_MANAGER_MARGIN: 'The minimum margin is below your own minimum. The owner has to set it.',
    NOT_A_MANAGER: 'Limits can only be set for account managers.',
    STAFF_CANNOT_BE_CUSTOMER: 'A staff account cannot belong to a customer company. Use a separate account.',
    CUSTOMER_CANNOT_BE_STAFF: 'This account belongs to a customer company. Create a separate staff account.',
    AUDIT_APPEND_ONLY: 'The activity log cannot be changed.',
    // Make My Brand fields (migration 273)
    BRAND_NAME_REQUIRED: 'Enter your brand or label name.',
    ARTWORK_ROUTE_REQUIRED: 'Choose how you want to send artwork.',
    NEEDED_BY_INVALID: 'Enter a valid needed-by date.',
    NEEDED_BY_PAST: 'You cannot submit a request for a date in the past.',
    INVALID_DATE: 'Enter a valid date.',
    // Pricing v2 Wallet Gateway & Management (migrations 322/323)
    DEBITS_PAUSED: 'New wallet debits and holds are temporarily paused.',
    RATE_UNSET: 'This service rate is not set yet. Please request a quote.',
    AUTOPAY_MANDATE_REQUIRED: 'An active auto-debit mandate within your configured limits is required.',
    TERMS_ACCEPTANCE_REQUIRED: 'Please accept the wallet auto-debit terms to continue.',
    TERMS_VERSION_MISMATCH: 'The terms version changed. Please review and accept the current terms.',
    PRICE_VERSION_CONSENT_REQUIRED: 'Pricing terms changed. Renew your auto-debit consent to continue.',
    HOLD_EXPIRED: 'This wallet hold has expired.',
    HOLD_ALREADY_CAPTURED: 'This wallet hold was already captured.',
    HOLD_NOT_OPEN: 'This wallet hold is no longer open.',
    DUPLICATE_BUSINESS_EVENT: 'This charge was already recorded for this item.',
    EVENT_KEY_CONFLICT: 'This payment reference conflicts with an existing charge.',
    INVALID_LIMIT: 'Limits must be zero or positive amounts.',
    INVALID_PERIOD: 'Period must be daily, weekly, or monthly.',
    PERIOD_REQUIRED: 'Choose a period (daily, weekly, or monthly) when setting a period limit.',
    INVALID_EXPIRY: 'Expiry date must be in the future.',
    STORE_CONNECTION_NOT_FOUND: 'Selected store connection was not found for your company.',
    TERMS_NOT_PUBLISHED: 'That terms version is no longer published.',
    TERMS_VERSION_REQUIRED: 'A published terms version is required.',
    POOL_ALREADY_FILLED: 'This pool has already filled and can no longer be withdrawn.',
  };
  // ADDON-27 publish gate: the reason after the code is already plain language
  if (code === 'IMPORT_PUBLISH_BLOCKED') return m.slice(m.indexOf(':') + 1).trim().replace(/^./, (c) => c.toUpperCase()) + '.';
  return map[code] ?? m;
}

export const COUNTRY_NAMES: Record<string, string> = {
  CN: 'China', DE: 'Germany', VN: 'Vietnam', LK: 'Sri Lanka', MY: 'Malaysia', TR: 'Türkiye', NL: 'Netherlands', AE: 'United Arab Emirates',
  US: 'United States', GB: 'United Kingdom', IN: 'India', SA: 'Saudi Arabia', FR: 'France', ES: 'Spain', IT: 'Italy', BR: 'Brazil',
  AU: 'Australia', CA: 'Canada', JP: 'Japan', KR: 'South Korea', SG: 'Singapore', ZA: 'South Africa', NG: 'Nigeria', EG: 'Egypt',
  QA: 'Qatar', KW: 'Kuwait', OM: 'Oman', BH: 'Bahrain', PK: 'Pakistan', BD: 'Bangladesh', ID: 'Indonesia', TH: 'Thailand', PH: 'Philippines', MX: 'Mexico', PL: 'Poland',
  // ADDON-31: Turnkey buyer markets (Gulf, Africa, South Asia)
  KE: 'Kenya', GH: 'Ghana', TZ: 'Tanzania', UG: 'Uganda', ET: 'Ethiopia', RW: 'Rwanda', CI: "Côte d'Ivoire", SN: 'Senegal', CM: 'Cameroon', ZM: 'Zambia',
  AO: 'Angola', MA: 'Morocco', DZ: 'Algeria', TN: 'Tunisia', LY: 'Libya', JO: 'Jordan', LB: 'Lebanon', IQ: 'Iraq', YE: 'Yemen', NP: 'Nepal',
  AF: 'Afghanistan', MV: 'Maldives', KH: 'Cambodia', MM: 'Myanmar', SD: 'Sudan', DJ: 'Djibouti', SO: 'Somalia', MZ: 'Mozambique', ZW: 'Zimbabwe',
};


/** Product status as shown to staff: a draft that is waiting for a supplier quote / still in development says so (6 Nov 2026). */
export function productStatusView(status: string | null | undefined, listingStatus?: string | null): { status: string; label?: string; tone?: 'amber' | 'gray' } {
  const s = status ?? 'draft';
  if (s === 'draft' && listingStatus === 'needs_quote') return { status: 'needs_quote', label: 'Needs quote', tone: 'amber' };
  if (s === 'draft' && listingStatus === 'in_development') return { status: 'in_development', label: 'In development', tone: 'gray' };
  return { status: s };
}

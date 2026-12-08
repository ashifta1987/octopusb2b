import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shapeCard, usdMinor, usdTiers, type RawCard } from '@/components/store/card-shape';
import { toSourcingCard } from '@/app/ods/shop/_lib/cards';
import { money } from '@/lib/format';
import { mcpPriceBreak, mcpProduct, TABLES } from '@/lib/mcp/config';
import { PRODUCT_COLS } from '@/app/ods/shop/products/_lib/columns';
import { PRODUCT_COLUMNS, publicProduct } from '@/lib/api/data';

/**
 * Owner rule (8 Dec 2026): customers ALWAYS see USD. China staff may store a listing in CNY, but no "¥" / "CN¥" / CNY
 * amount may appear on a customer-facing surface. Prices come from the database's derived USD columns
 * (products.min_price_usd_cents, price_tiers.unit_price_usd_cents — migration 347); TypeScript neither converts nor rounds.
 */

// A listing stored in CNY: ¥13.00 minimum, tiers ¥13.00 / ¥11.00; the database derived US$1.83 / US$1.55.
const CNY_ROW = {
  id: 'p1', slug: 'hex-bolt', title: 'Hex bolt', unit: 'pcs', moq: 1000, image_url: null, category_id: null,
  octopus_dropship: false, ready_to_ship: true, lead_time_days: 20, created_at: '2026-12-01T00:00:00Z',
  // stored values a careless select could pull in — the mapper must drop / ignore them
  currency: 'CNY', min_price_cents: 1300,
  min_price_usd_cents: 155,
  price_tiers: [
    { min_qty: 5000, unit_price_usd_cents: 155, unit_price_cents: 1100, currency: 'CNY' },
    { min_qty: 1000, unit_price_usd_cents: 183, unit_price_cents: 1300, currency: 'CNY' },
  ],
  product_tags: [],
} as unknown as RawCard;

const CNY_TEXT = /¥|CNY|RMB/;

describe('storefront + ODS shop card mappers are USD only', () => {
  const card = shapeCard(CNY_ROW, { verified: true, country: 'CN', province: 'Guangdong' });

  it('shapeCard reads the derived USD columns and labels the card USD', () => {
    expect(card.currency).toBe('USD');
    expect(card.min_price_cents).toBe(155);
    expect(card.tiers).toEqual([{ min_qty: 1000, unit_price_cents: 183 }, { min_qty: 5000, unit_price_cents: 155 }]);
    // nothing of the stored CNY listing reaches the (RSC-serialised) card
    expect(JSON.stringify(card)).not.toMatch(CNY_TEXT);
    expect(JSON.stringify(card)).not.toMatch(/1300|1100/);
  });

  it('what the store components render from the card is US$', () => {
    for (const minor of [card.min_price_cents!, ...card.tiers.map((t) => t.unit_price_cents)]) {
      const text = money(minor, card.currency);
      expect(text.startsWith('US$ ')).toBe(true);
      expect(text).not.toMatch(CNY_TEXT);
    }
  });

  it('ODS toSourcingCard on the same row gives a USD from-price (major units) and no CNY', () => {
    const model = toSourcingCard(card, { now: Date.parse('2026-12-08T00:00:00Z') });
    expect(model.fromPrice).toBe(1.55);
    expect(JSON.stringify(model)).not.toMatch(CNY_TEXT);
  });

  it('usdTiers / usdMinor (ODS product page, start-a-pool) take the USD value verbatim — no conversion, no rounding', () => {
    expect(usdTiers([{ min_qty: 10, unit_price_usd_cents: '183' }, { min_qty: 1, unit_price_usd_cents: 200 }, { min_qty: 50, unit_price_usd_cents: null }]))
      .toEqual([{ min_qty: 1, unit_price_cents: 200 }, { min_qty: 10, unit_price_cents: 183 }]);
    expect(usdMinor(null)).toBeNull();
    expect(usdMinor('')).toBeNull();
    expect(usdMinor(0)).toBe(0);
  });

  it('customer-facing selects name the USD columns, never the stored amount or currency', () => {
    for (const cols of [PRODUCT_COLS, PRODUCT_COLUMNS, TABLES.products.columns, TABLES.products.listColumns, TABLES.priceTiers.columns]) {
      expect(cols).not.toMatch(/\bmin_price_cents\b|\bunit_price_cents\b|\bcurrency\b/);
    }
    expect(PRODUCT_COLS).toMatch(/\bmin_price_usd_cents\b/);
    expect(PRODUCT_COLS).toMatch(/price_tiers\(min_qty, unit_price_usd_cents\)/);
  });

  it('public API product: from_price from min_price_usd_cents, currency USD', () => {
    const p = publicProduct(CNY_ROW as unknown as Record<string, unknown>);
    expect(p.currency).toBe('USD');
    expect(p.from_price).toEqual({ amount_minor: 155, currency: 'USD', converted: { amount_minor: 155, currency: 'USD', fx_rate_id: null } });
    expect(JSON.stringify(p)).not.toMatch(CNY_TEXT);
  });
});

describe('MCP tools report USD from the derived columns', () => {
  it('mcpProduct: min_price_usd from min_price_usd_cents; stored min_price_cents / currency are dropped', () => {
    const out = mcpProduct({ id: 'p1', sku: 'B-1', title: 'Hex bolt', min_price_cents: 1300, currency: 'CNY', min_price_usd_cents: 155 });
    expect(out).toEqual({ id: 'p1', sku: 'B-1', title: 'Hex bolt', min_price_usd: 1.55 });
    expect(JSON.stringify(out)).not.toMatch(CNY_TEXT);
  });

  it('mcpPriceBreak: unit_price_usd from unit_price_usd_cents, currency always USD (was: CNY fen labelled as USD)', () => {
    expect(mcpPriceBreak({ min_qty: 1000, unit_price_cents: 1300, currency: 'CNY', unit_price_usd_cents: 183 })).toEqual({ min_qty: 1000, unit_price_usd: 1.83, currency: 'USD' });
    expect(mcpPriceBreak({ min_qty: 1, unit_price_usd_cents: null })).toEqual({ min_qty: 1, unit_price_usd: null, currency: 'USD' });
  });

  it('a USD-stored listing passes through unchanged', () => {
    expect(mcpProduct({ id: 'p2', min_price_usd_cents: 999 })).toEqual({ id: 'p2', min_price_usd: 9.99 });
  });
});

/* ───────── static scan of customer-facing source ───────── */

const ROOT = path.resolve(__dirname, '../..');
/** Customer-facing source: storefront, shop, product pages, cart, buyer account (RFQs / sourcing / orders / docs), pools,
 *  public API, MCP. Staff paths (app/office, app/ods/office, app/admin, app/ods/admin, app/distributor, components/backoffice,
 *  components/admin) are deliberately not scanned — staff may see both currencies. */
const CUSTOMER_DIRS = [
  'app/(store)', 'app/shop', 'app/account', 'app/t', 'app/go', 'app/shopify', 'app/mcp', 'app/api/v1',
  'app/ods/(site)', 'app/ods/shop', 'app/ods/account', 'app/ods/_components', 'app/ods/_lib',
  'components/store', 'components/shop', 'components/site', 'components/account',
  'lib/api', 'lib/mcp', 'lib/shop',
];

/** file (relative) → why a match there is acceptable. Keep this list short and justified. */
const SYMBOL_ALLOW: Record<string, string> = {
  // issued documents (orders, quotes, invoices) render in their OWN stored currency; this formatter maps the code to a prefix
  'app/ods/account/orders/_lib/commerce-format.ts': 'issued order/quote amounts keep their stored currency (owner rule: leave issued documents alone)',
};
const CONVERSION_ALLOW: Record<string, string> = {
  'components/store/data.ts': 'pool tiers are priced at the POOL\'s locked fx_rate_id (mirror of SQL pool_unit_price), in the pool currency (USD) — not catalogue prices',
  'lib/api/money.ts': 'legacy price()/convert() helpers kept for API tests; catalogue routes use usdPrice() on the derived USD columns',
  'app/account/ads/campaign-manager.tsx': 'ad CPC (USD setting) → platform currency; not a catalogue price, no-op while the platform currency is USD',
};
const STORED_COLUMN_ALLOW: Record<string, string> = {
  'components/store/data.ts': 'pool tiers read the stored amount + currency and convert at the pool\'s locked fx_rate_id (see above)',
};

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(e) && !/\.test\.tsx?$/.test(e)) out.push(full);
  }
  return out;
}

/** Strips block comments and line comments (a `//` at line start or after whitespace — keeps URLs in strings). */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

const FILES = CUSTOMER_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), code: stripComments(readFileSync(f, 'utf8')) }));

describe('static scan: no CNY symbol, TS conversion or stored-price select on customer surfaces', () => {
  it('scans a meaningful set of files', () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.rel === 'components/store/data.ts')).toBe(true);
    expect(FILES.some((f) => f.rel === 'app/mcp/route.ts')).toBe(true);
  });

  it("no literal '¥' / 'CN¥' / CURRENCY_PREFIX.CNY outside the allowlist", () => {
    const bad = FILES.filter((f) => !SYMBOL_ALLOW[f.rel] && /¥|CURRENCY_PREFIX\s*(\.\s*CNY|\[\s*['"]CNY['"]\s*\])/.test(f.code)).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it('no TypeScript currency conversion (toPlatform / convertMinor / convert) outside the allowlist', () => {
    const bad = FILES.filter((f) => !CONVERSION_ALLOW[f.rel] && /\b(toPlatform|convertMinor)\s*\(|[^.\w]convert\s*\(/.test(f.code)).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it('no customer select reads products.min_price_cents or price_tiers.unit_price_cents (stored, maybe CNY)', () => {
    // a column list = a string literal made only of identifiers, commas, spaces and embeds `rel(...)`, with a comma in it
    // (type names like Pick<…, 'min_price_cents'> and JSX text are not selects)
    const COLS = `[\\w\\s,():!.*-]*`;
    const storedSelect = new RegExp(
      `['"\`](?=[\\w\\s,():!.*-]*,)${COLS}\\bmin_price_cents\\b${COLS}['"\`]` +
      `|price_tiers\\([^)]*\\bunit_price_cents\\b` +
      `|from\\(\\s*['"]price_tiers['"]\\s*\\)\\s*\\.select\\(\\s*['"][^'"]*\\bunit_price_cents\\b`,
    );
    const bad = FILES.filter((f) => !STORED_COLUMN_ALLOW[f.rel] && storedSelect.test(f.code)).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it('every allowlisted file still exists (keeps the allowlist honest)', () => {
    for (const rel of [...Object.keys(SYMBOL_ALLOW), ...Object.keys(CONVERSION_ALLOW), ...Object.keys(STORED_COLUMN_ALLOW)]) {
      expect(FILES.some((f) => f.rel === rel), rel).toBe(true);
    }
  });
});

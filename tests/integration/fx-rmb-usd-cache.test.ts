import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

/**
 * RMB entry → USD cache (migrations 347–350), acceptance criteria against STAGING. Everything runs inside ONE transaction that
 * is always rolled back: no row survives the run. Run: pnpm test:integration -- fx-rmb-usd-cache
 */
const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const results: { name: string; pass: boolean; detail: string }[] = [];
const ok = (name: string, pass: boolean, detail = '') => { results.push({ name, pass, detail }); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = async (sql: string, args: unknown[] = []): Promise<any> => (await c.query(sql, args)).rows[0];
async function expectError(name: string, sql: string, args: unknown[], re: RegExp) {
  await c.query('savepoint s');
  try { await c.query(sql, args); await c.query('rollback to savepoint s'); ok(name, false, 'no error raised'); }
  catch (e) { await c.query('rollback to savepoint s'); ok(name, re.test((e as Error).message), (e as Error).message.slice(0, 140)); }
}
const asUser = (uid: string, role = 'authenticated') => c.query(`select set_config('request.jwt.claims', $1, true), set_config('role', $2, true)`, [JSON.stringify({ sub: uid, role }), role]);

beforeAll(async () => {
  await c.connect();
  await c.query('begin');
  const rate0 = await one('select r.id, r.rate from fx_rates r where r.id = current_fx_rate_id()');
  ok('a manual rate is in force', !!rate0, rate0 ? `rate ${rate0.rate}` : 'none');

  // a manual-priced live listing to work on (restored to CNY 48.00 through the sanctioned path)
  const p = await one("select id, currency, min_price_cents from products p where status = 'live' and not exists (select 1 from supplier_product_prices s where s.product_id = p.id) order by created_at limit 1");
  await c.query("update fx_rates set rate = 7.10 where id = $1", [rate0.id]); // pin 7.10 for the spec's example (rolled back)
  await c.query("select fx_recompute_usd_cache('test')");
  if (p.currency === 'CNY') await c.query(`select listing_change_currency($1, 'USD', 'reconvert')`, [p.id]);
  await one(`select listing_change_currency($1, 'CNY', 'replace', '[{"min_qty":1,"unit_price_cents":4800}]'::jsonb, 'test') a`, [p.id]);
  const row = await one('select currency, min_price_cents, min_price_usd_cents, min_price_platform(p) plat from products p where id = $1', [p.id]);
  ok('CNY 48.00 at 7.10 stores 4800 CNY and caches 676 USD', row.currency === 'CNY' && Number(row.min_price_cents) === 4800 && Number(row.min_price_usd_cents) === 676, JSON.stringify(row));
  ok('buyer price (min_price_platform) = US$ 6.76', Number(row.plat) === 676);
  const tier = await one('select unit_price_cents, unit_price_usd_cents, shop_cart_tier_price(product_id, 1, $2) cart from price_tiers where product_id = $1', [p.id, 'USD']);
  ok('tier cache and cart price agree (676)', Number(tier.unit_price_usd_cents) === 676 && Number(tier.cart) === 676, JSON.stringify(tier));
  ok('change audited as listing.currency_changed', !!(await one("select 1 x from audit_log where action = 'listing.currency_changed' and entity_id = $1", [p.id])));

  // issued documents before the rate change
  const docs = await one("select md5(coalesce(string_agg(o::text, '|' order by o::text), '')) h, count(*) + 1 n from orders o");
  const quotes = await one("select md5(coalesce(string_agg(q::text, '|' order by q::text), '')) h from quotes q");
  const pis = await one("select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from proforma_invoices x");

  // rate change to 6.90 through the recompute path (set_fx_rate itself needs an admin session; its guards are tested below)
  await one("insert into fx_rates(rate, source, note, effective_from) values (6.90, 'manual', 'test', now() - interval '1 minute') returning id");
  const job = await one("select fx_recompute_usd_cache('set_fx_rate') j");
  const row2 = await one('select min_price_usd_cents, min_price_platform(p) plat from products p where id = $1', [p.id]);
  ok('rate 6.90 → cache 696 and buyer price 696', Number(row2.min_price_usd_cents) === 696 && Number(row2.plat) === 696, JSON.stringify(row2) + ' recompute ' + JSON.stringify(job.j));
  const audit = await one("select details from audit_log where action = 'fx.usd_cache_recomputed' and details->>'reason' = 'set_fx_rate' order by created_at desc limit 1");
  ok('recompute audited with old/new rate and counts', audit && Number(audit.details.new_rate) === 6.9 && audit.details.products >= 1, JSON.stringify(audit?.details));
  const docs2 = await one("select md5(coalesce(string_agg(o::text, '|' order by o::text), '')) h from orders o");
  const quotes2 = await one("select md5(coalesce(string_agg(q::text, '|' order by q::text), '')) h from quotes q");
  const pis2 = await one("select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from proforma_invoices x");
  ok('issued orders, quotes and proforma invoices unchanged by the rate change', docs.h === docs2.h && quotes.h === quotes2.h && pis.h === pis2.h, `orders ${docs.n - 1}`);

  // every CNY row: cache == live conversion
  const mism = await one("select count(*) filter (where min_price_usd_cents is distinct from min_price_platform(p)) bad, count(*) n from products p where currency = 'CNY'");
  const mismT = await one("select count(*) filter (where unit_price_usd_cents is distinct from convert_amount(unit_price_cents::bigint, 'CNY', 'USD')) bad, count(*) n from price_tiers where currency = 'CNY'");
  ok('every CNY product: cached = min_price_platform()', Number(mism.bad) === 0, `${mism.n} rows`);
  ok('every CNY tier: cached = convert_amount()', Number(mismT.bad) === 0, `${mismT.n} rows`);
  const usdBad = await one("select count(*) n from products where currency = 'USD' and min_price_usd_cents is distinct from min_price_cents");
  ok('every USD product: cached = stored amount', Number(usdBad.n) === 0);

  // buyers (anon / signed-in) can read the derived USD columns the catalogue selects
  const priv = await one("select has_column_privilege('anon', 'public.products', 'min_price_usd_cents', 'select') a, has_column_privilege('authenticated', 'public.products', 'min_price_usd_cents', 'select') u, has_column_privilege('anon', 'public.price_tiers', 'unit_price_usd_cents', 'select') t");
  ok('anon and authenticated can SELECT the derived USD columns', priv.a && priv.u && priv.t, JSON.stringify(priv));

  // the cached columns cannot be set by a client
  await c.query('update products set min_price_usd_cents = 1 where id = $1', [p.id]);
  ok('a write to min_price_usd_cents is overwritten by the trigger', Number((await one('select min_price_usd_cents v from products where id = $1', [p.id])).v) === 696);
  await c.query('update price_tiers set unit_price_usd_cents = 1 where product_id = $1', [p.id]);
  ok('a write to unit_price_usd_cents is overwritten by the trigger', Number((await one('select unit_price_usd_cents v from price_tiers where product_id = $1', [p.id])).v) === 696);

  // currency lock and one-currency rule
  await expectError('direct UPDATE products.currency → CURRENCY_LOCKED', "update products set currency = 'USD' where id = $1", [p.id], /^CURRENCY_LOCKED/);
  await expectError('direct UPDATE price_tiers.currency → CURRENCY_LOCKED', "update price_tiers set currency = 'USD' where product_id = $1", [p.id], /^CURRENCY_LOCKED/);
  await expectError('a USD tier on a CNY listing → MIXED_CURRENCY', "insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 50, 100, 'USD')", [p.id], /^MIXED_CURRENCY/);
  const usdP = await one("select id from products p where currency = 'USD' and id <> $1 limit 1", [p.id]);
  const spp = await one("select p.id from products p where p.sell_price_mode = 'markup' and exists (select 1 from supplier_product_prices s where s.product_id = p.id and not s.is_superseded) limit 1");
  if (spp) await expectError('replace on a listing priced from supplier costs → MARKUP_MODE', `select listing_change_currency($1, 'CNY', 'replace', '[{"min_qty":1,"unit_price_cents":100}]'::jsonb)`, [spp.id], /^MARKUP_MODE/);
  await expectError('reconvert USD → CNY is refused (never store a USD listing as CNY)', "select listing_change_currency($1, 'CNY', 'reconvert')", [usdP.id], /^CONVERSION_NOT_ALLOWED/);

  // a fresh draft with no stored price may still choose its currency
  await c.query('savepoint fresh');
  const fresh = await one("select id from products where min_price_cents is null limit 1");
  if (fresh) { await c.query("update products set currency = case when currency = 'USD' then 'CNY' else 'USD' end where id = $1", [fresh.id]); ok('a listing with no stored price may still change currency', true); }
  await c.query('rollback to savepoint fresh');

  // no manual rate → readable error
  await c.query('savepoint norate');
  await c.query("update fx_rates set source = 'reference' where source = 'manual'");
  await expectError('CNY write with no manual rate → readable FX_RATE_MISSING', "update products set min_price_cents = 5000 where id = $1", [p.id], /^FX_RATE_MISSING: No CNY rate is set\. An admin must set the rate in Admin › Currency/);
  await c.query('rollback to savepoint norate');

  // set_fx_rate guards
  const customer = await one("select u.id from auth.users u where not user_is_staff(u.id) limit 1");
  const staffNonAdmin = await one("select r.user_id id from user_roles r where r.role_code <> 'admin' and user_is_staff(r.user_id) and not exists (select 1 from user_roles a where a.user_id = r.user_id and a.role_code = 'admin') limit 1");
  const admin = await one("select user_id id from user_roles where role_code = 'admin' limit 1");
  await c.query('savepoint g');
  await asUser(customer.id);
  await expectError('set_fx_rate as a customer → FORBIDDEN', 'select set_fx_rate(7.0)', [], /FORBIDDEN/);
  await asUser(staffNonAdmin.id);
  await expectError('set_fx_rate as non-admin staff → rejected', 'select set_fx_rate(7.0)', [], /STEP_UP_REQUIRED|FORBIDDEN/);
  await asUser(admin.id);
  await expectError('set_fx_rate as admin without a fresh 2FA step-up → STEP_UP_REQUIRED', 'select set_fx_rate(7.0)', [], /STEP_UP_REQUIRED/);
  await c.query('rollback to savepoint g');
  // the real path: an admin with a fresh 2FA step-up calls set_fx_rate → recompute in the same transaction
  await c.query('savepoint sf');
  const now = Math.floor(Date.now() / 1000);
  await c.query(`select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`,
    [JSON.stringify({ sub: admin.id, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: now }], session_id: 'fxtest' })]);
  try {
    await c.query("select set_fx_rate(6.95, 'test via set_fx_rate')");
    await c.query("select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true)");
    const v = Number((await one('select min_price_usd_cents v from products where id = $1', [p.id])).v);
    const a1 = await one("select details from audit_log where action = 'fx.set_rate' order by created_at desc limit 1");
    ok('set_fx_rate (admin + fresh 2FA) recomputes the cache in the same transaction', v === Math.round(4800 / 6.95), `cache ${v}, audit ${JSON.stringify(a1.details)}`);
  } catch (e) { ok('set_fx_rate (admin + fresh 2FA) recomputes the cache in the same transaction', false, (e as Error).message); }
  await c.query('rollback to savepoint sf');

  // impact preview (admin) agrees with what the recompute stores
  await c.query('savepoint pv');
  await c.query(`select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`,
    [JSON.stringify({ sub: admin.id, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]);
  const pv = await one('select fx_rate_change_preview(6.5) j');
  await c.query("select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true)");
  const mine = pv.j.top.find((x: { id: string }) => x.id === p.id);
  ok('rate-change preview: counts and new USD = convert_amount arithmetic', pv.j.products >= 1 && mine && Number(mine.new_usd_cents) === Math.round(4800 / 6.5), JSON.stringify({ products: pv.j.products, tiers: pv.j.price_tiers, mine }));
  await c.query('rollback to savepoint pv');
  await asUser(customer.id);
  await expectError('rate-change preview refused for a non-admin', 'select fx_rate_change_preview(6.5)', [], /FORBIDDEN/);
  await c.query("select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true)");

  // scheduled rate picked up by the minute job
  await c.query("insert into fx_rates(rate, source, note, effective_from) values (7.25, 'manual', 'test scheduled', now())");
  await c.query('select job_fx_usd_cache()');
  ok('a newly effective (scheduled) rate is picked up by job_fx_usd_cache', Number((await one('select min_price_usd_cents v from products where id = $1', [p.id])).v) === Math.round(4800 / 7.25));
  const before = Number((await one("select count(*) n from audit_log where action = 'fx.usd_cache_recomputed'")).n);
  await c.query('select job_fx_usd_cache()');
  ok('job is a no-op when nothing changed', Number((await one("select count(*) n from audit_log where action = 'fx.usd_cache_recomputed'")).n) === before);

  // ECB reference
  const cur = (await one('select current_fx_rate_id() id')).id;
  const fx = await one(`select c6_fx_record('[{"currency":"CNY","rate_per_usd":"7.0512"},{"currency":"JPY","rate_per_usd":"150"}]'::jsonb, 'European Central Bank reference rate', current_date) r`);
  const ref = await one("select rate from fx_rates where source = 'reference' order by effective_from desc, created_at desc limit 1");
  ok('ECB feed records the CNY reference rate', ref && Number(ref.rate) === 7.0512, JSON.stringify(fx.r));
  ok('…without touching the manual rate in force', (await one('select current_fx_rate_id() id')).id === cur);

  // markup-mode guard on recompute_sell_prices (functional check of the rewritten text: manual listing → 0, unchanged)
  ok('recompute_sell_prices: listing without supplier prices is left alone', Number((await one('select recompute_sell_prices($1) n', [p.id])).n) === 0);
  if (spp) { await c.query('savepoint rs'); const n = await one('select recompute_sell_prices($1) n', [spp.id]); ok('recompute_sell_prices still prices a USD markup listing from USD supplier costs', Number(n.n) >= 1, `tiers ${n.n}`); await c.query('rollback to savepoint rs'); }
}, 120_000);

afterAll(async () => {
  await c.query('rollback').catch(() => undefined);
  await c.end();
});

describe('RMB entry → USD cache (staging, rolled back)', () => {
  it('runs every acceptance check', () => {
    expect(results.length).toBeGreaterThanOrEqual(32);
  });
  it.each([...Array(40).keys()])('check %i', (i) => {
    const r = results[i];
    if (!r) return;
    expect.soft(r.pass, `${r.name} — ${r.detail}`).toBe(true);
  });
});

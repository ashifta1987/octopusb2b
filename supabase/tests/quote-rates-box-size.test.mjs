// Migration 288 (rate-card quote on billable weight) — STAGING, one transaction, ROLLED BACK.
// node --env-file=.env.staging supabase/tests/quote-rates-box-size.test.mjs
import pg from 'pg';
import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let fail = 0;
const ok = (c, label, extra = '') => { if (!c) fail++; console.log(`${c ? '✔' : '✘'} ${label}${extra ? `\n   ${extra}` : ''}`); };
try {
  await db.query('begin');
  await db.query(fs.readFileSync('supabase/migrations/20261101000288_quote_rates_box_size.sql', 'utf8'));
  // a known card for the test lane (rolled back): base 100c, 20c per 100 g, divisor 5000
  await q(`insert into shipping_rate_cards (carrier_code, method, carrier_service_code, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, version, active)
           values ('zz-test', 'standard', 'ZZ-STD', 'DE', 100, 20, 100, 30000, 5000, 5, 9, 1, true)`);
  await db.query('set local role service_role');
  const plain = await q(`select price_cents from quote_carrier_rates('zz-test','DE',640,1)`);
  const noBox = await q(`select price_cents, billable_weight_g, box_weight_g from quote_carrier_rates_boxed('zz-test','DE',640,1)`);
  ok(Number(noBox[0]?.price_cents) === Number(plain[0]?.price_cents) && noBox[0].box_weight_g === null,
    'without a box size it prices exactly like quote_carrier_rates', `${plain[0]?.price_cents} vs ${noBox[0]?.price_cents}`);
  // light bulky parcel: 640 g in a 40×30×20 cm box → 24000 / 5000 × 1000 = 4800 g billable
  const bulky = await q(`select price_cents, billable_weight_g, box_weight_g from quote_carrier_rates_boxed('zz-test','DE',640,1,40,30,20)`);
  ok(bulky[0]?.box_weight_g === 4800 && bulky[0]?.billable_weight_g === 4800, 'box weight from the card divisor: 4800 g billable', JSON.stringify(bulky[0]));
  ok(Number(bulky[0]?.price_cents) === 100 + 48 * 20, 'priced on billable weight (100 + 48 × 20 = 1060c), not actual (240c)', String(bulky[0]?.price_cents));
  // dense parcel: actual weight wins
  const dense = await q(`select billable_weight_g from quote_carrier_rates_boxed('zz-test','DE',3000,1,10,10,10)`);
  ok(dense[0]?.billable_weight_g === 3000, 'dense parcel keeps its actual weight');
  // too big for the card once box weight counts → no option
  const huge = await q(`select 1 from quote_carrier_rates_boxed('zz-test','DE',640,1,200,200,100)`);
  ok(huge.length === 0, 'a box over the card maximum (by box weight) gets no rate-card option');
  await db.query('reset role');
  const acl = await q(`select has_function_privilege('anon','public.quote_carrier_rates_boxed(text,text,integer,integer,numeric,numeric,numeric)','execute') a`);
  ok(!acl[0].a, 'not callable by anonymous visitors');
} catch (e) { fail++; console.log('✘ error:', e.message); }
finally { await db.query('rollback'); await db.end(); console.log(fail ? `FAILED (${fail}) — rolled back` : 'ALL PASSED — rolled back'); }

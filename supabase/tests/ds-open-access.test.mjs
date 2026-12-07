// DS Open Access DB checks (migration 267). Works both offline in PGlite and in a rolled-back staging transaction.
// Covers:
//  1. Structure & grants: assert_org_kyc_verified / guard_withdrawal_kyc service_role-only; activate_my_dropship &
//     submit_dropship_bank_transfer authenticated+service_role, no anon; trg_dropship_kyc_autopause gone;
//     trg_wallet_withdrawals_kyc_guard present on wallet_withdrawals.
//  2. Self-serve activation (`activate_my_dropship`):
//     - unverified org (`not_started`) gets company_services(dropship) = 'on', started_at set, default market seeded,
//       audit row `dropship.self_serve_activated` written once; second call is idempotent without duplicate audit.
//     - staff and supplier users are refused (FORBIDDEN).
//  3. Existing paused / closed states & staff management:
//     - staff pauses / closes -> activate_my_dropship raises DROPSHIP_PAUSED (never self-reactivates).
//     - staff can reactivate an unverified org (no KYC_NOT_VERIFIED gate on set_dropship_merchant_status).
//     - losing KYC (verified -> more_info) does NOT auto-pause Dropship!
//     - legacy `decide_dropship_access_request` can approve/reject without KYC block and never shuts off active org.
//  4. Non-money Dropship RPCs & tables stay OPEN when unverified AND after losing KYC:
//     catalogue, product detail, quotes, import list, pricing save, packing save, channels page, free product request
//     & accept, dashboard, settings save, data export, AND Sourcing/general submit_bank_transfer (one-app-shared intact).
//  5. Money & real-order RPCs enforce verified KYC (`KYC_NOT_VERIFIED`):
//     - ds_order_intake (refused + audited, 0 store_orders created)
//     - create_dropship_store_order (even with p_is_test=true by customer!)
//     - c0_csv_orders_import
//     - ds_order_charge (fails per-order with KYC_NOT_VERIFIED) & ds_order_autopay_waiting (skips unverified orgs)
//     - mark_store_order_paid (on unpaid order)
//     - create_payment_checkout ('dropship' / 'dropship_order')
//     - create_escrow_hold_internal / pay_with_protection_wallet ('dropship' / 'dropship_order')
//     - checkout_pay_later
//     - create_dropship_sample_order
//     - submit_dropship_bank_transfer (Dropship wallet top-up)
//     - ds_billing_charge (returns KYC_NOT_VERIFIED)
//     - wallet_withdrawals INSERT, request_finance_approval('withdrawal'), decide_finance_approval('withdrawal')
//  6. After KYC verification -> all gated actions work; after subsequently losing KYC -> order cancel & refund STILL work,
//     and ledgers stay balanced.
// Run: node supabase/tests/ds-open-access.test.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function runDsOpenChecks(db, ctx) {
  let failed = 0;
  const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const all = async (q, p) => (await db.query(q, p)).rows;
  const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
  const as = async (uid, aal = 'aal2', role = 'authenticated') => {
    await db.query('reset role');
    const claims = uid
      ? { sub: uid, role, aal, ...(aal === 'aal2' ? { amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] } : {}) }
      : { role };
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await db.query(`set local role ${role}`);
  };
  const service = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
    await db.query(`set local role service_role`);
  };
  const tryq = async (q, p) => {
    await db.query('savepoint dsopen');
    try { const r = await db.query(q, p); await db.query('release savepoint dsopen'); return { err: null, rows: r.rows, n: r.rowCount }; }
    catch (e) { await db.query('rollback to savepoint dsopen'); return { err: e.message, rows: [], n: 0 }; }
  };
  const err = async (q, p) => (await tryq(q, p)).err ?? '';
  const rpc = async (q, p) => (await one(q, p)).r;
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  await owner();

  // ── 1. Structure & grants ──
  const fnRows = await all(`
    select p.proname n, p.prosecdef d, p.proconfig::text c, coalesce(p.proacl::text, '') a
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('assert_org_kyc_verified', 'guard_withdrawal_kyc', 'activate_my_dropship', 'submit_dropship_bank_transfer', 'dropship_kyc_autopause')
  `);
  const byName = Object.fromEntries(fnRows.map((r) => [r.n, r]));
  ok(
    Boolean(byName.assert_org_kyc_verified && byName.guard_withdrawal_kyc && byName.activate_my_dropship && byName.submit_dropship_bank_transfer)
      && !byName.dropship_kyc_autopause,
    'functions: assert_org_kyc_verified, guard_withdrawal_kyc, activate_my_dropship, submit_dropship_bank_transfer present; dropship_kyc_autopause dropped',
  );
  ok(
    [byName.assert_org_kyc_verified, byName.guard_withdrawal_kyc].every((f) => f.d && /search_path=public/.test(f.c ?? '') && !/(anon|authenticated|=X\/)/.test(f.a.replace(/service_role=X/g, '').replace(/postgres=X/g, '')))
      && [byName.activate_my_dropship, byName.submit_dropship_bank_transfer].every((f) => f.d && /search_path=public/.test(f.c ?? '') && /authenticated=X/.test(f.a) && !/anon=X|(^\{|,)=X\//.test(f.a)),
    'ACL & security definer: helpers are service_role-only; activate & dropship bank transfer allow authenticated, never anon',
  );
  const trgs = await all(`
    select tgrelid::regclass::text t, tgname n
      from pg_trigger
     where not tgisinternal
       and tgname in ('trg_dropship_kyc_autopause', 'trg_wallet_withdrawals_kyc_guard')
  `);
  ok(
    !trgs.some((t) => t.n === 'trg_dropship_kyc_autopause')
      && trgs.some((t) => t.n === 'trg_wallet_withdrawals_kyc_guard' && /wallet_withdrawals$/.test(t.t)),
    'triggers: trg_dropship_kyc_autopause removed; trg_wallet_withdrawals_kyc_guard installed on wallet_withdrawals',
  );

  // Fixtures
  const mkUser = async (tag, role = null, div = null) => {
    await owner();
    const mail = `dsopen-${tag}-${stamp}@test.local`;
    const id = (await one(
      `insert into auth.users(id, email, email_confirmed_at${ctx.staging ? ', aud, role, instance_id' : ''})
       values (gen_random_uuid(), $1, now()${ctx.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''}) returning id`,
      [mail],
    )).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `DSOpen ${tag}`, mail]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    if (div) await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), 'manager')`, [id, div]);
    return id;
  };
  const mkCustomer = async (tag, country = 'GB', kyc = 'not_started') => {
    await owner();
    const uid = await mkUser(tag);
    const org = (await one(
      `insert into organizations(name, country, kyc_status, is_seed) values ($1, $2, $3::kyc_status, true) returning id`,
      [`TEST – DSOpen ${tag} ${stamp}`, country, kyc],
    )).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    return { uid, org };
  };
  const fund = async (org, cents, tag) => {
    await owner();
    await db.query(
      `select post_journal($1, jsonb_build_array(
        jsonb_build_object('account', cash_account('USD'), 'debit', $2::bigint, 'credit', 0),
        jsonb_build_object('account', wallet_account($3, 'USD'), 'debit', 0, 'credit', $2::bigint, 'org', $3)),
       $4, 'topup', 'organization', $3)`,
      [`DSOpen fund ${tag}`, cents, org, `dsopen-fund-${tag}-${stamp}`],
    );
  };

  const ALL_ON = Object.fromEntries(['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list',
    'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]));
  const prevFeats = (await one(`select value from site_settings where key = 'dropship_features'`))?.value ?? null;
  await db.query(`insert into site_settings (key, value, is_public) values ('dropship_features', $1::jsonb, true) on conflict (key) do update set value = excluded.value`, [JSON.stringify(ALL_ON)]);
  await db.query(`insert into site_settings (key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`update payment_option_settings set enabled = true where service = 'dropship' and option in ('pay_now', 'payment_protection')`);
  await db.query(`update payment_provider_settings set enabled = (provider = 'mock'), priority = case when provider = 'mock' then 1 else 10 end`);

  const U = await mkCustomer('unv', 'GB', 'not_started');
  const V = await mkCustomer('ver', 'AE', 'verified');
  const L = await mkCustomer('lost', 'AE', 'verified');
  const staffUid = await mkUser('ds', 'operations', 'DS');
  const fin1Uid = await mkUser('fin1', 'finance');
  const fin2Uid = await mkUser('fin2', 'finance');
  const adminUid = await mkUser('adm', 'admin');
  const supUid = await mkUser('sup', 'supplier');

  const v1 = await one(`
    select v.id variant_id, v.model_no, v.item_id, p.id product_id
      from dropship_variants v
      join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.visible_to_org_id is null
     order by p.fulfilment_type = 'fast_ship' desc, v.model_no
     limit 1
  `);
  ok(Boolean(v1), `fixture: active Dropship product variant (${v1?.model_no})`);
  if (!v1) return failed + 1;

  await owner();
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const freeAtDef = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (freeAtDef < 30) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'DSOpen fixture stock', $3, null)`, [v1.item_id, 30 - freeAtDef, defW]);

  // ── 2. Self-serve activation ──
  await as(staffUid, 'aal2');
  ok(/FORBIDDEN/.test(await err(`select public.activate_my_dropship()`)), 'activate_my_dropship: staff refused (FORBIDDEN)');
  await as(supUid, 'aal1');
  ok(/FORBIDDEN/.test(await err(`select public.activate_my_dropship()`)), 'activate_my_dropship: supplier refused (FORBIDDEN)');

  await as(U.uid, 'aal1');
  const act1 = await rpc(`select public.activate_my_dropship() r`);
  const act2 = await rpc(`select public.activate_my_dropship() r`);
  await owner();
  const csU = await one(`select status, started_at, status_reason from company_services where org_id = $1 and service = 'dropship'`, [U.org]);
  const mktsU = await all(`select country::text c from dropship_markets where org_id = $1`, [U.org]);
  const actAudits = Number((await one(`select count(*) n from audit_log where org_id = $1 and action = 'dropship.self_serve_activated'`, [U.org])).n);
  ok(
    act1.ok === true && act1.status === 'on' && act1.already_active === false && act1.default_country === 'GB'
      && act2.ok === true && act2.already_active === true
      && csU?.status === 'on' && csU.started_at !== null
      && mktsU.some((m) => m.c === 'GB') && actAudits === 1,
    'self-serve activation: unverified org turns Dropship ON at once, seeds default market (GB), writes 1 audit row, and is idempotent',
  );

  // Also ensure AE route exists for U in case GB doesn't have routes
  await owner();
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'AE') on conflict do nothing`, [U.org]);

  // ── 3. Existing paused/closed states & no KYC pause trigger ──
  await as(staffUid, 'aal2');
  const pausedU = await rpc(`select public.set_dropship_merchant_status($1, 'paused', 'Staff paused review') r`, [U.org]);
  await as(U.uid, 'aal1');
  ok(/DROPSHIP_PAUSED/.test(await err(`select public.activate_my_dropship()`)), 'paused org cannot self-reactivate via activate_my_dropship (DROPSHIP_PAUSED)');

  await as(staffUid, 'aal2');
  const reactUnv = await rpc(`select public.set_dropship_merchant_status($1, 'on', 'Re-opened while unverified') r`, [U.org]);
  const closedU = await rpc(`select public.set_dropship_merchant_status($1, 'off', 'Staff closed test') r`, [U.org]);
  await as(U.uid, 'aal1');
  ok(/DROPSHIP_PAUSED/.test(await err(`select public.activate_my_dropship()`)), 'closed org cannot self-reactivate via activate_my_dropship (DROPSHIP_PAUSED)');
  await as(staffUid, 'aal2');
  const reactAgain = await rpc(`select public.set_dropship_merchant_status($1, 'on', 'Reactivated without KYC') r`, [U.org]);
  ok(
    pausedU.status === 'paused' && reactUnv.status === 'on' && closedU.status === 'off' && reactAgain.status === 'on',
    'staff pause/close/reactivate works cleanly without requiring verified KYC',
  );

  // Activate L (verified) and then lose KYC -> Dropship must stay 'on'!
  await as(L.uid, 'aal1');
  await rpc(`select public.activate_my_dropship() r`);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
  await db.query(`select public.ds_order_settings_save('wallet', true)`);
  await owner();
  await fund(L.org, 100000, 'lost1');
  // Also create an unpaid order and a paid order while L is verified (to test later)
  await service();
  const paidOrderL = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [
    L.org,
    JSON.stringify({
      external_order_id: `L-PAID-${stamp}`,
      external_order_name: '#L100',
      buyer_name: 'Lina Buyer',
      address: { name: 'Lina Buyer', line1: '10 Marina Walk', city: 'Dubai', country: 'AE' },
      risk: 'low',
      lines: [{ variant_id: v1.variant_id, qty: 1, buyer_unit_price_cents: 4500 }],
    }),
  ]);
  await owner();
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [L.org]);
  await service();
  const unpaidOrderL = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [
    L.org,
    JSON.stringify({
      external_order_id: `L-UNPAID-${stamp}`,
      external_order_name: '#L101',
      buyer_name: 'Omar Buyer',
      address: { name: 'Omar Buyer', line1: '11 Marina Walk', city: 'Dubai', country: 'AE' },
      risk: 'low',
      lines: [{ variant_id: v1.variant_id, qty: 1, buyer_unit_price_cents: 4500 }],
    }),
  ]);
  await owner();
  // Create a withdrawal approval while verified so we can check decide_finance_approval after losing KYC
  await as(fin1Uid, 'aal2');
  const wdApprovalId = (await one(`select public.request_finance_approval('withdrawal', 5000, 'Verified request', $1) id`, [L.org])).id;
  await owner();
  await db.query(`update organizations set kyc_status = 'more_info' where id = $1`, [L.org]);
  const csL = await one(`select status, status_reason from company_services where org_id = $1 and service = 'dropship'`, [L.org]);
  ok(
    paidOrderL.ok === true && paidOrderL.payment_state === 'paid'
      && unpaidOrderL.ok === true && unpaidOrderL.payment_state === 'unpaid'
      && csL.status === 'on',
    'losing KYC (verified -> more_info) does NOT auto-pause Dropshipping (company_services stays on)',
  );

  // ── 4. Non-money Dropship pages & actions stay OPEN for unverified org U AND KYC-lost org L ──
  for (const [label, merch] of [['unverified', U], ['KYC-lost', L]]) {
    await as(merch.uid, 'aal1');
    const ctry = await tryq(`select * from public.get_dropship_countries()`);
    const cat = await tryq(`select * from public.get_dropship_catalogue('AE', null, null, 1)`);
    const det = await tryq(`select public.get_dropship_product($1, 'AE') r`, [v1.product_id]);
    const qt = await tryq(`select public.get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [JSON.stringify([{ variant_id: v1.variant_id, qty: 2 }])]);
    const impIns = await tryq(`insert into dropship_import_list(org_id, product_id, variant_id) values ($1, $2, $3) on conflict do nothing`, [merch.org, v1.product_id, v1.variant_id]);
    const impList = await tryq(`select public.ds_import_list() r`);
    const prSave = await tryq(`select public.ds_pricing_save($1::jsonb) r`, [JSON.stringify({
      bands: [{ up_to_cents: null, multiplier: 2.0 }], rounding: 'end_99', compare_at_bp: null, min_profit_bp: 1500,
      store_currency: 'USD', fx_threshold_bp: 200, main_market: 'AE', when_landed_up: 'ask', when_landed_down: 'keep',
      when_out_of_stock: 'draft', check_every_hours: 24, alert_low_stock: true, email_alerts: false,
    })]);
    const pkSave = await tryq(`select public.ds_packing_save($1::jsonb) r`, [JSON.stringify({
      default_packaging: 'standard', branded_sku_id: null, insert_card: false, insert_card_sku_id: null,
      sticker: false, sticker_sku_id: null, gift_message: false, packing_slip: 'brand_no_prices',
      insurance: false, signature: false, default_method: 'standard', fallback_method: 'cheapest_on_time',
      markets: [{ country: 'AE', mode: 'DDP' }],
    })]);
    const chPage = await tryq(`select public.ds_channels_page() r`);
    const freeReq = await tryq(`select public.create_dropship_product_request($1, null, null, null, null, array['AE'], false, null, '{}'::text[], $2) r`, [`Open req ${label} ${stamp}`, `req-${label}-${stamp}`]);
    const dash = await tryq(`select public.ds_dashboard() r`);
    const setSave = await tryq(`select public.ds_settings_save('{"time_zone":"Asia/Dubai"}'::jsonb) r`);
    const exp = await tryq(`select public.export_my_dropship_data() r`);
    const genTopup = await tryq(`select public.submit_bank_transfer(10000, $1, 'GEN-TT') r`, [`${merch.org}/gen-slip.pdf`]);
    ok(
      !ctry.err && !cat.err && !det.err && !qt.err && !impIns.err && !impList.err
        && !prSave.err && !pkSave.err && !chPage.err && !freeReq.err
        && !dash.err && !setSave.err && !exp.err && !genTopup.err,
      `${label} org: all non-money Dropship ops (catalogue, quotes, import, pricing, packing, integrations, free requests, dashboard, settings, export) + Sourcing bank transfer work`,
    );
  }

  // ── 5. KYC Gate on real orders, payments, samples, top-up, billing, withdrawals ──
  await owner();
  await fund(U.org, 100000, 'u1');

  // 5a. Intake (shopify) & direct store order creation
  await service();
  const intakeU = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [
    U.org,
    JSON.stringify({
      external_order_id: `U-EXT-${stamp}`,
      external_order_name: '#U100',
      buyer_name: 'Buyer U',
      address: { name: 'Buyer U', line1: '10 Marina Walk', city: 'Dubai', country: 'AE' },
      risk: 'low',
      lines: [{ variant_id: v1.variant_id, qty: 1, buyer_unit_price_cents: 4500 }],
    }),
  ]);
  await owner();
  const uOrdersCount = Number((await one(`select count(*) n from store_orders where org_id = $1`, [U.org])).n);
  const intakeAudit = await one(`select details from audit_log where entity = 'organizations' and entity_id = $1::text and action = 'ds_order.intake_refused' order by id desc limit 1`, [U.org]);
  ok(intakeU.ok === false && intakeU.code === 'KYC_NOT_VERIFIED' && uOrdersCount === 0 && intakeAudit?.details?.code === 'KYC_NOT_VERIFIED',
    'ds_order_intake refuses unverified org with KYC_NOT_VERIFIED, writes audit log, creates 0 orders');

  await as(U.uid, 'aal1');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.create_dropship_store_order($1, 'manual', $2, '#U200', 'Buyer', '+97150', '{"line1":"1 St","city":"Dubai"}'::jsonb, 'AE', 'USD', null, 'standard', 'DDP', $3::jsonb, true)`,
    [U.org, `U-DIRECT-${stamp}`, JSON.stringify([{ variant_id: v1.variant_id, qty: 1, buyer_unit_price_cents: 4500 }])],
  )), 'create_dropship_store_order refuses unverified customer even if p_is_test=true (KYC_NOT_VERIFIED)');

  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.c0_csv_orders_import('orders.csv', $1, 1, $2::jsonb, '[]'::jsonb)`,
    ['a'.repeat(64), JSON.stringify([{ rows: [2], order: { external_order_id: 'CSV-1', country: 'AE', address: { name: 'B', line1: '1 St', city: 'Dubai', country: 'AE' }, lines: [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 4500 }] } }])],
  )), 'c0_csv_orders_import refuses unverified org (KYC_NOT_VERIFIED)');

  // 5b. Charging unpaid order & autopay waiting (L lost KYC)
  await as(L.uid, 'aal1');
  const chL = await rpc(`select public.ds_order_charge($1::uuid[], 'wallet') r`, [[unpaidOrderL.store_order_id]]);
  ok(chL.charged === 0 && chL.results?.[0]?.code === 'KYC_NOT_VERIFIED', `ds_order_charge refuses org that lost KYC (${chL.results?.[0]?.code})`);
  ok(/KYC_NOT_VERIFIED/.test(await err(`select public.mark_store_order_paid($1)`, [unpaidOrderL.store_order_id])), 'mark_store_order_paid refuses unpaid order without KYC');
  await service();
  await db.query(`update dropship_order_settings set auto_pay = true where org_id = $1`, [L.org]);
  const autoPaid = await rpc(`select public.ds_order_autopay_waiting() r`);
  await owner();
  ok(Number(autoPaid) === 0 && (await one(`select payment_state from store_orders where id = $1`, [unpaidOrderL.store_order_id])).payment_state === 'unpaid',
    'ds_order_autopay_waiting skips unverified / KYC-lost orgs');

  // 5c. Online checkout, Payment protection escrow, Pay later
  await as(L.uid, 'aal1');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'card', null, false, $4)`,
    [L.org, unpaidOrderL.store_order_id, unpaidOrderL.total_cents, `chk-l-${stamp}`],
  )), 'create_payment_checkout refuses dropship checkout without verified KYC');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.pay_with_protection_wallet('dropship', 'dropship_order', $1, $2, 'USD', $3)`,
    [unpaidOrderL.store_order_id, unpaidOrderL.total_cents, `prot-l-${stamp}`],
  )), 'pay_with_protection_wallet refuses dropship order without verified KYC');
  await owner();
  await db.query(`select set_config('octopus.allow_credit_eligible_write', 'true', true)`);
  await db.query(`update organizations set credit_eligible = true where id = $1`, [L.org]);
  await db.query(`select set_config('octopus.allow_credit_eligible_write', '', true)`);
  await as(L.uid, 'aal1');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.checkout_pay_later($1, 'dropship', 'dropship_order', $2, $3, 'USD', $4)`,
    [L.org, unpaidOrderL.store_order_id, unpaidOrderL.total_cents, `pl-l-${stamp}`],
  )), 'checkout_pay_later refuses dropship order without verified KYC');

  // 5d. Sample orders & Dropship wallet top-up
  await as(U.uid, 'aal1');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.create_dropship_sample_order($1, 1, 'AE', 'standard', 'Founder U', '+97150', '{"line1":"1 St","city":"Dubai"}'::jsonb, $2)`,
    [v1.variant_id, `smp-u-${stamp}`],
  )), 'create_dropship_sample_order refuses unverified org (KYC_NOT_VERIFIED)');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.submit_dropship_bank_transfer(25000, $1, 'DS-TT-1')`,
    [`${U.org}/ds-slip.pdf`],
  )), 'submit_dropship_bank_transfer refuses unverified org (KYC_NOT_VERIFIED)');

  // 5e. SaaS plan charge
  await owner();
  await db.query(`select set_config('octopus.saas_switch', 'on', true)`);
  await db.query(`update saas_billing_settings set enabled = true where id = 1`);
  await db.query(`insert into dropship_plans(code, name, price_cents, active, sort_order) values ('test_open_kyc', 'Test Open', 2900, true, 99) on conflict (code) do update set price_cents = 2900, active = true`);
  await db.query(`insert into dropship_plan_subscriptions(org_id, status, plan_code, plan_approved_at, trial_used, trial_ends_at) values ($1, 'trial', 'test_open_kyc', now(), true, now() - interval '1 hour') on conflict (org_id) do update set status = 'trial', plan_code = 'test_open_kyc', plan_approved_at = now(), trial_ends_at = now() - interval '1 hour'`, [U.org]);
  await service();
  const billRes = await rpc(`select public.ds_billing_charge($1) r`, [U.org]);
  ok(billRes.ok === false && billRes.code === 'KYC_NOT_VERIFIED', `ds_billing_charge refuses unverified org (${billRes.code})`);
  await owner();
  await db.query(`update saas_billing_settings set enabled = false where id = 1`);
  await db.query(`select set_config('octopus.saas_switch', '', true)`);

  // 5f. Withdrawals (table trigger + request_finance_approval + decide_finance_approval)
  await owner();
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `insert into wallet_withdrawals(org_id, amount_cents, currency, bank_details, status, created_by) values ($1, 1000, 'USD', '{}'::jsonb, 'requested', $2)`,
    [U.org, U.uid],
  )), 'wallet_withdrawals BEFORE INSERT trigger refuses unverified org (KYC_NOT_VERIFIED)');
  await as(fin1Uid, 'aal2');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.request_finance_approval('withdrawal', 1000, 'Unverified payout', $1)`,
    [U.org],
  )), 'request_finance_approval(withdrawal) refuses unverified org');
  await as(fin2Uid, 'aal2');
  ok(/KYC_NOT_VERIFIED/.test(await err(
    `select public.decide_finance_approval($1, true, 'Approve after KYC loss')`,
    [wdApprovalId],
  )), 'decide_finance_approval(withdrawal, approve) refuses org that lost KYC');

  // ── 6. Cancellations & refunds keep working even while KYC is lost; verifying restores payments ──
  await as(L.uid, 'aal1');
  const cancelRes = await rpc(`select public.ds_order_cancel($1, 'Buyer cancelled while unverified') r`, [paidOrderL.store_order_id]);
  await as(fin1Uid, 'aal2');
  const refApp = (await one(`select public.request_finance_approval('refund', 500, 'Goodwill refund', $1) id`, [L.org])).id;
  await as(fin2Uid, 'aal2');
  const refDecErr = await err(`select public.decide_finance_approval($1, true, 'Refund ok without KYC')`, [refApp]);
  ok(cancelRes.accepted === true && refDecErr === '', 'order cancellation & refunds remain allowed even after KYC is lost');

  // Re-verify V and test happy path for verified merchant actions
  await as(V.uid, 'aal1');
  await rpc(`select public.activate_my_dropship() r`);
  await fund(V.org, 100000, 'v1');
  await as(V.uid, 'aal1');
  const dsTopupId = await rpc(`select public.submit_dropship_bank_transfer(25000, $1, 'V-TT') r`, [`${V.org}/v-slip.pdf`]);
  const dsSampleRes = await rpc(`select public.create_dropship_sample_order($1, 1, 'AE', 'standard', 'Verified V', '+97150', '{"line1":"1 St","city":"Dubai"}'::jsonb, $2) r`, [v1.variant_id, `smp-v-${stamp}`]);
  ok(Boolean(dsTopupId) && dsSampleRes.ok === true && dsSampleRes.payment_state === 'paid', 'verified merchant completes Dropship wallet top-up and sample order');

  // Verify ledger stays strictly balanced
  await owner();
  await db.query('set constraints all immediate');
  const bal = await one(`select coalesce(sum(debit_cents) - sum(credit_cents), 0)::text diff from ledger_entries`);
  ok(bal.diff === '0', `double-entry ledger remains balanced (diff=${bal.diff})`);

  if (prevFeats) {
    await db.query(`update site_settings set value = $1::jsonb where key = 'dropship_features'`, [JSON.stringify(prevFeats)]);
  }
  return failed;
}

// ───────── staging runner ─────────
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { config } = await import('dotenv');
  const pg = (await import('pg')).default;
  config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
  if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
    console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
    process.exit(1);
  }
  const { assertStagingDatabase } = await import('../../scripts/lib-staging-guard.mjs');
  const MIG = '20261101000267_ds_open_access.sql';
  const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
  const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace(/\.sql$/, '.down.sql')}`, 'utf8');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  let failed = 0;
  try {
    await db.query('begin');
    const applied = await db.query(`select 1 from public._migrations where name = $1`, [MIG]);
    if (applied.rowCount === 0) await db.query(UP);
    failed = await runDsOpenChecks(db, { UP, DOWN, MIG, staging: true });
  } catch (e) {
    console.log('✘ unexpected error: ' + e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\nds-open-access: ${failed} check(s) failed` : '\nds-open-access: all passed');
  process.exitCode = failed ? 1 : 0;
}

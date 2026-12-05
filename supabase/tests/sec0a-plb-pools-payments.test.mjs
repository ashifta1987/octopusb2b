// Phase 0A · PLB-001, PLB-002, SOP-007 — MOQ pool pledge checkouts, webhook guards, fail_pool & expire_pool refunds, job_pools errors.
// STAGING ONLY, one rolled-back transaction.
// Run: node supabase/tests/sec0a-plb-pools-payments.test.mjs
// Prove before-fix failure: SEC0A_NO_MIGRATION=1 node supabase/tests/sec0a-plb-pools-payments.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_NAME = '20261101000313_sec_w3_payments_pools.sql';
const MIG_PATH = `supabase/migrations/${MIG_NAME}`;

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const as = async (uid, aal = 'aal1') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal }),
  ]);
  await db.query('set local role authenticated');
};
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ role: 'service_role' }),
  ]);
  await db.query('set local role service_role');
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp');
    return { err: e.message, rows: [] };
  }
};
const mkUser = async (email, role) => {
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [email],
    )
  ).id;
  await db.query(
    `insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`,
    [id, email, email],
  );
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};
const escrowBal = async () =>
  Number(
    (
      await one(
        `select coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint v
           from ledger_entries le join ledger_accounts la on la.id = le.account_id
          where la.code = 'escrow:pools'`,
      )
    ).v,
  );
const holdProtBal = async (orgId) =>
  Number(
    (
      await one(
        `select coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint v
           from ledger_entries le join ledger_accounts la on la.id = le.account_id
          where la.code = acct_code('hold_prot:' || $1::text, 'USD')`,
        [orgId],
      )
    ).v,
  );

try {
  await db.query('begin');

  if (process.env.SEC0A_NO_MIGRATION !== '1' && fs.existsSync(MIG_PATH)) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_NAME])).n;
    if (applied === 0) {
      await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
    }
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const admin = await mkUser(`sec0a-plb-adm-${stamp}@example.com`, 'admin');
  const fin = await mkUser(`sec0a-plb-fin-${stamp}@example.com`, 'finance');
  const uA = await mkUser(`sec0a-plb-a-${stamp}@example.com`);
  const uB = await mkUser(`sec0a-plb-b-${stamp}@example.com`);
  const uC = await mkUser(`sec0a-plb-c-${stamp}@example.com`);

  const mkOrg = async (tag, uid, country = 'GB') => {
    const org = (
      await one(
        `insert into organizations(name, country, kyc_status, is_seed) values ($1, $2, 'verified', true) returning id`,
        [`TEST · SEC0A PLB ${tag} ${stamp}`, country],
      )
    ).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    const addr = (
      await one(
        `insert into addresses(org_id, label, line1, city, country, is_default) values ($1, 'HQ', '1 Main St', 'London', $2, true) returning id`,
        [org, country],
      )
    ).id;
    await db.query(
      `select post_journal($1, jsonb_build_array(
         jsonb_build_object('account', cash_account('USD'), 'debit', 500000, 'credit', 0),
         jsonb_build_object('account', wallet_account($2, 'USD'), 'debit', 0, 'credit', 500000, 'org', $2)),
       $3, 'topup', 'organization', $2)`,
      [`Seed fund ${tag}`, org, `sec0a-plb-fund-${tag}-${stamp}`],
    );
    return { org, addr, uid };
  };

  const A = await mkOrg('A', uA, 'NL');
  const B = await mkOrg('B', uB, 'DE');
  const C = await mkOrg('C', uC, 'US');

  await db.query(`update site_settings set value = 'true'::jsonb where key in ('pool_enabled', 'wallet_enabled')`);
  await db.query(`update site_settings set value = '"USD"'::jsonb where key = 'platform_currency'`);
  await db.query(
    `insert into payment_provider_settings (provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents)
     values ('mock', 'Mock (test)', true, array['card', 'local_transfer']::text[], 1, current_legal_entity_id(), 'absorb', 0, 0)
     on conflict (provider) do update set enabled = true, methods = array['card', 'local_transfer']::text[], fee_mode = 'absorb', fee_bp = 0, fee_fixed_cents = 0`,
  );

  let prod = await one(
    `select p.id, p.supplier_id from products p where p.status = 'live' and p.archived_at is null and supplier_listings_live(p.supplier_id) order by p.created_at limit 1`,
  );
  if (!prod) {
    const sup = (await one(`insert into suppliers(legal_name, country, verified) values ('SEC0A Sup', 'CN', true) returning id`)).id;
    prod = await one(
      `insert into products(supplier_id, title, slug, moq, unit, currency, status) values ($1, 'SEC0A Bolt', $2, 100, 'pcs', 'USD', 'live') returning id, supplier_id`,
      [sup, `sec0a-bolt-${stamp}`],
    );
  }
  await db.query(`update products set moq = 100, currency = 'USD', incoterm = 'FOB' where id = $1`, [prod.id]);
  await db.query(`delete from price_tiers where product_id = $1`, [prod.id]);
  await db.query(
    `insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 100, 1000, 'USD'), ($1, 500, 800, 'USD')`,
    [prod.id],
  );

  // ── PLB-001: pool_pledge checkout validation + late/withdrawn webhook handling ──
  await as(A.uid);
  const p1 = (
    await one(
      `select open_pool($1, 400, now() + interval '7 days', 100, $2, 200, 'card', 'Standard') id`,
      [prod.id, A.addr],
    )
  ).id;
  await owner();
  const plA = await one(`select id, deposit_minor from pool_pledges where pool_id = $1 and org_id = $2`, [p1, A.org]);
  const escrowStart = await escrowBal();

  // 1a. 1-cent checkout on pool_pledge MUST be refused
  await as(A.uid);
  const oneCentChk = await tryq(
    `select create_payment_checkout($1, 'pools', 'pay_now', 'pool_pledge', $2, 1, 'USD', 'card', 'mock', false, $3) r`,
    [A.org, plA.id, `plb001-1c-${stamp}`],
  );
  ok(
    Boolean(oneCentChk.err) && /AMOUNT_MISMATCH|INVALID_AMOUNT/.test(oneCentChk.err),
    `PLB-001: 1-cent checkout for ${plA.deposit_minor}c pool pledge refused (${oneCentChk.err ?? 'ACCEPTED'})`,
  );

  // 1b. Cross-org pledge checkout MUST be refused
  await as(B.uid);
  const crossOrgChk = await tryq(
    `select create_payment_checkout($1, 'pools', 'pay_now', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
    [B.org, plA.id, plA.deposit_minor, `plb001-cross-${stamp}`],
  );
  ok(
    Boolean(crossOrgChk.err) && /PLEDGE_NOT_FOUND|FORBIDDEN/.test(crossOrgChk.err),
    `PLB-001: cross-org pool_pledge checkout refused (${crossOrgChk.err ?? 'ACCEPTED'})`,
  );

  // 1c. Valid checkout -> paid -> second checkout on already-paid pledge refused
  await as(A.uid);
  const chkA = (
    await one(
      `select create_payment_checkout($1, 'pools', 'pay_now', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
      [A.org, plA.id, plA.deposit_minor, `plb001-ok-${stamp}`],
    )
  ).r;
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_plb_a')`,
    [`evt_plb1_a_${stamp}`, chkA.checkout_id, chkA.total_amount_cents],
  );
  await as(A.uid);
  const dupPledgeChk = await tryq(
    `select create_payment_checkout($1, 'pools', 'pay_now', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
    [A.org, plA.id, plA.deposit_minor, `plb001-dup-${stamp}`],
  );
  ok(
    Boolean(dupPledgeChk.err) && /PLEDGE_NOT_PENDING/.test(dupPledgeChk.err),
    `PLB-001: checkout on already-paid pledge refused (${dupPledgeChk.err ?? 'ACCEPTED'})`,
  );

  // 1d. Withdrawn/lapsed pledge: webhook arrives AFTER withdrawal — pledge stays withdrawn, wallet credited, escrow untouched
  await as(B.uid);
  const plBId = (await one(`select join_pool($1, 200, $2, 'card', null, 'Standard') id`, [p1, B.addr])).id;
  const plB = await one(`select id, deposit_minor from pool_pledges where id = $1`, [plBId]);
  const chkB = (
    await one(
      `select create_payment_checkout($1, 'pools', 'pay_now', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
      [B.org, plBId, plB.deposit_minor, `plb001-wd-pn-${stamp}`],
    )
  ).r;

  await as(C.uid);
  const plCId = (await one(`select join_pool($1, 200, $2, 'card', null, 'Standard') id`, [p1, C.addr])).id;
  const plC = await one(`select id, deposit_minor from pool_pledges where id = $1`, [plCId]);
  const chkC = (
    await one(
      `select create_payment_checkout($1, 'pools', 'payment_protection', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
      [C.org, plCId, plC.deposit_minor, `plb001-wd-prot-${stamp}`],
    )
  ).r;

  await as(B.uid);
  await db.query(`select withdraw_pledge($1)`, [plBId]);
  await as(C.uid);
  await db.query(`select withdraw_pledge($1)`, [plCId]);
  await owner();

  const walBBefore = Number((await one(`select wallet_balance($1, 'USD') v`, [B.org])).v);
  const walCBefore = Number((await one(`select wallet_balance($1, 'USD') v`, [C.org])).v);
  const escrowBeforeLate = await escrowBal();

  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_plb_late_b')`,
    [`evt_plb1_late_b_${stamp}`, chkB.checkout_id, chkB.total_amount_cents],
  );
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_plb1_late_c')`,
    [`evt_plb1_late_c_${stamp}`, chkC.checkout_id, chkC.total_amount_cents],
  );
  await owner();

  const plBAfter = await one(`select status::text from pool_pledges where id = $1`, [plBId]);
  const plCAfter = await one(`select status::text from pool_pledges where id = $1`, [plCId]);
  const holdC = await one(`select count(*)::int n from escrow_holds where target_type = 'pool_pledge' and target_id = $1`, [plCId]);
  const walBAfter = Number((await one(`select wallet_balance($1, 'USD') v`, [B.org])).v);
  const walCAfter = Number((await one(`select wallet_balance($1, 'USD') v`, [C.org])).v);
  const escrowAfterLate = await escrowBal();

  ok(
    plBAfter.status === 'withdrawn' &&
      plCAfter.status === 'withdrawn' &&
      holdC.n === 0 &&
      walBAfter - walBBefore === Number(plB.deposit_minor) &&
      walCAfter - walCBefore === Number(plC.deposit_minor) &&
      escrowAfterLate === escrowBeforeLate,
    `PLB-001: late webhooks on withdrawn pledges leave them withdrawn (${plBAfter.status}/${plCAfter.status}), create 0 holds (${holdC.n}), credit wallets (+${walBAfter - walBBefore}/+${walCAfter - walCBefore}), escrow unchanged (${escrowAfterLate})`,
  );

  // 1e. Payment-protection pledge -> settle_pool does not drive escrow:pools negative
  const D = await mkOrg('D', await mkUser(`sec0a-plb-d-${stamp}@example.com`), 'FR');
  const escrowBeforeP1b = await escrowBal();
  await as(D.uid);
  const p1b = (
    await one(
      `select open_pool($1, 400, now() + interval '7 days', 100, $2, 200, 'wallet', 'Standard') id`,
      [prod.id, D.addr],
    )
  ).id;
  await as(B.uid);
  const plB2Res = await tryq(`select join_pool($1, 200, $2, 'card', null, 'Standard') id`, [p1b, B.addr]);
  if (plB2Res.err) {
    ok(false, `PLB-001: payment_protection settle_pool setup failed (${plB2Res.err})`);
  } else {
    const plB2Id = plB2Res.rows[0].id;
    const plB2 = await one(`select id, deposit_minor from pool_pledges where id = $1`, [plB2Id]);
    const chkB2 = (
      await one(
        `select create_payment_checkout($1, 'pools', 'payment_protection', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
        [B.org, plB2Id, plB2.deposit_minor, `plb001-prot-settle-${stamp}`],
      )
    ).r;
    await asService();
    await db.query(
      `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_plb_b2')`,
      [`evt_plb1_b2_${stamp}`, chkB2.checkout_id, chkB2.total_amount_cents],
    );
    await owner();
    await db.query(`select settle_pool($1)`, [p1b]);
    const escrowAfterSettle = await escrowBal();
    const holdProtBAfter = await holdProtBal(B.org);
    const p1OrderB = await one(`select paid_cents from orders where pool_pledge_id = $1`, [plB2Id]);
    ok(
      escrowAfterSettle === escrowBeforeP1b && holdProtBAfter === 0 && Number(p1OrderB.paid_cents) === Number(plB2.deposit_minor),
      `PLB-001: settling pool with payment_protection pledge keeps escrow:pools=${escrowAfterSettle} (expected ${escrowBeforeP1b}, not negative), hold_prot=${holdProtBAfter}, order paid=${p1OrderB.paid_cents}`,
    );
  }

  // ── PLB-002: fail_pool_and_refund_all refuses locked pools & never double-refunds protection pledges ──
  const E = await mkOrg('E', await mkUser(`sec0a-plb-e-${stamp}@example.com`), 'NL');
  const F = await mkOrg('F', await mkUser(`sec0a-plb-f-${stamp}@example.com`), 'DE');
  await as(E.uid);
  const pLocked = (
    await one(
      `select open_pool($1, 200, now() + interval '7 days', 100, $2, 100, 'wallet', 'Standard') id`,
      [prod.id, E.addr],
    )
  ).id;
  await as(F.uid);
  await db.query(`select join_pool($1, 100, $2, 'wallet', null, 'Standard')`, [pLocked, F.addr]);
  await owner();
  await db.query(`select settle_pool($1)`, [pLocked]);

  await as(fin, 'aal2');
  const failLocked = await tryq(`select fail_pool_and_refund_all($1, 'Attempt on locked pool') r`, [pLocked]);
  await owner();
  const pLockedStatus = await one(`select status::text from pools where id = $1`, [pLocked]);
  const pLockedOpenOrders = await one(`select count(*)::int n from orders where pool_id = $1 and status = 'balance_pending'`, [pLocked]);
  ok(
    Boolean(failLocked.err) && /INVALID_TRANSITION/.test(failLocked.err) && pLockedStatus.status === 'locked' && pLockedOpenOrders.n === 2,
    `PLB-002: fail_pool_and_refund_all on locked pool refused (${failLocked.err ?? 'SUCCEEDED'})`,
  );

  // Open pool with 1 wallet pledge + 1 aggregator payment_protection pledge -> fail_pool_and_refund_all refunds each ONCE
  const G = await mkOrg('G', await mkUser(`sec0a-plb-g-${stamp}@example.com`), 'GB');
  const H = await mkOrg('H', await mkUser(`sec0a-plb-h-${stamp}@example.com`), 'US');
  await as(G.uid);
  const p2 = (
    await one(
      `select open_pool($1, 500, now() + interval '7 days', 100, $2, 100, 'wallet', 'Standard') id`,
      [prod.id, G.addr],
    )
  ).id;
  await as(H.uid);
  const plP2HId = (await one(`select join_pool($1, 100, $2, 'card', null, 'Standard') id`, [p2, H.addr])).id;
  const plP2H = await one(`select id, deposit_minor from pool_pledges where id = $1`, [plP2HId]);
  const chkP2H = (
    await one(
      `select create_payment_checkout($1, 'pools', 'payment_protection', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
      [H.org, plP2HId, plP2H.deposit_minor, `plb002-prot-${stamp}`],
    )
  ).r;
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_plb2_h')`,
    [`evt_plb2_h_${stamp}`, chkP2H.checkout_id, chkP2H.total_amount_cents],
  );
  await owner();

  const plP2G = await one(`select deposit_minor from pool_pledges where pool_id = $1 and org_id = $2`, [p2, G.org]);
  const escrowBeforeP2 = await escrowBal();
  const walG2Before = Number((await one(`select wallet_balance($1, 'USD') v`, [G.org])).v);
  const walH2Before = Number((await one(`select wallet_balance($1, 'USD') v`, [H.org])).v);

  await as(fin, 'aal2');
  const failRes = (await one(`select fail_pool_and_refund_all($1, 'Closed under target') r`, [p2])).r;
  await owner();

  const walG2After = Number((await one(`select wallet_balance($1, 'USD') v`, [G.org])).v);
  const walH2After = Number((await one(`select wallet_balance($1, 'USD') v`, [H.org])).v);
  const escrowAfterP2 = await escrowBal();
  const holdProtHAfterP2 = await holdProtBal(H.org);

  ok(
    Number(failRes.refunded_pledges) === 1 &&
      Number(failRes.refunded_holds) === 1 &&
      walG2After - walG2Before === Number(plP2G.deposit_minor) &&
      walH2After - walH2Before === Number(plP2H.deposit_minor) &&
      escrowAfterP2 === escrowBeforeP2 - Number(plP2G.deposit_minor) &&
      holdProtHAfterP2 === 0,
    `PLB-002: fail_pool_and_refund_all refunds wallet (+${walG2After - walG2Before}) & protection hold (+${walH2After - walH2Before}) once each (pledges=${failRes.refunded_pledges}, holds=${failRes.refunded_holds}); escrow=${escrowAfterP2}, hold_prot=${holdProtHAfterP2}`,
  );

  // ── SOP-007: expire_pool refunds escrow_holds AND job_pools logs settle_pool errors without aborting other pools ──
  const I = await mkOrg('I', await mkUser(`sec0a-plb-i-${stamp}@example.com`), 'GB');
  const J = await mkOrg('J', await mkUser(`sec0a-plb-j-${stamp}@example.com`), 'DE');
  await as(I.uid);
  const p3 = (
    await one(
      `select open_pool($1, 500, now() + interval '4 days', 100, $2, 100, 'wallet', 'Standard') id`,
      [prod.id, I.addr],
    )
  ).id;
  await as(J.uid);
  const plP3JId = (await one(`select join_pool($1, 100, $2, 'card', null, 'Standard') id`, [p3, J.addr])).id;
  const plP3J = await one(`select id, deposit_minor from pool_pledges where id = $1`, [plP3JId]);
  const chkP3J = (
    await one(
      `select create_payment_checkout($1, 'pools', 'payment_protection', 'pool_pledge', $2, $3, 'USD', 'card', 'mock', false, $4) r`,
      [J.org, plP3JId, plP3J.deposit_minor, `sop007-prot-${stamp}`],
    )
  ).r;
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_sop7_j')`,
    [`evt_sop7_j_${stamp}`, chkP3J.checkout_id, chkP3J.total_amount_cents],
  );
  await owner();

  // Also create a failing-settlement open pool (filled_qty >= target_qty but actual paid < target)
  const pBadSettle = (
    await one(
      `insert into pools (code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed)
       values ($1, $2, $3, division_id_of('POOL'), 'open', 1000, 1000, 100, 20, now() + interval '5 days', 1000, 'USD', 10, true)
       returning id`,
      [`POOL-ERR-${stamp.slice(-5)}`, prod.id, prod.supplier_id],
    )
  ).id;
  await db.query(
    `insert into pool_pledges (pool_id, org_id, division_id, qty, deposit_minor, currency, pay_source, status, paid_at, is_seed)
     values ($1, $2, division_id_of('POOL'), 500, 50000, 'USD', 'wallet', 'paid', now(), true)`,
    [pBadSettle, C.org],
  );

  // Expire p3 deadline
  await db.query(`update pools set deadline_at = now() - interval '1 minute' where id = $1`, [p3]);
  const plP3I = await one(`select deposit_minor from pool_pledges where pool_id = $1 and org_id = $2`, [p3, I.org]);
  const escrowBeforeP3 = await escrowBal();
  const walI3Before = Number((await one(`select wallet_balance($1, 'USD') v`, [I.org])).v);
  const walJ3Before = Number((await one(`select wallet_balance($1, 'USD') v`, [J.org])).v);

  const jobRes = (await one(`select job_pools() r`)).r;
  const p3After = await one(`select status::text from pools where id = $1`, [p3]);
  const holdP3J = await one(`select status from escrow_holds where target_type = 'pool_pledge' and target_id = $1`, [plP3JId]);
  const walI3After = Number((await one(`select wallet_balance($1, 'USD') v`, [I.org])).v);
  const walJ3After = Number((await one(`select wallet_balance($1, 'USD') v`, [J.org])).v);
  const escrowAfterP3 = await escrowBal();
  const holdProtJAfterP3 = await holdProtBal(J.org);

  ok(
    p3After.status === 'expired' &&
      holdP3J?.status === 'refunded' &&
      walI3After - walI3Before === Number(plP3I.deposit_minor) &&
      walJ3After - walJ3Before === Number(plP3J.deposit_minor) &&
      escrowAfterP3 === escrowBeforeP3 - Number(plP3I.deposit_minor) &&
      holdProtJAfterP3 === 0,
    `SOP-007: expire_pool refunds both wallet (+${walI3After - walI3Before}) and escrow_hold (${holdP3J?.status}, +${walJ3After - walJ3Before}); escrow=${escrowAfterP3}, hold_prot=${holdProtJAfterP3}`,
  );

  const settleErrAudit = await one(
    `select count(*)::int n from audit_log where action = 'pool.settle_failed' and entity = 'pools' and entity_id = $1`,
    [pBadSettle],
  );
  const settleErrNotif = await one(
    `select count(*)::int n from staff_notifications where kind = 'pool.settle_failed' and ref_id = $1`,
    [pBadSettle],
  );
  ok(
    Number(jobRes.errors ?? 0) >= 1 && settleErrAudit.n >= 1 && settleErrNotif.n >= 1,
    `SOP-007: job_pools logs failing settle_pool (errors=${jobRes.errors}, audit=${settleErrAudit.n}, staff_notify=${settleErrNotif.n}) while still expiring other pools`,
  );

  const ledgerDiff = Number((await one(`select coalesce(sum(debit_cents - credit_cents), 0)::bigint d from ledger_entries`)).d);
  ok(ledgerDiff === 0, `Double-entry ledger balanced (diff = ${ledgerDiff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\nsec0a-plb-pools-payments: ${failed} check(s) failed` : '\nsec0a-plb-pools-payments: all checks passed');
process.exit(failed ? 1 : 0);

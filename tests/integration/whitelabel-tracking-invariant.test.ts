import fs from 'node:fs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { shipmentFromTask, toStoreTask } from '@/lib/connectors/runtime';
import { shopifyTrackingInfo } from '@/lib/connectors/shopify-tracking';

/**
 * WHITE-LABEL INVARIANT, asserted as ONE test because the failure mode is any single link regressing.
 * No carrier reaches a Shopify buyer only if, at the same time:
 *   1. trackingInfo.company = 'Other'  (carrier_tracking_names, fix 6: NOT NULL DEFAULT 'Other')
 *   2. trackingInfo.number  = our reference WS-… / SHP-… (migrations 281 + 319), never the carrier's number
 *   3. trackingInfo.url     = our /t/<token> page
 * End to end on STAGING inside a rolled-back transaction: warehouse-shipped, partner-shipped (DS14 / 319), and reship
 * (DS10 / 319) orders ship with 4PX/YunExpress numbers → database creates the store task → company lookup as runtime-server.ts
 * does → shipmentFromTask → shopifyTrackingInfo.
 */
const KNOWN_CARRIERS = /4px|yun\s?express|yuntrack|递四方|云途|dhl|fedex|ups|usps|aramex|china post|ems/i;
const ORIGIN = 'https://www.hostoctopus.com';
const MIG_319 = '20261101000319_store_tracking_branded_link.sql';

async function load319IfUnapplied(db: pg.Client) {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int n from public._migrations where name = $1`, [MIG_319]);
  if (!rows[0]?.n && fs.existsSync(`supabase/migrations/${MIG_319}`)) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG_319}`, 'utf8'));
  }
}

describe('white-label tracking invariant (Shopify)', () => {
  it('company Other + our WS reference + our /t/ link, all at once', async () => {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await db.connect();
    const q = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await db.query(s, p)).rows as T[];
    try {
      await db.query('begin');
      await load319IfUnapplied(db);
      // the column constraint that keeps link 1 safe for every future row
      const [col] = await q<{ is_nullable: string; column_default: string | null }>(
        `select is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='carrier_tracking_names' and column_name='company_name'`);
      expect(col).toMatchObject({ is_nullable: 'NO' });
      expect(col.column_default).toMatch(/'Other'/);

      const [{ org }] = await q<{ org: string }>(`select id org from organizations limit 1`);
      const [{ so }] = await q<{ so: string }>(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method)
        values ($1, 'shopify', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard') returning id so`, [org]);
      for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
      await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`); // rolled back
      const [{ acc }] = await q<{ acc: string }>(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('SZ-01', '4px', 'INV', 'sandbox') returning id acc`);
      const [{ svc }] = await q<{ svc: string }>(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, 'SZ-01', 'INV', 'INV') returning id svc`, [acc]);
      const token = 'ab12'.repeat(8);
      const [{ wo }] = await q<{ wo: string }>(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, tracking_token)
        values ('SZ-01', 'dropship', $1, 'Buyer', '{"a":1}', 'AE', 'labelled', $2) returning id wo`, [so, token]);
      for (let i = 1; i <= 2; i++) {
        const [{ par }] = await q<{ par: string }>(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'SZ-01', $2) returning id par`, [wo, i]);
        await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
          values ($1, $2, 'SZ-01', $3, $4, '4px', 'INV', 'INV', $5, 'x.pdf', false, 'handed_over', now(), now())`, [wo, par, acc, svc, `4PX30001234${i}CN`]);
      }
      await db.query(`alter table public.wh_parcels enable trigger user`);
      await db.query(`alter table public.wh_shipments enable trigger user`);
      await db.query(`alter table public.wh_orders enable trigger trg_c1_wh_order_shipped`);
      await q(`update wh_orders set status='shipped', shipped_at=now() where id=$1`, [wo]);
      await db.query(`alter table public.wh_orders enable trigger user`);

      const [task] = await q<{ id: string; action: string; detail: Record<string, unknown>; attempts: number; store_order_id: string; org_id: string; channel: string }>(
        `select id, action, detail, attempts, store_order_id, org_id, channel from dropship_channel_tasks where store_order_id=$1 and action='send_tracking'`, [so]);
      expect(task, 'the shipped trigger must create a send_tracking task').toBeTruthy();
      // company lookup exactly as lib/connectors/runtime-server.ts trackingCompany()
      const carrier = String(task.detail.carrier ?? '');
      const [name] = await q<{ company_name: string | null }>(`select company_name from carrier_tracking_names where carrier=$1 and platform='shopify'`, [carrier]);
      const company = name?.company_name || 'Other';

      const shipment = shipmentFromTask(toStoreTask({ ...task, action: 'send_tracking' as const, store_connection_id: 'x', external_order_id: '1', external_order_name: '#1001', order_number: 'DSO-1' }), company, ORIGIN);
      const info = shopifyTrackingInfo(shipment);

      // ── the three links, together ──
      expect(info.company).toBe('Other');
      expect(info.numbers.length).toBe(2);
      for (const n of info.numbers) expect(n).toMatch(/^WS-\d{6,}$/);
      expect(info.url).toBe(`${ORIGIN}/t/${token}`);
      // and nothing in the whole block names a carrier
      expect(JSON.stringify(info)).not.toMatch(KNOWN_CARRIERS);
    } finally {
      await db.query('rollback');
      await db.end();
    }
  });

  it('partner-shipped (DS14) and reship (DS10): company Other + our SHP-/WS- reference + our /t/ link, all at once', async () => {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await db.connect();
    const q = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await db.query(s, p)).rows as T[];
    const seqNames = ['seq_store_order', 'seq_shipment', 'seq_dropship_case', 'seq_wh_order', 'seq_wh_shipment', 'seq_ds_model_no', 'seq_supplier_code', 'seq_ticket', 'audit_log_id_seq', 'dropship_order_events_seq_seq'];
    const seqs: { name: string; last_value: string; is_called: boolean }[] = [];
    for (const name of seqNames) {
      const [r] = await q<{ last_value: string; is_called: boolean }>(`select last_value, is_called from public.${name}`);
      seqs.push({ name, ...r });
    }
    try {
      await db.query('begin');
      await load319IfUnapplied(db);
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const [{ org }] = await q<{ org: string }>(`select id org from organizations limit 1`);
      const [{ uid: supUid }] = await q<{ uid: string }>(
        `insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id uid`,
        [`inv-sup-${stamp}@test.local`],
      );
      await q(`insert into profiles(id, full_name, email) values ($1, 'INV Sup', $2) on conflict (id) do nothing`, [supUid, `inv-sup-${stamp}@test.local`]);
      await q(`insert into user_roles(user_id, role_code) values ($1, 'supplier')`, [supUid]);
      const [{ sid }] = await q<{ sid: string }>(`insert into suppliers(legal_name, country, verified, user_id) values ($1, 'CN', true, $2) returning id sid`, [`INV Sup ${stamp}`, supUid]);
      await q(`insert into supplier_switches(supplier_id, portal_login) values ($1, true) on conflict (supplier_id) do update set portal_login = true`, [sid]);
      const [{ pid }] = await q<{ pid: string }>(`select id pid from products order by created_at limit 1`);
      const [{ spid }] = await q<{ spid: string }>(`insert into supplier_products(supplier_id, product_id, supplier_model, stock_qty) values ($1, $2, $3, 5) returning id spid`, [sid, pid, `INV-${stamp}`]);
      const [{ dpid }] = await q<{ dpid: string }>(`insert into dropship_products(title, description, category, weight_g, source_type, origin_country, status, is_test) values ($1, 'inv', 'Pets', 300, 'partner_supplier', 'CN', 'active', true) returning id dpid`, [`INV DS ${stamp}`]);
      const [{ vid, item_id, model_no }] = await q<{ vid: string; item_id: string; model_no: string }>(
        `insert into dropship_variants(product_id, options, cost_cents, supplier_product_id) values ($1, '{}'::jsonb, 0, $2) returning id vid, item_id, model_no`, [dpid, spid]);
      const [{ so }] = await q<{ so: string }>(
        `insert into store_orders(org_id, channel, external_order_id, external_order_name, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, payment_state, staff_stage)
         values ($1, 'shopify', $2, '#INV-1', 'Buyer', '{"line1":"1 St","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', 'standard', 'paid', 'paid_to_assign') returning id so`,
        [org, `INV-${stamp}`]);
      await q(`insert into store_order_items(store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, declared_usd_cents)
        values ($1, $2, $3, $4, $5, 'INV Item', 'extended_catalog', 1, 1000, 1000, 1000)`, [so, dpid, vid, item_id, model_no]);
      await q(`insert into dropship_partner_orders(store_order_id, supplier_id, slip_at) values ($1, $2, now())`, [so, sid]);
      const [{ po }] = await q<{ po: string }>(`select id po from dropship_partner_orders where store_order_id = $1`, [so]);

      await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: supUid, role: 'authenticated', aal: 'aal1' })]);
      await db.query('set local role authenticated');
      await q(`select public.ds_sup_order_ship($1, '4px', null, '4PX3000999911CN')`, [po]);
      await db.query('reset role');
      await q(`select set_config('request.jwt.claims', '', true)`);

      const [task] = await q<{ id: string; action: string; detail: Record<string, unknown>; attempts: number; store_order_id: string; org_id: string; channel: string }>(
        `select id, action, detail, attempts, store_order_id, org_id, channel from dropship_channel_tasks where store_order_id=$1 and action='update_tracking'`, [so]);
      expect(task).toBeTruthy();
      const [name] = await q<{ company_name: string | null }>(`select company_name from carrier_tracking_names where carrier=$1 and platform='shopify'`, [String(task.detail.carrier ?? '')]);
      const company = name?.company_name || 'Other';
      const shipment = shipmentFromTask(toStoreTask({ ...task, action: 'update_tracking' as const, store_connection_id: 'x', external_order_id: '1', external_order_name: '#INV-1', order_number: 'DSO-INV' }), company, ORIGIN);
      const info = shopifyTrackingInfo(shipment);

      expect(info.company).toBe('Other');
      expect(info.numbers.length).toBe(1);
      expect(info.numbers[0]).toMatch(/^SHP-\d+$/);
      expect(info.url).toBe(`${ORIGIN}/t/${String(task.detail.tracking_token)}`);
      expect(JSON.stringify(info)).not.toMatch(KNOWN_CARRIERS);

      // Reship (DS10): when the reship warehouse order ships, c1_wh_order_shipped updates original Shopify store order
      const [{ so2 }] = await q<{ so2: string }>(
        `insert into store_orders(org_id, channel, external_order_id, external_order_name, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, payment_state, staff_stage)
         values ($1, 'shopify', $2, '#INV-2', 'Buyer', '{"line1":"1 St","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', 'standard', 'paid', 'handed_over') returning id so2`,
        [org, `INV2-${stamp}`]);
      const [{ id: fvId, product_id: fpId, item_id: fiId, model_no: fmNo }] = await q<{ id: string; product_id: string; item_id: string; model_no: string }>(
        `select v.id, v.product_id, v.item_id, v.model_no from dropship_variants v join dropship_products p on p.id = v.product_id where p.status = 'active' and p.fulfilment_type = 'fast_ship' limit 1`,
      );
      await q(`insert into store_order_items(store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, declared_usd_cents)
        values ($1, $2, $3, $4, $5, 'INV Fast', 'fast_ship', 1, 1000, 1000, 1000)`, [so2, fpId, fvId, fiId, fmNo]);
      const [{ caseId }] = await q<{ caseId: string }>(
        `insert into dropship_cases(store_order_id, org_id, kind, merchant_choice, description) values ($1, $2, 'lost', 'reship', 'Lost parcel test') returning id "caseId"`,
        [so2, org],
      );
      const [{ reshipSo }] = await q<{ reshipSo: string }>(`select public.ds10_reship_create($1, null) "reshipSo"`, [caseId]);
      const [{ woId }] = await q<{ woId: string }>(`select id "woId" from wh_orders where store_order_id = $1`, [reshipSo]);
      for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
      await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`);
      const [{ acc }] = await q<{ acc: string }>(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('FS-01', '4px', $1, 'sandbox') returning id acc`, [`INVR-${stamp}`]);
      const [{ svc }] = await q<{ svc: string }>(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, 'FS-01', 'INVR', 'INVR') returning id svc`, [acc]);
      const reshipTok = 'cd34'.repeat(8);
      await q(`update wh_orders set status='labelled', tracking_token=$2 where id=$1`, [woId, reshipTok]);
      const [{ par }] = await q<{ par: string }>(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'FS-01', 1) returning id par`, [woId]);
      await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
        values ($1, $2, 'FS-01', $3, $4, '4px', 'INVR', 'INVR', '4PX3000777888CN', 'r.pdf', false, 'handed_over', now(), now())`, [woId, par, acc, svc]);
      await db.query(`alter table public.wh_parcels enable trigger user`);
      await db.query(`alter table public.wh_shipments enable trigger user`);
      await db.query(`alter table public.wh_orders enable trigger trg_c1_wh_order_shipped`);
      await q(`update wh_orders set status='shipped', shipped_at=now() where id=$1`, [woId]);
      await db.query(`alter table public.wh_orders enable trigger user`);

      const [rTask] = await q<{ id: string; action: string; detail: Record<string, unknown>; attempts: number; store_order_id: string; org_id: string; channel: string }>(
        `select id, action, detail, attempts, store_order_id, org_id, channel from dropship_channel_tasks where store_order_id=$1 and action='update_tracking'`, [so2]);
      expect(rTask).toBeTruthy();
      const [rName] = await q<{ company_name: string | null }>(`select company_name from carrier_tracking_names where carrier=$1 and platform='shopify'`, [String(rTask.detail.carrier ?? '')]);
      const rShipment = shipmentFromTask(toStoreTask({ ...rTask, action: 'update_tracking' as const, store_connection_id: 'x', external_order_id: '2', external_order_name: '#INV-2', order_number: 'DSO-INV2' }), rName?.company_name || 'Other', ORIGIN);
      const rInfo = shopifyTrackingInfo(rShipment);

      expect(rInfo.company).toBe('Other');
      expect(rInfo.numbers.length).toBe(1);
      expect(rInfo.numbers[0]).toMatch(/^WS-\d{6,}$/);
      expect(rInfo.url).toBe(`${ORIGIN}/t/${reshipTok}`);
      expect(JSON.stringify(rInfo)).not.toMatch(KNOWN_CARRIERS);
    } finally {
      await db.query('rollback');
      for (const s of seqs) {
        await db.query(`select setval($1, $2, $3)`, [`public.${s.name}`, s.last_value, s.is_called]);
      }
      await db.end();
    }
  });
});

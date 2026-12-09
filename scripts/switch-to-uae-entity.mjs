#!/usr/bin/env node
/**
 * Idempotent data switch to Sanford Middle East DWC LLC (UAE entity + ADCB USD bank account + About/company sync).
 *
 * Safety:
 *   Requires EXACTLY ONE environment flag: --staging or --live.
 *   Never modifies production unless --live is passed AND .env.live validates via scripts/lib-staging-guard.mjs.
 *   Captures a complete before-state JSON snapshot in backups/ and writes an audit_log entry.
 *   Does NOT delete existing legal_entities (keeps SZ-OCTOPUS active non-default) or historical bank rows (sets active=false).
 *
 * Usage:
 *   node scripts/switch-to-uae-entity.mjs --staging [--dry-run]
 *   node scripts/switch-to-uae-entity.mjs --live [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const UAE_ENTITY = {
  id: '00000000-0000-0000-0000-000000000002',
  code: 'AE-SANFORD',
  legal_name: 'Sanford Middle East DWC LLC',
  legal_name_ar: 'سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م',
  registration_no: 'Licence 1156, Dubai Aviation City Corporation',
  tax_id: '100074493600003',
  address: 'Plot DLC-CL-2-WF, Plot: WF 1 & 2, Dubai Logistics District, Dubai Aviation City, 90196, Dubai, UAE',
  registered_in: 'Dubai, UAE',
  phone: '+971 52 195 2552',
  logo_key: 'octopus-b2b',
  default_currency: 'USD',
  active_from: '2026-11-29T00:00:00Z',
  brand: 'Octopus B2B',
};

export const SZ_ENTITY_ID = '00000000-0000-0000-0000-000000000001';

export const UAE_BANK = {
  legal_entity_id: UAE_ENTITY.id,
  currency: 'USD',
  bank_name: 'Abu Dhabi Commercial Bank',
  account_holder: 'SANFORD MIDDLE EAST DWC LLC',
  account_number: '12187623920002',
  swift: 'ADCBAEAAXXX',
  routing_code: 'IBAN AE920030012187623920002',
  bank_address: '261 Khaled Bin Waleed Street, Dubai, UAE',
  intermediary: null,
  notes:
    'Account title: SANFORD MIDDLE EAST DWC LLC · Branch: 261 Khaled Bin Waleed Street · IBAN: AE920030012187623920002 · Use your invoice or wallet reference.',
  active: true,
};

const SHENZHEN_NAME_RE = /Shenzhen Octopus Trading Co\.?,?\s*Ltd\.?/gi;

export function rewriteAboutBody(body) {
  let out = String(body ?? '');
  if (!out.trim()) {
    return (
      'Octopus B2B is a global wholesale marketplace for industrial supplies operated by ' +
      `${UAE_ENTITY.legal_name} (${UAE_ENTITY.registration_no}). ` +
      'Octopus is the seller on every order: invoices, payments and claims all run through Octopus.'
    );
  }
  if (SHENZHEN_NAME_RE.test(out)) {
    out = out.replace(SHENZHEN_NAME_RE, UAE_ENTITY.legal_name);
  }
  // The tax registration number is deliberately not written into public website copy any more:
  // Octopus charges no VAT, and the number belongs on the legal_entities record, not on the About page.
  if (out.includes(UAE_ENTITY.legal_name) && !out.includes(UAE_ENTITY.registration_no)) {
    out = out.replace(
      UAE_ENTITY.legal_name,
      `${UAE_ENTITY.legal_name} (${UAE_ENTITY.registration_no})`,
    );
  }
  return out;
}

export function replaceEntityCopy(text) {
  return String(text ?? '').replace(SHENZHEN_NAME_RE, UAE_ENTITY.legal_name);
}

async function readBeforeSnapshot(db) {
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  return {
    captured_at: new Date().toISOString(),
    legal_entities: await q(`select * from public.legal_entities order by created_at asc, id asc`),
    company_bank_accounts: await q(`select * from public.company_bank_accounts order by currency asc, created_at asc, id asc`),
    company_profile: (await q(`select * from public.company_profile where id = 1`))[0] ?? null,
    payment_provider_settings: await q(`select * from public.payment_provider_settings order by priority asc, provider asc`),
    site_settings: await q(`select key, value from public.site_settings where key in ('app_environment', 'legal_entity.switch_schedule') order by key`),
    pages_about: (await q(`select id, slug, title, body, status, published_at, updated_at from public.pages where slug = 'about'`))[0] ?? null,
    legal_pages_with_shenzhen: await q(`select id, slug, title, body from public.pages where body ~* 'Shenzhen Octopus Trading' order by slug`),
    content_blocks_with_shenzhen: await q(`select key, value from public.content_blocks where value ~* 'Shenzhen Octopus Trading' order by key`),
    email_templates_with_shenzhen: await q(`select code, subject, body from public.email_templates where subject ~* 'Shenzhen Octopus Trading' or body ~* 'Shenzhen Octopus Trading' order by code`),
  };
}

/**
 * Applies the UAE entity switch idempotently inside the caller's transaction (or starts one when `manageTx` is true).
 * Returns `{ alreadySwitched, before, after, snapshotFile }`.
 */
export async function applyUaeEntitySwitch(db, { env = 'staging', dryRun = false, snapshotDir = 'backups', writeSnapshot = true, manageTx = true } = {}) {
  const colCheck = await db.query(`
    select count(*)::int as n
      from information_schema.columns
     where table_schema = 'public'
       and ((table_name = 'legal_entities' and column_name in ('legal_name_ar', 'phone'))
         or (table_name = 'company_profile' and column_name = 'legal_name_ar'))`);
  if (Number(colCheck.rows[0]?.n ?? 0) < 3) {
    throw new Error('Migration 20261101000272_uae_entity_vat.sql must be applied before running the entity switch.');
  }

  const before = await readBeforeSnapshot(db);
  const alreadySwitched = Boolean(
    before.legal_entities.find((e) => e.id === UAE_ENTITY.id && e.is_default === true && e.status === 'active') &&
      before.company_bank_accounts.find(
        (b) => b.currency === 'USD' && b.active === true && b.account_number === UAE_BANK.account_number && b.legal_entity_id === UAE_ENTITY.id,
      ) &&
      before.company_bank_accounts.filter((b) => b.currency === 'USD' && b.active === true).length === 1 &&
      before.company_profile?.legal_name === UAE_ENTITY.legal_name &&
      before.company_profile?.tax_id === UAE_ENTITY.tax_id,
  );

  let snapshotFile = null;
  if (writeSnapshot) {
    fs.mkdirSync(snapshotDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    snapshotFile = path.join(snapshotDir, `uae-entity-switch-before-${env}-${ts}.json`);
    fs.writeFileSync(snapshotFile, JSON.stringify({ env, dryRun, ...before }, null, 2));
  }

  if (manageTx) await db.query('begin');
  try {
    // 1. Mark all other legal entities non-default (never delete SZ-OCTOPUS; it stays active as exporter of record)
    await db.query(`update public.legal_entities set is_default = false, updated_at = now() where id <> $1 and is_default`, [UAE_ENTITY.id]);

    // 2. Upsert UAE legal entity (Sanford Middle East DWC LLC) as active default
    const conflictByCode = (await db.query(`select id from public.legal_entities where code = $1 and id <> $2`, [UAE_ENTITY.code, UAE_ENTITY.id])).rows[0];
    if (conflictByCode) {
      throw new Error(`Legal entity code ${UAE_ENTITY.code} already exists under unexpected id ${conflictByCode.id}`);
    }
    await db.query(
      `insert into public.legal_entities (
         id, code, legal_name, legal_name_ar, legal_name_cn, registration_no, tax_id,
         address, address_cn, registered_in, phone, logo_key, default_currency,
         active_from, is_default, status, updated_at
       )
       values ($1, $2, $3, $4, null, $5, $6, $7, null, $8, $9, $10, $11, $12::timestamptz, true, 'active', now())
       on conflict (id) do update set
         code = excluded.code,
         legal_name = excluded.legal_name,
         legal_name_ar = excluded.legal_name_ar,
         legal_name_cn = null,
         registration_no = excluded.registration_no,
         tax_id = excluded.tax_id,
         address = excluded.address,
         address_cn = null,
         registered_in = excluded.registered_in,
         phone = excluded.phone,
         logo_key = excluded.logo_key,
         default_currency = excluded.default_currency,
         active_from = least(public.legal_entities.active_from, excluded.active_from),
         is_default = true,
         status = 'active',
         updated_at = now()`,
      [
        UAE_ENTITY.id,
        UAE_ENTITY.code,
        UAE_ENTITY.legal_name,
        UAE_ENTITY.legal_name_ar,
        UAE_ENTITY.registration_no,
        UAE_ENTITY.tax_id,
        UAE_ENTITY.address,
        UAE_ENTITY.registered_in,
        UAE_ENTITY.phone,
        UAE_ENTITY.logo_key,
        UAE_ENTITY.default_currency,
        UAE_ENTITY.active_from,
      ],
    );

    // 3. Clear any scheduled switch override so current_legal_entity_id() resolves to AE-SANFORD cleanly
    await db.query(
      `insert into public.site_settings (key, value, description)
       values ('legal_entity.switch_schedule', 'null'::jsonb, 'Optional scheduled switch of the default issuing legal entity.')
       on conflict (key) do update set value = 'null'::jsonb, updated_at = now()`,
    );

    // 4. Point payment aggregators previously linked to SZ-OCTOPUS to the new default UAE entity
    await db.query(
      `update public.payment_provider_settings
          set legal_entity_id = $1, updated_at = now()
        where legal_entity_id = $2`,
      [UAE_ENTITY.id, SZ_ENTITY_ID],
    );

    // 5. Deactivate ALL old USD bank accounts (keep rows for history; NEVER delete) and ensure ADCB is the sole active USD account
    const deactivated = await db.query(
      `update public.company_bank_accounts
          set active = false, updated_at = now()
        where currency = 'USD'
          and active
          and account_number <> $1
        returning id, bank_name, account_number`,
      [UAE_BANK.account_number],
    );

    const existingAdcb = (
      await db.query(`select id from public.company_bank_accounts where currency = 'USD' and account_number = $1 order by created_at asc limit 1`, [UAE_BANK.account_number])
    ).rows[0];
    let adcbId;
    if (existingAdcb) {
      await db.query(
        `update public.company_bank_accounts
            set bank_name = $2, account_holder = $3, swift = $4, routing_code = $5,
                bank_address = $6, intermediary = $7, notes = $8, active = true,
                legal_entity_id = $9, updated_at = now()
          where id = $1`,
        [
          existingAdcb.id,
          UAE_BANK.bank_name,
          UAE_BANK.account_holder,
          UAE_BANK.swift,
          UAE_BANK.routing_code,
          UAE_BANK.bank_address,
          UAE_BANK.intermediary,
          UAE_BANK.notes,
          UAE_BANK.legal_entity_id,
        ],
      );
      adcbId = existingAdcb.id;
    } else {
      const ins = await db.query(
        `insert into public.company_bank_accounts (
           currency, bank_name, account_holder, account_number, swift, routing_code,
           bank_address, intermediary, notes, active, legal_entity_id
         )
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10)
         returning id`,
        [
          UAE_BANK.currency,
          UAE_BANK.bank_name,
          UAE_BANK.account_holder,
          UAE_BANK.account_number,
          UAE_BANK.swift,
          UAE_BANK.routing_code,
          UAE_BANK.bank_address,
          UAE_BANK.intermediary,
          UAE_BANK.notes,
          UAE_BANK.legal_entity_id,
        ],
      );
      adcbId = ins.rows[0].id;
    }

    // 6. Upsert company_profile id = 1 cleanly (remove Shenzhen CN legal name / CN address)
    await db.query(
      `insert into public.company_profile (
         id, legal_name, legal_name_ar, legal_name_cn, registration_no, tax_id,
         address, address_cn, registered_in, phone, brand, updated_at
       )
       values (1, $1, $2, null, $3, $4, $5, null, $6, $7, $8, now())
       on conflict (id) do update set
         legal_name = excluded.legal_name,
         legal_name_ar = excluded.legal_name_ar,
         legal_name_cn = null,
         registration_no = excluded.registration_no,
         tax_id = excluded.tax_id,
         address = excluded.address,
         address_cn = null,
         registered_in = excluded.registered_in,
         phone = excluded.phone,
         brand = coalesce(nullif(btrim(public.company_profile.brand), ''), excluded.brand),
         updated_at = now()`,
      [
        UAE_ENTITY.legal_name,
        UAE_ENTITY.legal_name_ar,
        UAE_ENTITY.registration_no,
        UAE_ENTITY.tax_id,
        UAE_ENTITY.address,
        UAE_ENTITY.registered_in,
        UAE_ENTITY.phone,
        UAE_ENTITY.brand,
      ],
    );

    // 7. Update pages.about + any pages/content_blocks/email_templates still referencing Shenzhen Octopus Trading
    const updatedPages = [];
    if (before.pages_about) {
      const nextBody = rewriteAboutBody(before.pages_about.body);
      if (nextBody !== before.pages_about.body) {
        await db.query(`update public.pages set body = $2, updated_at = now() where id = $1`, [before.pages_about.id, nextBody]);
        updatedPages.push('about');
      }
    } else {
      await db.query(
        `insert into public.pages (slug, title, body, status, is_legal, published_at)
         values ('about', 'About Octopus B2B', $1, 'published', false, now())
         on conflict (slug) do update set body = excluded.body, updated_at = now()`,
        [rewriteAboutBody('')],
      );
      updatedPages.push('about');
    }

    for (const pgRow of before.legal_pages_with_shenzhen) {
      if (pgRow.slug === 'about') continue;
      const nextBody = replaceEntityCopy(pgRow.body);
      if (nextBody !== pgRow.body) {
        await db.query(`update public.pages set body = $2, updated_at = now() where id = $1`, [pgRow.id, nextBody]);
        updatedPages.push(pgRow.slug);
      }
    }

    const updatedBlocks = [];
    for (const blk of before.content_blocks_with_shenzhen) {
      const nextVal = replaceEntityCopy(blk.value);
      if (nextVal !== blk.value) {
        await db.query(`update public.content_blocks set value = $2, updated_at = now() where key = $1`, [blk.key, nextVal]);
        updatedBlocks.push(blk.key);
      }
    }

    const updatedTemplates = [];
    for (const tpl of before.email_templates_with_shenzhen) {
      const nextSub = replaceEntityCopy(tpl.subject);
      const nextBody = replaceEntityCopy(tpl.body);
      if (nextSub !== tpl.subject || nextBody !== tpl.body) {
        await db.query(`update public.email_templates set subject = $2, body = $3, updated_at = now() where code = $1`, [tpl.code, nextSub, nextBody]);
        updatedTemplates.push(tpl.code);
      }
    }

    const after = await readBeforeSnapshot(db);

    // 8. Write audit_log row
    await db.query(
      `insert into public.audit_log (actor_kind, action, entity, entity_id, before, after, details)
       values ('system', 'legal_entity.switched_to_uae', 'legal_entities', $1, $2::jsonb, $3::jsonb, $4::jsonb)`,
      [
        UAE_ENTITY.id,
        JSON.stringify({
          default_entity: before.legal_entities.find((e) => e.is_default)?.code ?? null,
          active_usd_banks: before.company_bank_accounts.filter((b) => b.currency === 'USD' && b.active).map((b) => ({ id: b.id, bank_name: b.bank_name, account_number: b.account_number })),
          company_profile_legal_name: before.company_profile?.legal_name ?? null,
        }),
        JSON.stringify({
          default_entity: UAE_ENTITY.code,
          adcb_bank_id: adcbId,
          company_profile_legal_name: UAE_ENTITY.legal_name,
          trn: UAE_ENTITY.tax_id,
        }),
        JSON.stringify({
          env,
          dry_run: dryRun,
          already_switched: alreadySwitched,
          snapshot_file: snapshotFile,
          deactivated_usd_bank_ids: deactivated.rows.map((r) => r.id),
          updated_pages: updatedPages,
          updated_blocks: updatedBlocks,
          updated_email_templates: updatedTemplates,
        }),
      ],
    );

    if (manageTx) {
      await db.query(dryRun ? 'rollback' : 'commit');
    }
    return { alreadySwitched, before, after, snapshotFile, adcbId, deactivatedUsdBanks: deactivated.rows, updatedPages, updatedBlocks, updatedTemplates };
  } catch (e) {
    if (manageTx) await db.query('rollback').catch(() => {});
    throw e;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const useStaging = argv.includes('--staging');
  const useLive = argv.includes('--live');
  const dryRun = argv.includes('--dry-run');

  if (useStaging === useLive) {
    console.error('✘ refused: pass exactly one of --staging or --live (optional: --dry-run).');
    process.exit(1);
  }

  const guard = await import('./lib-staging-guard.mjs');
  const pg = (await import('pg')).default;
  if (useStaging) {
    guard.loadStagingEnvOrExit();
  } else {
    guard.loadLiveEnvOrExit(argv);
  }

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    if (useStaging) {
      await guard.assertStagingDatabase(db);
    } else {
      await guard.assertLiveDatabase(db);
    }

    const res = await applyUaeEntitySwitch(db, {
      env: useStaging ? 'staging' : 'production',
      dryRun,
      snapshotDir: 'backups',
      writeSnapshot: true,
      manageTx: true,
    });

    console.log(
      `${dryRun ? '[DRY RUN — ROLLED BACK] ' : ''}✔ Switched issuing legal entity to ${UAE_ENTITY.legal_name} (${UAE_ENTITY.code}, TRN ${UAE_ENTITY.tax_id})`,
    );
    console.log(`  Snapshot saved: ${res.snapshotFile}`);
    console.log(`  ADCB USD bank account active: ${res.adcbId} (deactivated ${res.deactivatedUsdBanks.length} legacy USD row(s))`);
    console.log(`  Updated pages: ${res.updatedPages.join(', ') || 'none needed'}`);
    console.log(`  Updated content blocks: ${res.updatedBlocks.join(', ') || 'none needed'}`);
    console.log(`  Idempotent replay? ${res.alreadySwitched ? 'yes (already switched)' : 'initial switch applied'}`);
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error('✘ switch-to-uae-entity failed:', e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

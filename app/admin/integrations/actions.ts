'use server';
import { revalidatePath } from 'next/cache';
import { getAiAdapter } from '@/lib/adapters/ai';
import { logIntegration } from '@/lib/adapters/traced';
import { CarrierError, credentialsPresent, getCarrierAdapter } from '@/lib/carriers';
import { AfterShipAdapter } from '@/lib/integrations/aftership';
import { aftershipCredentials, aftershipPrefix } from '@/lib/integrations/aftership/credentials';
import { checkDropshipReadiness } from '@/lib/integrations/dropship';
import { guard, fail, ok, type Result } from '@/components/admin/server';

const MODES = ['sandbox', 'live', 'off'] as const;

export async function setIntegrationMode(code: string, mode: string): Promise<Result> {
  const g = await guard('integrations', 'edit');
  if ('error' in g) return g.error;
  if (!(MODES as readonly string[]).includes(mode)) return fail('Invalid mode');
  const { data, error } = await g.sb.from('integrations').update({ mode, updated_at: new Date().toISOString() }).eq('code', code).select('code');
  if (error) return fail(error);
  if (!data?.length) return fail('FORBIDDEN');
  revalidatePath('/admin/integrations');
  return ok(`Mode set to ${mode}`);
}

export async function saveIntegrationMode(_prev: Result | null, fd: FormData): Promise<Result> {
  return setIntegrationMode(String(fd.get('code') ?? ''), String(fd.get('mode') ?? ''));
}

/** Test connection through the adapter (secrets stay in env / Vault — never returned to the browser). */
export async function testConnection(code: string): Promise<Result> {
  const g = await guard('integrations', 'edit');
  if ('error' in g) return g.error;
  let okFlag = false;
  let summary: string;
  try {
    if (code === 'ai') {
      const ai = getAiAdapter();
      const r = await ai.seoFix({ title: 'Stainless steel hex bolts M10 x 40 mm A2-70', category: 'Fasteners', moq: 1000, unit: 'pcs' });
      okFlag = !!r.seo_title;
      summary = `AI adapter mode: ${ai.mode}${ai.mode === 'mock' ? ' (OPENAI_API_KEY not set — mock output)' : ''}. Sample SEO title: “${r.seo_title}”`;
    } else if (code === 'yunexpress') {
      // The path the product uses: the ACTIVE YunExpress accounts on Shipping › Carriers (wh_carrier_accounts) through the
      // Warehouse OS adapter (lib/carriers/yunexpress.ts) — not the legacy B2B adapter, whose price trial only reads our own
      // rate cards and never contacts YunExpress. Each account's own mode is reported (integrations.mode is not used here).
      // Credentials are resolved server-side by the env-var NAME the account stores (rule 2); every call is logged (rule 4).
      // validateCredentials() is a product-list read: it creates nothing and bills nothing.
      const { data: accounts, error: accErr } = await g.sb.from('wh_carrier_accounts')
        .select('id, name, mode, credential_env, warehouse_code').eq('carrier', 'yunexpress').eq('active', true).order('name');
      if (accErr) return fail(accErr);
      if (!accounts?.length) {
        // Nothing to test is "not configured", not a fault: nothing is recorded, so no error status is written for it.
        return fail('No active YunExpress carrier account. Add one on Shipping › Carriers (a warehouse admin sets its mode and credentials setting name there).');
      }
      const lines: string[] = [];
      okFlag = true;
      for (const a of accounts) {
        const mode = a.mode === 'live' ? 'live' : 'sandbox';
        const label = `${a.name} (${a.warehouse_code}, ${mode === 'live' ? 'LIVE — billable account' : 'sandbox account'})`;
        const ref = { carrier: 'yunexpress' as const, mode: mode as 'live' | 'sandbox', credentialEnv: a.credential_env };
        if (!credentialsPresent(ref)) {
          okFlag = false;
          lines.push(`${label}: credentials are not set on the server (${a.credential_env ?? '(no setting name)'}_APP_ID / _APP_SECRET).`);
          continue;
        }
        let r: { ok: boolean; message: string };
        try {
          r = await getCarrierAdapter(ref, {
            onCall: (c) => logIntegration({
              code: 'yunexpress', direction: 'out', endpoint: c.endpoint, status: c.status, durationMs: c.durationMs,
              summary: `YunExpress ${c.endpoint} → ${c.status} (test connection, ${a.name}, ${mode})${c.outcome ? ` · ${c.outcome}` : ''}`,
            }),
          }).validateCredentials();
        } catch (e) {
          r = { ok: false, message: e instanceof CarrierError ? e.message : 'YunExpress could not be checked.' };
        }
        if (!r.ok) okFlag = false;
        lines.push(`${label}: ${r.message}`);
      }
      summary = lines.join(' ');
    } else if (code === 'aftership') {
      // Same wiring as syncAfterShip(): mode gate first (AfterShip has no sandbox host and the adapter refuses non-live),
      // credentials resolved here by env-var name (rule 2), every call logged (rule 4). validateCredentials() is a
      // GET /trackings?limit=1 list read — it never creates (and so never bills) a tracking.
      const { data: integ } = await g.sb.from('integrations').select('mode, config').eq('code', 'aftership').maybeSingle();
      const creds = aftershipCredentials(aftershipPrefix(integ?.config));
      if (integ?.mode !== 'live') {
        okFlag = false;
        summary = `AfterShip is in ${integ?.mode ?? 'unknown'} mode. AfterShip has no sandbox host, so nothing is called unless the integration is live.`;
      } else if (!creds) {
        okFlag = false;
        summary = 'The AfterShip API key is not set on the server.';
      } else {
        const adapter = new AfterShipAdapter({
          apiKey: creds.apiKey,
          mode: 'live',
          onCall: (c) => logIntegration({ code: 'aftership', direction: 'out', endpoint: c.endpoint, status: c.status, summary: `AfterShip ${c.endpoint} → ${c.status} (test connection)`, durationMs: c.durationMs }),
        });
        const r = await adapter.validateCredentials();
        okFlag = r.ok;
        summary = r.message;
      }
    } else if (code === 'dropship') {
      // Our own module, so there is no host to call: the test is a read-only readiness probe of the
      // pieces an order needs (catalogue, routes, rate card, fee version, markets, event pump).
      const r = await checkDropshipReadiness();
      okFlag = r.ok;
      summary = r.summary;
    } else {
      return ok('Not configured yet — no adapter credentials for this connection. Add them in the server environment / Vault, then test again.');
    }
  } catch (e) {
    okFlag = false;
    summary = `Test failed: ${(e as Error).message}`;
  }
  const { error } = await g.sb.rpc('record_integration_test', { p_code: code, p_ok: okFlag, p_summary: summary });
  if (error) return fail(error);
  revalidatePath('/admin/integrations');
  return okFlag ? ok(summary) : fail(summary);
}

/** Dead-letter / failed outbox event → pending with attempts reset (retry_outbox checks integrations:edit). */
export async function retryOutbox(id: string): Promise<Result> {
  const g = await guard('integrations', 'edit');
  if ('error' in g) return g.error;
  const { error } = await g.sb.rpc('retry_outbox', { p_id: id });
  if (error) return fail(error);
  revalidatePath('/admin/integrations');
  return ok('Queued for retry');
}

const POSTMAN_ID = /^[A-Za-z0-9-]{0,80}$/;

/** Postman card: save workspace / collection / monitor IDs as NON-secret config (the API key stays in env / Vault). */
export async function savePostmanConfig(_prev: Result | null, fd: FormData): Promise<Result> {
  const g = await guard('integrations', 'edit');
  if ('error' in g) return g.error;
  const val = (k: string) => String(fd.get(k) ?? '').trim();
  const fields = { workspace_id: val('workspace_id'), public_v1: val('public_v1'), supplier_v1: val('supplier_v1'), monitor_id: val('monitor_id') };
  if (Object.values(fields).some((v) => !POSTMAN_ID.test(v))) return fail('IDs may only contain letters, digits and dashes.');
  const { data: row, error: e1 } = await g.sb.from('integrations').select('config').eq('code', 'postman').maybeSingle();
  if (e1) return fail(e1);
  if (!row) return fail('NOT_FOUND');
  const config = {
    ...((row.config as Record<string, unknown>) ?? {}),
    workspace_id: fields.workspace_id || null,
    collection_ids: { public_v1: fields.public_v1 || null, supplier_v1: fields.supplier_v1 || null },
    monitor_id: fields.monitor_id || null,
  };
  const { data, error } = await g.sb.from('integrations').update({ config, updated_at: new Date().toISOString() }).eq('code', 'postman').select('code');
  if (error) return fail(error);
  if (!data?.length) return fail('FORBIDDEN');
  revalidatePath('/admin/integrations');
  return ok('Postman IDs saved');
}

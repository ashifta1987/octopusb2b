import { Suspense } from 'react';
import Link from 'next/link';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { createClient } from '@/lib/supabase/server';
import { fmtDate } from '@/lib/format';
import { apiBaseUrl, WEBHOOK_EVENTS } from '@/components/account/dev-constants';
import { POSTMAN_DOWNLOADS, POSTMAN_WORKSPACE_URL, runInPostmanUrl } from '@/lib/api/postman-links';
import { deleteWebhook, revokeApp, revokeKey } from '@/app/account/developer/actions';
import { requireAccount } from '../_lib/loaders';
import { Notice, PageHead, PageWrap } from '../_services/ui';
import {
  OdsConfirmActionButton,
  OdsCopyField,
  OdsCreateAppForm,
  OdsCreateKeyButton,
  OdsScopesForm,
  OdsWebhookForm,
  OdsWebhookSecret,
  OdsWebhookToggle,
} from './_components/dev-client';

export const metadata = { title: 'API & integrations' };

type App = { id: string; name: string; client_id: string; scopes: string[]; created_at: string; revoked_at: string | null };
type Key = { id: string; client_id: string; mode: 'test' | 'live'; prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null };
type Hook = { id: string; url: string; events: string[]; secret: string; active: boolean; created_at: string };
type Delivery = { id: string; endpoint_id: string | null; event_type: string | null; response_status: number | null; attempts: number | null; delivered_at: string | null; created_at: string };

async function DeveloperContent({ searchParams }: { searchParams: Promise<{ mode?: string; app?: string }> }) {
  const s = await requireAccount('/account/developer');
  const sp = await searchParams;
  if (!s.org) {
    return (
      <PageWrap>
        <PageHead
          title="API & integrations"
          description="Connect your Shopify or WooCommerce store to Octopus B2B (coming soon — upload orders as a sheet meanwhile)."
        />
        <Notice tone="warning">
          Complete your company profile first.{' '}
          <Link href="/account/settings?tab=verification" className="font-semibold text-ods-info underline underline-offset-4">
            Set up your company
          </Link>
        </Notice>
      </PageWrap>
    );
  }

  const sb = await createClient();
  const [{ data: org }, { data: appsRaw }, { data: keysRaw }, { data: hooksRaw }, { data: delRaw }] = await Promise.all([
    sb.from('organizations').select('kyc_status').eq('id', s.org.id).maybeSingle(),
    sb.from('api_clients').select('id, name, client_id, scopes, created_at, revoked_at').eq('org_id', s.org.id).order('created_at', { ascending: false }),
    sb.from('api_keys').select('id, client_id, mode, prefix, created_at, last_used_at, revoked_at').eq('org_id', s.org.id).order('created_at', { ascending: false }),
    sb.from('webhook_endpoints').select('id, url, events, secret, active, created_at').eq('org_id', s.org.id).order('created_at', { ascending: false }),
    sb.from('webhook_deliveries').select('id, endpoint_id, event_type, response_status, attempts, delivered_at, created_at').eq('org_id', s.org.id).order('created_at', { ascending: false }).limit(20),
  ]);

  const apps = (appsRaw ?? []) as App[];
  const keys = (keysRaw ?? []) as Key[];
  const hooks = (hooksRaw ?? []) as Hook[];
  const deliveries = (delRaw ?? []) as Delivery[];
  const hookUrl = new Map(hooks.map((h) => [h.id, h.url]));

  const verified = org?.kyc_status === 'verified';
  const mode: 'test' | 'live' = sp.mode === 'live' && verified ? 'live' : 'test';
  const activeApps = apps.filter((a) => !a.revoked_at);
  const app = apps.find((a) => a.id === sp.app) ?? activeApps[0] ?? apps[0] ?? null;
  const appKeys = app ? keys.filter((k) => k.client_id === app.id) : [];
  const modeKeys = appKeys.filter((k) => k.mode === mode);
  const base = apiBaseUrl();

  const href = (p: { mode?: string; app?: string }) => {
    const q = new URLSearchParams();
    const m = p.mode ?? (mode === 'live' ? 'live' : undefined);
    const a = p.app ?? app?.id;
    if (m && m !== 'sandbox') q.set('mode', m);
    if (a) q.set('app', a);
    const str = q.toString();
    return `/account/developer${str ? `?${str}` : ''}`;
  };
  const clientIdForDocs = app?.client_id ?? 'YOUR_CLIENT_ID';
  const lastUsed = keys.map((k) => k.last_used_at).filter(Boolean).sort().pop() ?? null;

  return (
    <PageWrap testId="developer-page">
      <PageHead
        title="API & integrations"
        description="Connect your Shopify or WooCommerce store to Octopus B2B (coming soon — upload orders as a sheet meanwhile). Use these credentials in your app, a plugin, or Postman."
        actions={
          <div className="flex flex-col items-end gap-1.5">
            <div role="tablist" aria-label="Environment" className="inline-flex rounded-ods-control border border-ods-line bg-ods-canvas p-1">
              <Link
                role="tab"
                aria-selected={mode === 'test'}
                href={href({ mode: 'sandbox' })}
                className={cx(
                  'inline-flex min-h-11 min-w-[110px] items-center justify-center rounded-ods-control px-4 text-ods-table font-semibold no-underline ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]',
                  mode === 'test' ? 'bg-ods-surface text-ods-navy shadow-ods-card' : 'text-ods-slate',
                )}
              >
                Sandbox
              </Link>
              {verified ? (
                <Link
                  role="tab"
                  aria-selected={mode === 'live'}
                  href={href({ mode: 'live' })}
                  className={cx(
                    'inline-flex min-h-11 min-w-[110px] items-center justify-center rounded-ods-control px-4 text-ods-table font-semibold no-underline ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]',
                    mode === 'live' ? 'bg-ods-surface text-ods-navy shadow-ods-card' : 'text-ods-slate',
                  )}
                >
                  Live
                </Link>
              ) : (
                <span
                  role="tab"
                  aria-selected={false}
                  aria-disabled="true"
                  title="Live keys unlock after KYC is verified"
                  className="inline-flex min-h-11 min-w-[110px] cursor-not-allowed items-center justify-center px-4 text-ods-table font-semibold text-ods-slate ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]"
                >
                  Live 🔒
                </span>
              )}
            </div>
            {!verified ? (
              <p className="m-0 text-ods-small text-ods-slate">
                Live keys unlock after{' '}
                <Link href="/account/settings?tab=verification" className="font-semibold text-ods-blue underline underline-offset-4">
                  KYC verification
                </Link>
                .
              </p>
            ) : null}
          </div>
        }
      />

      <div className="grid gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_380px]">
        <Card
          title="Credentials"
          headingLevel={2}
          actions={
            mode === 'live' ? (
              <StatusPill tone="success">Live · real orders</StatusPill>
            ) : (
              <StatusPill tone="info">Sandbox · test data only</StatusPill>
            )
          }
        >
          {!app ? (
            <div className="flex flex-col gap-5">
              <EmptyState title="No API apps yet" description="Create an app to get a Client ID, then generate a client secret. Sandbox secrets work immediately." />
              <OdsCreateAppForm />
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {apps.length > 1 ? (
                <nav aria-label="Your apps" className="flex flex-wrap gap-2">
                  {apps.map((a) => (
                    <Link
                      key={a.id}
                      href={href({ app: a.id })}
                      aria-current={a.id === app.id ? 'page' : undefined}
                      className={buttonClass(a.id === app.id ? 'primary' : 'secondary', 'sm')}
                    >
                      {a.name}
                      {a.revoked_at ? ' (revoked)' : ''}
                    </Link>
                  ))}
                </nav>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-ods-body font-bold text-ods-navy">{app.name}</div>
                  <div className="text-ods-small text-ods-slate">Created {fmtDate(app.created_at)}</div>
                </div>
                {app.revoked_at ? (
                  <StatusPill tone="danger">Revoked {fmtDate(app.revoked_at)}</StatusPill>
                ) : (
                  <OdsConfirmActionButton
                    label="Revoke app"
                    title={`Revoke the app “${app.name}”?`}
                    description="All of its secrets stop working immediately. This cannot be undone."
                    confirmLabel="Revoke app"
                    action={async () => revokeApp(app.id)}
                  />
                )}
              </div>

              <OdsCopyField label="Base URL" value={base} />
              <OdsCopyField label="Client ID" value={app.client_id} />

              <div className="flex flex-col gap-2">
                <span className="text-ods-label font-semibold text-ods-navy">Client secret ({mode === 'live' ? 'live' : 'sandbox'})</span>
                {app.revoked_at ? (
                  <p className="m-0 text-ods-table text-ods-slate">This app is revoked. Create a new app to get new credentials.</p>
                ) : (
                  <OdsCreateKeyButton appId={app.id} mode={mode} allowed={mode === 'test' || verified} />
                )}
                <p className="m-0 text-ods-small text-ods-slate">
                  Secrets start with <code className="font-mono">{mode === 'live' ? 'oct_live_' : 'oct_test_'}</code> and are shown only once. Use them as <code className="font-mono">client_secret</code> or directly as a Bearer token.
                </p>
              </div>

              <div>
                <p className="m-0 mb-2 text-ods-label font-semibold text-ods-navy">Secrets for this app</p>
                <div className="overflow-x-auto rounded-ods-control border border-ods-line" tabIndex={0} role="region" aria-label="Secrets">
                  {modeKeys.length === 0 ? (
                    <EmptyState title={`No ${mode === 'live' ? 'live' : 'sandbox'} secrets yet`} description="Generate one above. It is shown once — store it in your app's settings." />
                  ) : (
                    <table className="w-full min-w-[540px] border-collapse text-ods-table">
                      <thead>
                        <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                          {['Prefix', 'Mode', 'Created', 'Last used', 'Status', ''].map((h, i) => (
                            <th key={i} scope="col" className="px-4 py-2 text-start font-semibold">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {modeKeys.map((k) => (
                          <tr key={k.id} className="border-t border-ods-line">
                            <td className="px-4 py-2.5 font-mono text-ods-small">{k.prefix}…</td>
                            <td className="px-4 py-2.5">
                              <StatusPill tone={k.mode === 'live' ? 'success' : 'info'}>{k.mode === 'live' ? 'Live' : 'Sandbox'}</StatusPill>
                            </td>
                            <td className="px-4 py-2.5 text-ods-small">{fmtDate(k.created_at)}</td>
                            <td className="px-4 py-2.5 text-ods-small">{k.last_used_at ? fmtDate(k.last_used_at, true) : 'Never'}</td>
                            <td className="px-4 py-2.5">
                              {k.revoked_at ? <StatusPill tone="danger">Revoked {fmtDate(k.revoked_at)}</StatusPill> : <StatusPill status="active" />}
                            </td>
                            <td className="px-4 py-2.5 text-end">
                              {!k.revoked_at ? (
                                <OdsConfirmActionButton
                                  label="Revoke"
                                  title={`Revoke secret ${k.prefix}…?`}
                                  description="Apps using it will stop working immediately."
                                  confirmLabel="Revoke secret"
                                  action={async () => revokeKey(k.id)}
                                />
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <OdsScopesForm key={app.id + app.scopes.join(',')} appId={app.id} initial={app.scopes ?? []} disabled={!!app.revoked_at} />

              <details className="border-t border-ods-line pt-4">
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-ods-small font-semibold text-ods-navy ods-tablet:min-h-0">Create another app</summary>
                <div className="mt-4">
                  <OdsCreateAppForm />
                </div>
              </details>
            </div>
          )}
        </Card>

        <div className="flex flex-col gap-6 ods-desktop:sticky ods-desktop:top-20">
          <Card title="Test in Postman" headingLevel={2}>
            <div className="flex flex-col gap-3">
              <p className="m-0 text-ods-table text-ods-slate">Import the collection, add your Client ID and secret to the environment, and send your first request.</p>
              {runInPostmanUrl() ? (
                <a href={runInPostmanUrl()!} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'md', true)}>
                  Run in Postman
                </a>
              ) : null}
              {POSTMAN_WORKSPACE_URL ? (
                <a className={buttonClass('secondary', 'md', true)} href={POSTMAN_WORKSPACE_URL} target="_blank" rel="noopener noreferrer">
                  Open the public Postman workspace
                </a>
              ) : null}
              <a className={buttonClass('primary', 'md', true)} href={POSTMAN_DOWNLOADS.publicCollection} download>
                Download Postman collection
              </a>
              <a className={buttonClass('secondary', 'md', true)} href={POSTMAN_DOWNLOADS.sandboxEnvironment} download>
                Sandbox environment
              </a>
              <a className={buttonClass('secondary', 'md', true)} href="/api/v1/openapi.json" target="_blank" rel="noopener noreferrer">
                OpenAPI spec (JSON)
              </a>
            </div>
          </Card>

          <Card title="Usage" headingLevel={2}>
            <dl className="m-0 flex flex-col gap-2 text-ods-table">
              <div className="flex justify-between">
                <dt className="text-ods-slate">Active apps</dt>
                <dd className="m-0 font-semibold text-ods-navy tabular-nums">{activeApps.length}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ods-slate">Active secrets</dt>
                <dd className="m-0 font-semibold text-ods-navy tabular-nums">{keys.filter((k) => !k.revoked_at).length}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ods-slate">Last API call</dt>
                <dd className="m-0 text-ods-small text-ods-navy">{lastUsed ? fmtDate(lastUsed, true) : 'Never'}</dd>
              </div>
            </dl>
            <p className="m-0 mt-3 text-ods-small text-ods-slate">Rate limit: 60 requests per minute per key. Access tokens are valid for 1 hour.</p>
          </Card>
        </div>
      </div>

      <Card title="Quick start" headingLevel={2}>
        <div className="flex flex-col gap-4">
          <p className="m-0 text-ods-table text-ods-text">1. Get an access token (valid 1 hour)</p>
          <pre tabIndex={0} aria-label="Code example" className="m-0 overflow-x-auto whitespace-pre rounded-ods-control bg-ods-navy p-4 font-mono text-ods-small leading-relaxed text-white">
            {`curl -X POST ${base}/oauth/token \\\n  -d grant_type=client_credentials \\\n  -d client_id=${clientIdForDocs} \\\n  -d client_secret=YOUR_CLIENT_SECRET`}
          </pre>
          <p className="m-0 text-ods-table text-ods-text">2. Call the API with the token</p>
          <pre tabIndex={0} aria-label="Code example" className="m-0 overflow-x-auto whitespace-pre rounded-ods-control bg-ods-navy p-4 font-mono text-ods-small leading-relaxed text-white">
            {`curl "${base}/products?limit=50" \\\n  -H "Authorization: Bearer ACCESS_TOKEN"`}
          </pre>
        </div>
      </Card>

      <Card title="Webhooks" headingLevel={2}>
        <div className="flex flex-col gap-6">
          <p className="m-0 text-ods-small text-ods-slate">
            We POST signed JSON to your endpoint for{' '}
            {WEBHOOK_EVENTS.map((e, i) => (
              <span key={e}>
                {i > 0 ? ', ' : ''}
                <code className="font-mono">{e}</code>
              </span>
            ))}
            . Verify the signature header with your endpoint secret.
          </p>

          <div className="overflow-x-auto rounded-ods-control border border-ods-line" tabIndex={0} role="region" aria-label="Webhooks">
            {hooks.length === 0 ? (
              <EmptyState title="No webhooks yet" description="Add an https endpoint below to receive order, shipment and quote updates." />
            ) : (
              <table className="w-full min-w-[680px] border-collapse text-ods-table">
                <thead>
                  <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                    {['Endpoint', 'Events', 'Secret', 'Status', ''].map((h, i) => (
                      <th key={i} scope="col" className="px-4 py-2 text-start font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {hooks.map((h) => (
                    <tr key={h.id} className="border-t border-ods-line">
                      <td className="max-w-[280px] break-all px-4 py-2.5 font-mono text-ods-small">{h.url}</td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {h.events.map((e) => (
                            <span key={e} className="rounded-ods-control border border-ods-line bg-ods-canvas px-1.5 py-0.5 font-mono text-xs">
                              {e}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <OdsWebhookSecret id={h.id} hint={h.secret.slice(-4)} />
                      </td>
                      <td className="px-4 py-2.5">
                        <OdsWebhookToggle id={h.id} active={h.active} url={h.url} />
                      </td>
                      <td className="px-4 py-2.5 text-end">
                        <OdsConfirmActionButton
                          label="Delete"
                          title={`Delete webhook ${h.url}?`}
                          description="Pending deliveries to this endpoint will stop."
                          confirmLabel="Delete webhook"
                          action={async () => deleteWebhook(h.id)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="border-t border-ods-line pt-5">
            <h3 className="m-0 mb-3 text-ods-body font-bold text-ods-navy">Add webhook</h3>
            <OdsWebhookForm />
          </div>

          <div className="border-t border-ods-line pt-5">
            <h3 className="m-0 mb-3 text-ods-body font-bold text-ods-navy">Recent deliveries</h3>
            <div className="overflow-x-auto rounded-ods-control border border-ods-line" tabIndex={0} role="region" aria-label="Webhook deliveries">
              {deliveries.length === 0 ? (
                <EmptyState title="No deliveries yet" description="Deliveries appear here once an event is sent to one of your endpoints." />
              ) : (
                <table className="w-full min-w-[640px] border-collapse text-ods-table">
                  <thead>
                    <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                      {['Event', 'Endpoint', 'Response', 'Attempts', 'Delivered'].map((h) => (
                        <th key={h} scope="col" className="px-4 py-2 text-start font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((d) => {
                      const ok = d.response_status != null && d.response_status >= 200 && d.response_status < 300;
                      return (
                        <tr key={d.id} className="border-t border-ods-line">
                          <td className="px-4 py-2.5 font-mono text-ods-small">{d.event_type ?? '—'}</td>
                          <td className="max-w-[240px] break-all px-4 py-2.5 font-mono text-ods-small text-ods-slate">
                            {d.endpoint_id ? hookUrl.get(d.endpoint_id) ?? '—' : '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            {d.response_status == null ? (
                              <StatusPill tone="warning">Pending</StatusPill>
                            ) : (
                              <StatusPill tone={ok ? 'success' : 'danger'}>
                                {d.response_status} {ok ? 'OK' : 'Failed'}
                              </StatusPill>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-ods-small">{d.attempts ?? 0}</td>
                          <td className="px-4 py-2.5 text-ods-small">{d.delivered_at ? fmtDate(d.delivered_at, true) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </Card>

      <Card
        title="Connected stores"
        headingLevel={2}
        actions={
          <a href="#add-webhook" className={buttonClass('secondary', 'sm')}>
            Add webhook
          </a>
        }
      >
        <div className="grid gap-4 ods-desktop:grid-cols-3">
          {[
            { name: 'Shopify', body: 'Store connection: coming soon. Upload orders as a sheet meanwhile.', status: 'soon' as const },
            { name: 'WooCommerce', body: 'Store connection: coming soon. Upload orders as a sheet meanwhile.', status: 'soon' as const },
            { name: 'Your own website or ERP', body: 'Connect with the REST API and webhooks above.', status: 'available' as const },
          ].map((c) => (
            <div key={c.name} className="rounded-ods-control border border-ods-line p-4">
              <div className="text-ods-body font-semibold text-ods-navy">{c.name}</div>
              <p className="m-0 mt-1.5 text-ods-small text-ods-slate">{c.body}</p>
              <div className="mt-3">
                {c.status === 'available' ? <StatusPill tone="success">Available</StatusPill> : <StatusPill tone="neutral">App coming soon</StatusPill>}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </PageWrap>
  );
}

/** ODS `/account/developer` — REST API keys, scopes, webhooks, Postman downloads. */
export default function OdsDeveloperPage({ searchParams }: { searchParams: Promise<{ mode?: string; app?: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-64" label="Loading API credentials" />
          <Skeleton silent className="h-[480px] rounded-ods-card" />
        </PageWrap>
      }
    >
      <DeveloperContent searchParams={searchParams} />
    </Suspense>
  );
}

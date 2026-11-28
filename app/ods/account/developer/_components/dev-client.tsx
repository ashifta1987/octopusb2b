'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { Switch } from '@octopus/ui/components/checkbox';
import { API_SCOPES, DEFAULT_SCOPES, WEBHOOK_EVENTS } from '@/components/account/dev-constants';
import { createApp, createKey, createWebhook, revealWebhookSecret, setWebhookActive, updateScopes } from '@/app/account/developer/actions';

export function OdsCopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
    >
      {done ? 'Copied ✓' : label}
      <span className="sr-only" aria-live="polite">
        {done ? 'Copied to clipboard' : ''}
      </span>
    </Button>
  );
}

export function OdsCopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-ods-label font-semibold text-ods-navy">{label}</span>
      <div className="flex min-h-11 items-center gap-2 overflow-hidden rounded-ods-control border border-ods-line bg-ods-canvas ps-3 pe-1.5">
        <code className="min-w-0 flex-1 truncate font-mono text-ods-table text-ods-text">{value}</code>
        <OdsCopyButton value={value} />
      </div>
    </div>
  );
}

/** ODS modal-confirmed destructive button for server actions (Revoke app / Revoke secret / Delete webhook). */
export function OdsConfirmActionButton({
  label,
  title,
  description,
  confirmLabel,
  action,
  destructive = true,
}: {
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  action: () => Promise<{ ok: boolean; error?: string } | void>;
  destructive?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();
  return (
    <>
      <Button
        variant={destructive ? 'ghost' : 'secondary'}
        size="sm"
        className={destructive ? 'text-ods-danger' : undefined}
        onClick={() => {
          setErr(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Modal
        open={open}
        onClose={() => !pending && setOpen(false)}
        destructive={destructive}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        cancelLabel="Cancel"
        loading={pending}
        loadingText="Working…"
        onConfirm={() =>
          start(async () => {
            const r = await action();
            if (r && !r.ok) setErr(r.error ?? 'Action failed.');
            else {
              setOpen(false);
              router.refresh();
            }
          })
        }
      >
        {err ? (
          <p role="alert" className="m-0 text-ods-small font-medium text-ods-danger">
            {err}
          </p>
        ) : null}
      </Modal>
    </>
  );
}

function ScopeGrid({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-2 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
      {API_SCOPES.map((sc) => (
        <div key={sc} className="rounded-ods-control border border-ods-line px-3">
          <Checkbox
            label={<code className="font-mono text-ods-small">{sc}</code>}
            checked={value.includes(sc)}
            disabled={disabled}
            onCheckedChange={(on) => onChange(on ? [...value, sc] : value.filter((x) => x !== sc))}
          />
        </div>
      ))}
    </div>
  );
}

export function OdsScopesForm({ appId, initial, disabled }: { appId: string; initial: string[]; disabled?: boolean }) {
  const [scopes, setScopes] = useState<string[]>(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = [...scopes].sort().join(',') !== [...initial].sort().join(',');

  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Scopes (what this app can do)</legend>
      <ScopeGrid value={scopes} onChange={(v) => { setScopes(v); setMsg(null); }} disabled={disabled || pending} />
      {!disabled ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={!dirty}
            loading={pending}
            loadingText="Saving…"
            onClick={() =>
              start(async () => {
                const r = await updateScopes(appId, scopes);
                setMsg(r.ok ? { ok: true, text: 'Scopes saved.' } : { ok: false, text: r.error });
              })
            }
          >
            Save scopes
          </Button>
          {msg ? (
            <span role={msg.ok ? 'status' : 'alert'} className={`text-ods-small font-medium ${msg.ok ? 'text-ods-success' : 'text-ods-danger'}`}>
              {msg.text}
            </span>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

export function OdsCreateAppForm() {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setErr(null);
        start(async () => {
          const r = await createApp({ name, scopes });
          if (!r.ok) setErr(r.error);
          else {
            setName('');
            router.refresh();
          }
        });
      }}
    >
      <Field id="app-name" label="App name" required>
        <Input required minLength={2} maxLength={80} placeholder="e.g. Shopify store sync" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Scopes (what this app can do)</legend>
        <ScopeGrid value={scopes} onChange={setScopes} disabled={pending} />
      </fieldset>
      {err ? (
        <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
          {err}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" loading={pending} loadingText="Creating…">
          Create app
        </Button>
      </div>
    </form>
  );
}

export function OdsCreateKeyButton({ appId, mode, allowed }: { appId: string; mode: 'test' | 'live'; allowed: boolean }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const label = mode === 'live' ? 'Create live secret' : 'Create sandbox secret';

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button
          variant="primary"
          size="sm"
          disabled={!allowed}
          disabledReason={!allowed ? 'Complete company verification (KYC) to unlock live keys' : undefined}
          loading={pending}
          loadingText="Generating…"
          onClick={() => {
            setErr(null);
            start(async () => {
              const r = await createKey(appId, mode);
              if (!r.ok) setErr(r.error);
              else if (r.data) {
                setSecret(r.data.key);
                router.refresh();
              }
            });
          }}
        >
          {label}
        </Button>
      </div>
      {err ? (
        <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
          {err}
        </p>
      ) : null}
      {secret ? (
        <div className="rounded-ods-control border border-ods-warning bg-ods-warning-tint p-4" role="alert">
          <p className="m-0 text-ods-table font-semibold text-ods-navy">Copy this client secret now — it will not be shown again.</p>
          <p className="m-0 mt-0.5 text-ods-small text-ods-slate">We only store a hash. If you lose it, revoke it and create a new one.</p>
          <div className="mt-3 flex min-h-11 items-center gap-2 rounded-ods-control border border-ods-line bg-ods-surface ps-3 pe-1.5">
            <code className="min-w-0 flex-1 break-all py-2 font-mono text-ods-small text-ods-navy" aria-label="New client secret">
              {secret}
            </code>
            <OdsCopyButton value={secret} />
          </div>
          <button
            type="button"
            className="mt-2 min-h-11 text-ods-small font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0"
            onClick={() => setSecret(null)}
          >
            I have saved it — hide
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function OdsWebhookForm() {
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['order.updated']);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      id="add-webhook"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setErr(null);
        start(async () => {
          const r = await createWebhook({ url, events });
          if (!r.ok) setErr(r.error);
          else {
            setUrl('');
            setEvents(['order.updated']);
            router.refresh();
          }
        });
      }}
    >
      <Field id="wh-url" label="Endpoint URL (https only)" required>
        <Input type="url" inputMode="url" required placeholder="https://example.com/webhooks/octopus" pattern="https://.*" value={url} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Events</legend>
        <div className="flex flex-wrap gap-2">
          {WEBHOOK_EVENTS.map((ev) => (
            <div key={ev} className="rounded-ods-control border border-ods-line px-3">
              <Checkbox
                label={<code className="font-mono text-ods-small">{ev}</code>}
                checked={events.includes(ev)}
                onCheckedChange={(on) => setEvents(on ? [...events, ev] : events.filter((x) => x !== ev))}
              />
            </div>
          ))}
        </div>
      </fieldset>
      {err ? (
        <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
          {err}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" size="sm" loading={pending} loadingText="Adding…">
          Add webhook
        </Button>
      </div>
    </form>
  );
}

export function OdsWebhookSecret({ id, hint }: { id: string; hint: string }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <code className="break-all font-mono text-ods-small">{secret ?? `••••••••••••${hint}`}</code>
      {secret ? (
        <>
          <OdsCopyButton value={secret} />
          <Button variant="ghost" size="sm" onClick={() => setSecret(null)}>
            Hide
          </Button>
        </>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          loading={pending}
          onClick={() =>
            start(async () => {
              const r = await revealWebhookSecret(id);
              if (r.ok && r.data) setSecret(r.data.secret);
              else if (!r.ok) setErr(r.error);
            })
          }
        >
          Reveal
        </Button>
      )}
      {err ? (
        <span className="text-ods-small text-ods-danger" role="alert">
          {err}
        </span>
      ) : null}
    </span>
  );
}

export function OdsWebhookToggle({ id, active, url }: { id: string; active: boolean; url: string }) {
  const [on, setOn] = useState(active);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <Switch
        checked={on}
        disabled={pending}
        label={<span className="sr-only">Webhook {url} active</span>}
        onCheckedChange={(v) => {
          setOn(v);
          setErr(null);
          start(async () => {
            const r = await setWebhookActive(id, v);
            if (!r.ok) {
              setOn(!v);
              setErr(r.error);
            }
          });
        }}
      />
      {err ? (
        <span className="text-ods-small text-ods-danger" role="alert">
          {err}
        </span>
      ) : null}
    </span>
  );
}

import 'server-only';

/**
 * Caller-side credential resolution (CLAUDE.md rule 2): the adapter never reads process.env. The integrations row
 * stores only an env-var PREFIX in config.credential_env (default "AFTERSHIP"); the server reads
 * `${prefix}_API_KEY` and `${prefix}_WEBHOOK_SECRET`. Values are never logged or returned.
 */
export type AfterShipCredentials = { apiKey: string };

const PREFIX_RE = /^[A-Z][A-Z0-9_]{2,40}$/;

export function aftershipPrefix(config: unknown): string {
  const p = (config as { credential_env?: unknown } | null)?.credential_env;
  return typeof p === 'string' && PREFIX_RE.test(p) ? p : 'AFTERSHIP';
}

export function aftershipCredentials(prefix: string): AfterShipCredentials | null {
  if (!PREFIX_RE.test(prefix)) return null;
  const apiKey = process.env[`${prefix}_API_KEY`];
  return apiKey ? { apiKey } : null;
}

export function aftershipWebhookSecret(prefix = 'AFTERSHIP'): string {
  return PREFIX_RE.test(prefix) ? process.env[`${prefix}_WEBHOOK_SECRET`] ?? '' : '';
}

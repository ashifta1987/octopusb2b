import 'server-only';

/**
 * Caller-side credential resolution for the "AI text & image" connection (integrations row code 'ai'), CLAUDE.md rule 2:
 * the integrations row holds only an env-var PREFIX in config.credential_env (default "OPENAI"); the server reads
 * `${prefix}_API_KEY`. The value is never logged or returned.
 */
export type OpenAiCredentials = { apiKey: string };

const PREFIX_RE = /^[A-Z][A-Z0-9_]{2,40}$/;

export function openaiPrefix(config: unknown): string {
  const p = (config as { credential_env?: unknown } | null)?.credential_env;
  return typeof p === 'string' && PREFIX_RE.test(p) ? p : 'OPENAI';
}

export function openaiCredentials(prefix: string): OpenAiCredentials | null {
  if (!PREFIX_RE.test(prefix)) return null;
  const apiKey = process.env[`${prefix}_API_KEY`];
  return apiKey ? { apiKey } : null;
}

import 'server-only';
import { CARRIER_CREDENTIAL_SUFFIXES, type CarrierCode } from './types';

/**
 * CLAUDE.md rule 2: an adapter never reads `process.env`. This is the caller side: it resolves a carrier account's
 * credentials by the env-var PREFIX named in `wh_carrier_accounts.credential_env` and hands the VALUES to the adapter.
 * Names come from CARRIER_CREDENTIAL_SUFFIXES (one copy, also used by the screens that tell an admin what to set);
 * `${prefix}_API_BASE` optionally points an account at another host (e.g. the carrier's test host).
 * Server-only: values never reach a client component and are never logged.
 */
export type CarrierCredentials = {
  /** YunExpress AppID / 4PX app key */
  id: string;
  /** YunExpress API key ("appSecret") / 4PX app secret */
  secret: string;
  /** `${prefix}_API_BASE` when set; the adapter falls back to the carrier's production host */
  base: string | null;
};

/** What an adapter is built from: the account's prefix (only for messages) and the resolved values (null = not set). */
export type CarrierAccountCredentials = { credentialEnv: string | null; credentials: CarrierCredentials | null };

type Env = Record<string, string | undefined>;

export function resolveCarrierCredentials(carrier: CarrierCode, credentialEnv: string | null, env: Env = process.env): CarrierCredentials | null {
  if (!credentialEnv) return null;
  const names = CARRIER_CREDENTIAL_SUFFIXES[carrier];
  if (!names) return null;
  const id = env[`${credentialEnv}${names.id}`];
  const secret = env[`${credentialEnv}${names.secret}`];
  if (!id || !secret) return null;
  return { id, secret, base: env[`${credentialEnv}_API_BASE`] || null };
}

/** The account as an adapter takes it. */
export function carrierAccountCredentials(carrier: CarrierCode, credentialEnv: string | null, env: Env = process.env): CarrierAccountCredentials {
  return { credentialEnv, credentials: resolveCarrierCredentials(carrier, credentialEnv, env) };
}

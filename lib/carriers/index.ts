import 'server-only';
import { FourPxAdapter } from './fourpx';
import { SandboxCarrierAdapter } from './sandbox';
import { YunExpressAdapter } from './yunexpress';
import { carrierAccountCredentials, resolveCarrierCredentials } from './credentials';
import { CarrierError, type CarrierAccountRef, type CarrierAdapter, type CarrierAdapterOptions } from './types';

/**
 * Warehouse OS · W4 — the adapter for a warehouse carrier account (switchable per account: sandbox on staging, live where the
 * server has the credentials). Never returns a sandbox adapter outside staging and never invents a live label. This is the
 * caller that resolves credentials by the account's credential_env name (CLAUDE.md rule 2); adapters only receive values.
 */
export function getCarrierAdapter(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>, opts: CarrierAdapterOptions = {}): CarrierAdapter {
  if (a.mode === 'sandbox') return new SandboxCarrierAdapter(a.carrier);
  if (a.carrier === '4px') return new FourPxAdapter(carrierAccountCredentials('4px', a.credentialEnv));
  if (a.carrier === 'yunexpress') return new YunExpressAdapter(carrierAccountCredentials('yunexpress', a.credentialEnv), fetch, opts);
  throw new CarrierError('NOT_BUILT', 'This carrier is not connected in Warehouse OS yet.');
}

/** Are this account's credentials present on the server? (names only — values are never read out) */
export function credentialsPresent(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>): boolean {
  if (a.mode === 'sandbox') return process.env.APP_ENVIRONMENT === 'staging';
  if (a.carrier === '4px' || a.carrier === 'yunexpress') return resolveCarrierCredentials(a.carrier, a.credentialEnv) !== null;
  return false;
}

export { CarrierError } from './types';
export type { CarrierAdapter, CarrierCallLog, LabelRequest, LabelResult, QuoteOption, QuoteRequest } from './types';

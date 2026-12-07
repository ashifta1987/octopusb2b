import 'server-only';
import { FourPxAdapter, fourPxCredentials } from './fourpx';
import { SandboxCarrierAdapter } from './sandbox';
import { YunExpressAdapter, yunExpressCredentials } from './yunexpress';
import { CarrierError, type CarrierAccountRef, type CarrierAdapter, type CarrierAdapterOptions } from './types';

/**
 * Warehouse OS · W4 — the adapter for a warehouse carrier account (switchable per account: sandbox on staging, live where the
 * server has the credentials). Never returns a sandbox adapter outside staging and never invents a live label.
 */
export function getCarrierAdapter(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>, opts: CarrierAdapterOptions = {}): CarrierAdapter {
  if (a.mode === 'sandbox') return new SandboxCarrierAdapter(a.carrier);
  if (a.carrier === '4px') return new FourPxAdapter(a.credentialEnv);
  if (a.carrier === 'yunexpress') return new YunExpressAdapter(a.credentialEnv, fetch, opts);
  throw new CarrierError('NOT_BUILT', 'This carrier is not connected in Warehouse OS yet.');
}

/** Are this account's credentials present on the server? (names only — values are never read out) */
export function credentialsPresent(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>): boolean {
  if (a.mode === 'sandbox') return process.env.APP_ENVIRONMENT === 'staging';
  if (a.carrier === '4px') return fourPxCredentials(a.credentialEnv) !== null;
  if (a.carrier === 'yunexpress') return yunExpressCredentials(a.credentialEnv) !== null;
  return false;
}

export { CarrierError } from './types';
export type { CarrierAdapter, CarrierCallLog, LabelRequest, LabelResult, QuoteOption, QuoteRequest } from './types';

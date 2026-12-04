import 'server-only';
import { FourPxAdapter, fourPxCredentials, isFourPxTestBase } from './fourpx';
import { SandboxCarrierAdapter } from './sandbox';
import { YunExpressAdapter, isYunExpressSandboxBase, yunExpressCredentials } from './yunexpress';
import { CarrierError, type CarrierAccountRef, type CarrierAdapter, type CarrierAdapterOptions } from './types';

/**
 * Warehouse OS · W4 — the adapter for a warehouse carrier account (switchable per account: sandbox on staging, live where the
 * server has the credentials). Never returns a sandbox adapter outside staging and never invents a live label.
 */
export function getCarrierAdapter(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>, opts: CarrierAdapterOptions = {}): CarrierAdapter {
  if (a.mode === 'sandbox') return new SandboxCarrierAdapter(a.carrier);
  // Fail closed: on the live site an account whose credentials point at the carrier's TEST system gets no adapter at all —
  // no quote, no label, no cancel, no tracking. A test label on a real parcel is the risk.
  if (testSystemRefused(a)) throw new CarrierError('TEST_SYSTEM_ON_LIVE_SITE', testSystemRefusedMessage(a));
  if (a.carrier === '4px') return new FourPxAdapter(a.credentialEnv);
  if (a.carrier === 'yunexpress') return new YunExpressAdapter(a.credentialEnv, fetch, opts);
  throw new CarrierError('NOT_BUILT', 'This carrier is not connected in Warehouse OS yet.');
}

/**
 * THE single test-endpoint decision: is this LIVE-mode account's resolved base URL the carrier's test system (sandbox host)?
 * Decided on the base its credentials resolve to — never on the mode, because a test-system credential prefix can be put on
 * a live-mode account. Sandbox-mode accounts are not "test endpoints" here: they never call a carrier at all.
 * Every caller (quotes, labels, the carriers screen) uses this; no other code compares host names.
 */
export function usesTestEndpoint(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>): boolean {
  if (a.mode !== 'live') return false;
  if (a.carrier === 'yunexpress') {
    const c = yunExpressCredentials(a.credentialEnv);
    return c ? isYunExpressSandboxBase(c.base) : false;
  }
  if (a.carrier === '4px') {
    const c = fourPxCredentials(a.credentialEnv);
    return c ? isFourPxTestBase(c.base) : false;
  }
  return false;
}

/** True on the live site (APP_ENVIRONMENT=production) for an account that resolves to a test system: it must be refused. */
export function testSystemRefused(a: Pick<CarrierAccountRef, 'carrier' | 'mode' | 'credentialEnv'>): boolean {
  return process.env.APP_ENVIRONMENT === 'production' && usesTestEndpoint(a);
}

export function testSystemRefusedMessage(a: Pick<CarrierAccountRef, 'credentialEnv'>): string {
  return `Refused on the live site: this account's credentials (${a.credentialEnv ?? 'none'}) point at the carrier's TEST system, so its labels and prices are not real. Change the credentials setting name to the live keys, or switch the account off.`;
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

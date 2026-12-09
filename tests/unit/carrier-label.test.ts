import { describe, it, expect } from 'vitest';
import { customerCarrierLabel, DEFAULT_CUSTOMER_CARRIER } from '@/lib/carrier-label';
import { CARRIER_CREDENTIAL_SUFFIXES, carrierCredentialNames } from '@/lib/carriers/types';

describe('customerCarrierLabel', () => {
  it('hides the carrier until the test shipment passed', () => {
    expect(customerCarrierLabel({ 'shipping.carrier_public_label': 'YunExpress network', 'shipping.carrier_test_passed': false })).toBe('Octopus B2B shipping');
    expect(customerCarrierLabel({ 'shipping.carrier_public_label': 'YunExpress network' })).toBe(DEFAULT_CUSTOMER_CARRIER);
    expect(customerCarrierLabel(null)).toBe(DEFAULT_CUSTOMER_CARRIER);
  });
  it('shows the public label once the test passed', () => {
    expect(customerCarrierLabel({ 'shipping.carrier_public_label': 'YunExpress network', 'shipping.carrier_test_passed': true })).toBe('YunExpress network');
    expect(customerCarrierLabel({ 'shipping.carrier_public_label': 'YunExpress network', 'shipping.carrier_test_passed': 'true' })).toBe('YunExpress network');
  });
  it('falls back when the label is empty', () => {
    expect(customerCarrierLabel({ 'shipping.carrier_public_label': '  ', 'shipping.carrier_test_passed': true })).toBe(DEFAULT_CUSTOMER_CARRIER);
  });
});

describe('carrier credential names · CLAUDE.md rule 1', () => {
  it('gives each carrier its own variable names, so no screen branches on the partner', () => {
    expect(carrierCredentialNames('yunexpress', 'YUNEXPRESS_FS01')).toBe('YUNEXPRESS_FS01_APP_ID and _APP_SECRET');
    expect(carrierCredentialNames('4px', 'FOURPX_FS01')).toBe('FOURPX_FS01_APP_KEY and _APP_SECRET');
  });

  it('matches what the adapters actually read, which is the point of keeping one copy', () => {
    // resolveCarrierCredentials() (lib/carriers/credentials.ts) reads exactly these names for each carrier — see carrier-credentials.test.ts
    expect(CARRIER_CREDENTIAL_SUFFIXES.yunexpress).toEqual({ id: '_APP_ID', secret: '_APP_SECRET' });
    expect(CARRIER_CREDENTIAL_SUFFIXES['4px']).toEqual({ id: '_APP_KEY', secret: '_APP_SECRET' });
  });

  it('an account with no credential prefix still reads sensibly', () => {
    expect(carrierCredentialNames('yunexpress', null)).toBe('_APP_ID and _APP_SECRET');
  });
});

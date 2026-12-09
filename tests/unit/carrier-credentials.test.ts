import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { carrierAccountCredentials, resolveCarrierCredentials } from '@/lib/carriers/credentials';
import { YunExpressAdapter, YUNEXPRESS_PROD_BASE, YUNEXPRESS_SANDBOX_BASE } from '@/lib/carriers/yunexpress';
import { FourPxAdapter } from '@/lib/carriers/fourpx';
import { CARRIER_CREDENTIAL_SUFFIXES } from '@/lib/carriers/types';

/** CLAUDE.md rule 2: adapters never read process.env — the caller resolves credentials by credential_env and passes them in. */
describe('carrier credentials · CLAUDE.md rule 2', () => {
  it('no adapter module reads process.env (code, not comments)', () => {
    for (const f of ['lib/carriers/yunexpress.ts', 'lib/carriers/fourpx.ts']) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/process\.env/);
    }
  });

  it('resolves the names in CARRIER_CREDENTIAL_SUFFIXES under the account prefix, from the env it is given', () => {
    const env = { YT_A_APP_ID: 'id1', YT_A_APP_SECRET: 's1', FP_A_APP_KEY: 'k2', FP_A_APP_SECRET: 's2', FP_A_API_BASE: 'https://test.example/router' };
    expect(resolveCarrierCredentials('yunexpress', 'YT_A', env)).toEqual({ id: 'id1', secret: 's1', base: null });
    expect(resolveCarrierCredentials('4px', 'FP_A', env)).toEqual({ id: 'k2', secret: 's2', base: 'https://test.example/router' });
    // names really come from the shared table (the screens show the same names)
    expect(Object.keys(env).filter((k) => k.startsWith('YT_A')).sort()).toEqual([`YT_A${CARRIER_CREDENTIAL_SUFFIXES.yunexpress.id}`, `YT_A${CARRIER_CREDENTIAL_SUFFIXES.yunexpress.secret}`].sort());
  });

  it('is not connected without a prefix or with either value missing', () => {
    expect(resolveCarrierCredentials('yunexpress', null, { _APP_ID: 'x', _APP_SECRET: 'y' })).toBeNull();
    expect(resolveCarrierCredentials('yunexpress', 'YT_B', { YT_B_APP_ID: 'x' })).toBeNull();
    expect(resolveCarrierCredentials('4px', 'FP_B', { FP_B_APP_SECRET: 'y' })).toBeNull();
    // a YunExpress-style pair does not connect a 4PX account (4PX uses _APP_KEY)
    expect(resolveCarrierCredentials('4px', 'FP_C', { FP_C_APP_ID: 'x', FP_C_APP_SECRET: 'y' })).toBeNull();
  });

  it('adapters work from values alone, with the production host unless the account names another', () => {
    const prod = new YunExpressAdapter({ credentialEnv: 'ANY', credentials: { id: 'a', secret: 'b', base: null } });
    expect(prod.testEndpoint).toBe(false);
    const sbx = new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'SB', { SB_APP_ID: 'a', SB_APP_SECRET: 'b', SB_API_BASE: `${YUNEXPRESS_SANDBOX_BASE}/` }));
    expect(sbx.testEndpoint).toBe(true);
    expect(YUNEXPRESS_PROD_BASE).toMatch(/^https:\/\/openapi\.yunexpress\.cn$/);
    expect(() => new FourPxAdapter({ credentialEnv: 'FP_D', credentials: { id: 'k', secret: 's', base: null } })).not.toThrow();
  });

  it('keeps the "not connected" message naming the variables to set (never their values)', () => {
    expect(() => new YunExpressAdapter({ credentialEnv: 'YT_E', credentials: null })).toThrow(/YT_E_APP_ID \/ _APP_SECRET are missing/);
    expect(() => new FourPxAdapter({ credentialEnv: null, credentials: null })).toThrow(/\(none named\)_APP_KEY \/ _APP_SECRET are missing/);
  });
});

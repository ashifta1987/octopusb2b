import { describe, expect, it } from 'vitest';
import { buildDropshipChildren, dropshipNavCurrent } from '@/app/ods/account/_lib/dropship-nav';
import { ALL_ON, EARLY_ACCESS_DEFAULTS } from '@/lib/dropship-features-shared';
import { rpcMessage } from '@/lib/dropship-ds6';
import { mapDbError } from '@/lib/format';

describe('Dropshipping open access (29 Nov 2026)', () => {
  it('unlocks all visible Dropship nav items without prior company_services or KYC approval', () => {
    const full = buildDropshipChildren({ v2: true, enabled: false, features: ALL_ON });
    expect(full.some((c) => c.locked)).toBe(false);
    expect(full.map((c) => c.key)).toEqual([
      'dashboard',
      'find',
      'import_list',
      'pushed',
      'orders',
      'private_stock',
      'pricing',
      'packing',
      'stores',
      'billing',
      'reports',
      'settings',
      'wallet',
      'support',
    ]);
    expect(dropshipNavCurrent('/account/dropship/integrations/file', '', full)).toBe('ds-stores');
    expect(dropshipNavCurrent('/account/dropship/catalogue', 'country=AE', full)).toBe('ds-find');
    expect(dropshipNavCurrent('/account/dropship/catalogue', 'list=1', full)).toBe('ds-import_list');
  });

  it('unlocks early-access items (including Product requests) without locking any item', () => {
    const ea = buildDropshipChildren({ v2: true, enabled: false, features: EARLY_ACCESS_DEFAULTS });
    expect(ea.some((c) => c.locked)).toBe(false);
    expect(ea.map((c) => c.key)).toEqual([
      'dashboard',
      'find',
      'requests',
      'settings',
      'wallet',
      'support',
    ]);
    expect(dropshipNavCurrent('/account/dropship/requests', '', ea)).toBe('ds-requests');
  });

  it('returns no Dropship sub-items when dropship_v2_ui is off', () => {
    expect(buildDropshipChildren({ v2: false, enabled: true, features: ALL_ON })).toEqual([]);
  });

  it('maps KYC_NOT_VERIFIED cleanly for Dropship RPCs and server actions', () => {
    const dsMsg = rpcMessage({ message: 'KYC_NOT_VERIFIED: Complete KYC' });
    const fmtMsg = mapDbError({ message: 'KYC_NOT_VERIFIED' });
    expect(dsMsg).toMatch(/verification|KYC/i);
    expect(fmtMsg).toMatch(/verification|KYC/i);
    expect(mapDbError({ message: 'DROPSHIP_NOT_ENABLED' })).toMatch(/Open Dropshipping/i);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  claims: null as null | { sub: string; email?: string; aal?: string },
  profile: null as null | Record<string, unknown>,
  roles: [] as { role_code: string }[],
  perms: [] as { area: string; action: string }[],
  member: null as null | Record<string, unknown>,
  signOutCalls: 0,
  redirects: [] as string[],
}));

vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>();
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  };
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error(`REDIRECT:${url}`);
  },
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({ data: state.claims ? { claims: state.claims } : null }),
      signOut: async () => { state.signOutCalls++; },
    },
    from: (table: string) => ({
      select: () => {
        if (table === 'profiles') {
          return { eq: () => ({ maybeSingle: async () => ({ data: state.profile, error: null }) }) };
        }
        if (table === 'user_roles') {
          return { eq: async () => ({ data: state.roles, error: null }) };
        }
        return {
          eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: state.member, error: null }) }) }),
        };
      },
    }),
  }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getClaims: async () => ({ data: state.claims ? { claims: state.claims } : null }),
    },
    from: (table: string) => ({
      select: () => {
        if (table === 'profiles') {
          return { eq: () => ({ maybeSingle: async () => ({ data: state.profile, error: null }) }) };
        }
        if (table === 'user_roles') {
          return {
            eq: async () => ({ data: state.roles, error: null }),
            in: async () => ({ data: state.perms, error: null }),
          };
        }
        if (table === 'role_permissions') {
          return { in: async () => ({ data: state.perms, error: null }) };
        }
        return {
          eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: state.member, error: null }) }) }),
        };
      },
    }),
  }),
}));

vi.mock('@/lib/ods-flag', async (orig) => {
  const actual = await orig<typeof import('@/lib/ods-flag')>();
  return { ...actual, fetchOdsThemeSetting: async () => actual.ODS_OFF };
});

vi.mock('@/lib/shop/flag', () => ({
  isShopEnabled: async () => true,
  SHOP_HOME: '/shop',
}));

import { can, getSession, requireRole, type Session } from '@/lib/auth';
import { guard } from '@/components/admin/server';
import { actionSession } from '@/components/backoffice/server-utils';
import { gate } from '@/lib/backup/http';
import { proxy } from '@/proxy';
import { newStaffCookie, STAFF_COOKIE, signStaffCookie } from '@/lib/staff/session-cookie';

function setStaffSession(opts: { aal?: string; active?: boolean; roles?: string[]; perms?: [string, string][] }) {
  state.claims = { sub: 'staff-1', email: 'staff@octopusb2b.com', aal: opts.aal ?? 'aal2' };
  state.profile = {
    full_name: 'Staff User',
    phone: null,
    country: null,
    totp_required: true,
    active: opts.active ?? true,
  };
  state.roles = (opts.roles ?? ['operations']).map((role_code) => ({ role_code }));
  state.perms = (opts.perms ?? [['integrations', 'edit'], ['backups', 'backup'], ['products', 'create']]).map(([area, action]) => ({ area, action }));
}

describe('SEC-003 / SEC-004: auth core, helpers, and proxy enforcement', () => {
  beforeEach(() => {
    state.claims = null;
    state.profile = null;
    state.roles = [];
    state.perms = [];
    state.member = null;
    state.signOutCalls = 0;
    state.redirects = [];
  });

  it('SEC-003: can() returns false for an AAL1 staff session', () => {
    const aal1Admin: Session = {
      userId: 'u1',
      email: 'admin@octopusb2b.com',
      profile: { full_name: 'A', phone: null, country: null, totp_required: true },
      roles: ['admin'],
      permissions: new Set(['integrations:edit']),
      org: null,
      isStaff: true,
      isAdmin: true,
      aal: 'aal1',
    };
    expect(can(aal1Admin, 'integrations', 'edit')).toBe(false);
  });

  it('SEC-003: guard(), gate(), actionSession(), and requireRole() reject AAL1 staff sessions', async () => {
    setStaffSession({ aal: 'aal1', roles: ['admin', 'distributor'], perms: [['integrations', 'edit'], ['backups', 'backup'], ['products', 'create']] });

    const g = await guard('integrations', 'edit');
    expect('error' in g).toBe(true);

    const gt = await gate('backup');
    expect('response' in gt).toBe(true);
    if ('response' in gt) expect(gt.response.status).toBe(403);

    const as = await actionSession('products', 'create');
    expect('error' in as).toBe(true);

    await expect(requireRole('distributor', '/distributor')).rejects.toThrow(/REDIRECT:\/staff\/verify/);
  });

  it('SEC-003: requireRole() allows non-staff supplier without AAL2', async () => {
    state.claims = { sub: 'sup-1', email: 'factory@example.com', aal: 'aal1' };
    state.profile = { full_name: 'Supplier', phone: null, country: 'CN', totp_required: false, active: true };
    state.roles = [{ role_code: 'supplier' }];
    const s = await requireRole('supplier', '/supplier');
    expect(s.userId).toBe('sup-1');
  });

  it('SEC-004: getSession() returns null immediately when profiles.active === false', async () => {
    setStaffSession({ aal: 'aal2', active: false, roles: ['admin'] });
    const s = await getSession();
    expect(s).toBeNull();
  });

  it('SEC-004: proxy() rejects deactivated staff even with valid aal2 JWT + staff cookie', async () => {
    setStaffSession({ aal: 'aal2', active: false, roles: ['admin'] });
    const cookieVal = signStaffCookie(newStaffCookie(false, 'staff-1', Date.now()));
    const req = new NextRequest('http://localhost:3000/admin/finance', {
      headers: { cookie: `${STAFF_COOKIE}=${cookieVal}` },
    });
    const res = await proxy(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toMatch(/\/staff\/login/);
    expect(state.signOutCalls).toBe(1);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Task C · import carrier services: list from the adapter, save the chosen ones ONLY through wh_save_carrier_service.
const rpc = vi.fn();
const logs: unknown[] = [];
const accountRow: Record<string, unknown> | null = { id: '11111111-1111-1111-1111-111111111111', carrier: 'yunexpress', mode: 'live', credential_env: 'YT' };
let existing: { code: string }[] = [];
const listServices = vi.fn(async () => [
  { code: 'BKPHR', name: 'YunExpress Standard -Unrestricted' },
  { code: 'THPHR', name: 'YunExpress Economy -Unrestricted' },
]);
let adapterHasList = true;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/warehouse', () => ({ requireWarehouseStaff: vi.fn(async () => ({})) }));
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async (l: unknown) => { logs.push(l); }) }));
vi.mock('@/lib/carriers', async () => {
  const types = await import('@/lib/carriers/types');
  return {
    CarrierError: types.CarrierError,
    getCarrierAdapter: vi.fn(() => (adapterHasList ? { listServices } : {})),
  };
});
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: vi.fn(),
  createClient: vi.fn(async () => ({
    rpc,
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: table === 'wh_carrier_accounts' ? accountRow : null, error: null }),
        then: (res: (v: unknown) => unknown) => res({ data: table === 'wh_carrier_services' ? existing : [], error: null }),
      };
      return q;
    },
  })),
}));

const { listCarrierProductsAction, importCarrierServicesAction } = await import('@/app/office/warehouse/w4-actions');
const ACC = '11111111-1111-1111-1111-111111111111';

describe('carrier service import', () => {
  beforeEach(() => { rpc.mockReset(); logs.length = 0; existing = []; adapterHasList = true; listServices.mockClear(); });

  it('lists the carrier products, marks the ones already added, logs the call', async () => {
    existing = [{ code: 'bkphr' }];
    const r = await listCarrierProductsAction(ACC);
    expect(r.ok).toBe(true);
    expect(r.data).toEqual([
      { code: 'THPHR', name: 'YunExpress Economy -Unrestricted', added: false },
      { code: 'BKPHR', name: 'YunExpress Standard -Unrestricted', added: true },
    ]);
    expect(logs).toEqual([expect.objectContaining({ code: 'yunexpress', direction: 'out', endpoint: 'services.list', status: 200 })]);
  });

  it('a carrier without a list says so (add by hand)', async () => {
    adapterHasList = false;
    const r = await listCarrierProductsAction(ACC);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/does not offer a list/) });
  });

  it('imports the ticked products through wh_save_carrier_service with our limits', async () => {
    rpc.mockResolvedValue({ error: null });
    const r = await importCarrierServicesAction({
      accountId: ACC, items: [{ code: 'BKPHR', name: 'YunExpress Standard -Unrestricted' }, { code: 'THPHR', name: '' }],
      level: 'economy', maxWeightG: '2000', battery: false, liquid: false, magnet: true,
    });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/2 services imported/);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, 'wh_save_carrier_service', {
      p_account: ACC, p_id: null, p_code: 'BKPHR', p_name: 'YunExpress Standard -Unrestricted', p_level: 'economy', p_max_weight_g: 2000,
      p_accepts_battery: false, p_accepts_liquid: false, p_active: true, p_accepts_magnet: true,
    });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_code: 'THPHR', p_name: 'THPHR' });
  });

  it('reports the ones the database refused, and validates input first', async () => {
    rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { message: 'DUPLICATE: already added' } });
    const r = await importCarrierServicesAction({ accountId: ACC, items: [{ code: 'A1', name: 'A' }, { code: 'B1', name: 'B' }], level: 'standard', maxWeightG: '', battery: false, liquid: false, magnet: true });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/1 service imported.*Not imported: B1/);
    expect((await importCarrierServicesAction({ accountId: ACC, items: [], level: 'standard', maxWeightG: '', battery: false, liquid: false, magnet: true })).ok).toBe(false);
    expect((await importCarrierServicesAction({ accountId: ACC, items: [{ code: 'A', name: 'A' }], level: 'fast', maxWeightG: '', battery: false, liquid: false, magnet: true })).error).toMatch(/economy, standard or express/);
  });
});

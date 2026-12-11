import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 364 · setStoreNotifyAction: session checked first, input validated, role / organisation enforced by ds_store_notify_set. */
const rpc = vi.fn();
const guard = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));
vi.mock('@/lib/dropship', () => ({ requireDropshipV2Merchant: (...a: unknown[]) => guard(...a) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { setStoreNotifyAction } = await import('@/app/account/dropship/integrations/notify-actions');

const ID = '3f0c6a7e-1d2b-4c5d-8e9f-0a1b2c3d4e5f';

describe('setStoreNotifyAction', () => {
  beforeEach(() => { rpc.mockReset(); guard.mockReset(); guard.mockResolvedValue({}); });

  it('no merchant session → the guard redirects/throws before the database is touched', async () => {
    guard.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));
    await expect(setStoreNotifyAction(ID, true)).rejects.toThrow('NEXT_REDIRECT');
    expect(rpc).not.toHaveBeenCalled();
    expect(guard).toHaveBeenCalledWith('/account/dropship/integrations');
  });

  it('bad input → refused without a database call', async () => {
    expect(await setStoreNotifyAction('not-a-uuid', true)).toEqual({ ok: false, message: 'Store not found.' });
    expect(await setStoreNotifyAction(ID, 'yes' as unknown as boolean)).toEqual({ ok: false, message: 'Store not found.' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('runs as the signed-in user through ds_store_notify_set and reports the saved value', async () => {
    rpc.mockResolvedValueOnce({ data: { id: ID, notify_customer_on_fulfilment: true, changed: true }, error: null });
    expect(await setStoreNotifyAction(ID, true)).toMatchObject({ ok: true, on: true });
    expect(rpc).toHaveBeenCalledWith('ds_store_notify_set', { p_id: ID, p_on: true });
    rpc.mockResolvedValueOnce({ data: { id: ID, notify_customer_on_fulfilment: false, changed: true }, error: null });
    expect(await setStoreNotifyAction(ID, false)).toMatchObject({ ok: true, on: false });
  });

  it('support role → ROLE_FORBIDDEN surfaces as a refusal', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "ROLE_FORBIDDEN: Your team role (Support) can't do this. Ask the account owner." } });
    const r = await setStoreNotifyAction(ID, true);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Support/);
  });

  it("another organisation's store → NOT_FOUND (same answer as no store)", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'NOT_FOUND: Store connection not found.' } });
    expect(await setStoreNotifyAction(ID, true)).toEqual({ ok: false, message: 'Store connection not found.' });
  });
});

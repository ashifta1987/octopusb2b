import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 364 · the gated tracking wake: no-op without claimable tasks, rate limit for the daily path, event wakes recorded. */
const rpc = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock('@/lib/trace', () => ({ traceLog: () => undefined }));
const { decideTrackingWake, runTrackingWake, wakeShopifyTrackingAfterShipping, TRACKING_WAKE_GAP_MIN } = await import('@/lib/dropship-push-wake');

const NOW = new Date('2026-12-11T12:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const st = (claimable: number, lastWakeMinAgo: number | null, source: string | null = 'event') => ({
  claimable, last_wake_at: lastWakeMinAgo === null ? null : ago(lastWakeMinAgo), last_source: lastWakeMinAgo === null ? null : source, last_recovery_at: null,
});

describe('decideTrackingWake', () => {
  it('nothing claimable → no wake, whatever the source', () => {
    expect(decideTrackingWake('cron', st(0, null), NOW)).toEqual({ wake: false, reason: 'no_tasks' });
    expect(decideTrackingWake('recovery', st(0, null), NOW)).toEqual({ wake: false, reason: 'no_tasks' });
  });
  it('daily cron: skips within the gap after any wake, wakes after it', () => {
    expect(TRACKING_WAKE_GAP_MIN).toBe(10);
    expect(decideTrackingWake('cron', st(2, 3), NOW)).toEqual({ wake: false, reason: 'recent_wake' });
    expect(decideTrackingWake('cron', st(2, 9.9), NOW)).toEqual({ wake: false, reason: 'recent_wake' });
    expect(decideTrackingWake('cron', st(2, 10), NOW)).toEqual({ wake: true });
    expect(decideTrackingWake('cron', st(2, null), NOW)).toEqual({ wake: true });
  });
  it('recovery: the database already rate-limited and recorded the wake → wake (does not trip on its own record)', () => {
    expect(decideTrackingWake('recovery', st(1, 0, 'recovery'), NOW)).toEqual({ wake: true });
  });
  it('garbage status is treated as nothing to do', () => {
    expect(decideTrackingWake('cron', { claimable: Number.NaN, last_wake_at: null, last_source: null, last_recovery_at: null }, NOW).wake).toBe(false);
  });
});

describe('runTrackingWake / event wake', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    rpc.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.SHOPIFY_APP_URL = 'https://app.example.com';
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = 's'.repeat(40);
  });
  afterEach(() => vi.unstubAllGlobals());
  const notes = () => rpc.mock.calls.filter((c) => c[0] === 'c1_shopify_tracking_wake_note').map((c) => c[1].p_source);

  it('no claimable task → no call to the app, nothing recorded', async () => {
    rpc.mockResolvedValueOnce({ data: st(0, null), error: null });
    expect(await runTrackingWake('cron')).toEqual({ woke: false, skipped: 'no_tasks', source: 'cron' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notes()).toEqual([]);
  });

  it('daily cron right after an event wake → skipped (rate limit)', async () => {
    rpc.mockResolvedValueOnce({ data: { ...st(3, 0), last_wake_at: new Date(Date.now() - 60_000).toISOString() }, error: null });
    expect(await runTrackingWake('cron')).toMatchObject({ woke: false, skipped: 'recent_wake' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('daily cron with work and no recent wake → wakes and records "cron"', async () => {
    rpc.mockResolvedValueOnce({ data: st(3, null), error: null }).mockResolvedValue({ data: null, error: null });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await runTrackingWake('cron')).toMatchObject({ woke: true, gated: true, source: 'cron' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://app.example.com/api/internal/tracking/run');
    expect(notes()).toEqual(['cron']);
  });

  it('recovery with work → wakes; the database already recorded it, so nothing is recorded twice', async () => {
    rpc.mockResolvedValueOnce({ data: { ...st(1, 0, 'recovery'), last_wake_at: new Date().toISOString() }, error: null });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await runTrackingWake('recovery')).toMatchObject({ woke: true, source: 'recovery' });
    expect(notes()).toEqual([]);
  });

  it('a refused wake is not recorded (recovery will retry)', async () => {
    rpc.mockResolvedValueOnce({ data: st(2, null), error: null });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect(await runTrackingWake('cron')).toMatchObject({ woke: false, status: 503 });
    expect(notes()).toEqual([]);
  });

  it('before migration 364 (status RPC missing) → the old unconditional wake', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'function not found' } });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await runTrackingWake('cron')).toMatchObject({ woke: true, gated: false });
  });

  it('event wake after shipping records "event" only when the app accepted it; bookkeeping errors never throw', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await wakeShopifyTrackingAfterShipping(2)).toEqual({ woke: true, status: 200 });
    expect(notes()).toEqual(['event']);
    rpc.mockReset();
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    expect(await wakeShopifyTrackingAfterShipping(2)).toEqual({ woke: false, status: 500 });
    expect(notes()).toEqual([]);
    rpc.mockRejectedValueOnce(new Error('db down'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await wakeShopifyTrackingAfterShipping(1)).toEqual({ woke: true, status: 200 });
  });
});

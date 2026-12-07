import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AfterShipAdapter, AfterShipError, aftershipStatus, eventsFromTracking, verifyAfterShipSignature } from '@/lib/integrations/aftership';

const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const tracking = {
  id: 'as_1', tracking_number: 'YT123456789CN', slug: 'yunexpress',
  checkpoints: [
    { checkpoint_time: '2026-12-01T10:00:00+08:00', message: 'Departed YunExpress Shenzhen hub', location: 'Shenzhen', tag: 'InTransit', subtag: 'InTransit_002' },
    { checkpoint_time: '2026-12-03T09:00:00+04:00', message: 'Delivered', city: 'Dubai', country_region_name: 'United Arab Emirates', tag: 'Delivered' },
    { checkpoint_time: 'not a date', message: 'skipped', tag: 'InTransit' },
  ],
};

describe('AfterShip · status mapping (PascalCase tags → lowercase enum, fail closed)', () => {
  it('maps every documented tag', () => {
    expect(aftershipStatus('InTransit')).toBe('in_transit');
    expect(aftershipStatus('OutForDelivery')).toBe('out_for_delivery');
    expect(aftershipStatus('Delivered')).toBe('delivered');
    expect(aftershipStatus('Exception')).toBe('exception');
    expect(aftershipStatus('AttemptFail')).toBe('exception');
    for (const t of ['AvailableForPickup', 'InfoReceived', 'Pending', 'Expired']) expect(aftershipStatus(t)).toBe('info');
  });
  it('there is no Returned tag: a return subtag on Exception / AttemptFail is checked first', () => {
    expect(aftershipStatus('Exception', 'Exception_011', 'Returned to sender')).toBe('returned');
    expect(aftershipStatus('AttemptFail', 'AttemptFail_003', 'Return to shipper')).toBe('returned');
  });
  it('unknown or raw tags never pass through', () => {
    expect(aftershipStatus('SomethingNew')).toBe('info');
    expect(aftershipStatus(undefined)).toBe('info');
    expect(aftershipStatus('in_transit')).toBe('info'); // already-lowercase input is not trusted either
  });
});

describe('AfterShip · events and webhook signature', () => {
  it('normalises checkpoints with stable ids; bad dates are dropped', () => {
    const t = eventsFromTracking(tracking)!;
    expect(t.id).toBe('as_1');
    expect(t.events).toHaveLength(2);
    expect(t.events[0]).toMatchObject({ trackingNo: 'YT123456789CN', status: 'in_transit', location: 'Shenzhen', occurredAt: '2026-12-01T02:00:00.000Z' });
    expect(t.events[1].location).toBe('Dubai, United Arab Emirates');
    expect(eventsFromTracking(tracking)!.events[0].providerEventId).toBe(t.events[0].providerEventId); // replay = same id
    expect(t.events[0].providerEventId).toMatch(/^aftership:as_1:[0-9a-f]{24}$/);
    expect(eventsFromTracking({ tracking_number: 'x' })).toBeNull();
  });
  it('verifies base64 HMAC-SHA256 of the raw body; rejects anything else', () => {
    const raw = JSON.stringify({ event: 'tracking_update', msg: tracking });
    const sig = crypto.createHmac('sha256', 's3cret').update(raw).digest('base64');
    expect(verifyAfterShipSignature(raw, sig, 's3cret')).toBe(true);
    expect(verifyAfterShipSignature(raw + ' ', sig, 's3cret')).toBe(false);
    expect(verifyAfterShipSignature(raw, sig, 'other')).toBe(false);
    expect(verifyAfterShipSignature(raw, null, 's3cret')).toBe(false);
    expect(verifyAfterShipSignature(raw, sig, '')).toBe(false);
  });
});

describe('AfterShip · adapter', () => {
  it('a sandbox or off account never calls AfterShip (no sandbox host exists)', () => {
    const f = vi.fn() as unknown as typeof fetch;
    expect(() => new AfterShipAdapter({ apiKey: 'k', mode: 'sandbox', fetchImpl: f })).toThrow(AfterShipError);
    expect(() => new AfterShipAdapter({ apiKey: 'k', mode: 'off', fetchImpl: f })).toThrow(/not in live mode/);
    expect(() => new AfterShipAdapter({ apiKey: '', mode: 'live', fetchImpl: f })).toThrow(/key/);
    expect(f).not.toHaveBeenCalled();
  });
  it('createTracking: flat body, as-api-key header, returns the id; onCall gets one record without the key', async () => {
    const f = answer(201, { meta: { code: 201 }, data: { id: 'as_9' } });
    const calls: unknown[] = [];
    const a = new AfterShipAdapter({ apiKey: 'key-123', mode: 'live', fetchImpl: f, onCall: (c) => void calls.push(c) });
    expect(await a.createTracking({ trackingNo: 'YT1', slug: 'yunexpress', orderRef: 'DSO-1' })).toEqual({ id: 'as_9', alreadyExisted: false });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://api.aftership.com/tracking/2026-07/trackings');
    expect((init as RequestInit).headers).toMatchObject({ 'as-api-key': 'key-123' });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ tracking_number: 'YT1', slug: 'yunexpress', order_id: 'DSO-1' });
    expect(JSON.stringify(calls)).not.toContain('key-123');
  });
  it('4003 already exists is success; the id is recovered by number when possible', async () => {
    const f = vi.fn(async (url: string) =>
      String(url).includes('?tracking_numbers=')
        ? new Response(JSON.stringify({ meta: { code: 200 }, data: { trackings: [{ id: 'as_old', tracking_number: 'YT1' }] } }))
        : new Response(JSON.stringify({ meta: { code: 4003, message: 'Tracking already exists.' } }), { status: 400 })) as unknown as typeof fetch;
    expect(await new AfterShipAdapter({ apiKey: 'k', mode: 'live', fetchImpl: f }).createTracking({ trackingNo: 'YT1' })).toEqual({ id: 'as_old', alreadyExisted: true });
  });
  it('errors: 429 rate limited and 5xx/network are retryable; other refusals are not', async () => {
    const err = async (f: typeof fetch) => new AfterShipAdapter({ apiKey: 'k', mode: 'live', fetchImpl: f }).fetchTrackingById('as_1').catch((e) => e as AfterShipError);
    expect(await err(answer(429, {}))).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(await err(answer(503, {}))).toMatchObject({ code: 'UNREACHABLE', retryable: true });
    expect(await err((async () => { throw new Error('down'); }) as unknown as typeof fetch)).toMatchObject({ code: 'UNREACHABLE' });
    expect(await err(answer(404, { meta: { code: 4004 } }))).toMatchObject({ code: 'NOT_FOUND', retryable: false });
    expect(await err(answer(400, { meta: { code: 4001, message: 'bad' } }))).toMatchObject({ code: 'REFUSED', retryable: false });
  });
  it('fetchTrackingById reads data or data.tracking', async () => {
    const a = new AfterShipAdapter({ apiKey: 'k', mode: 'live', fetchImpl: answer(200, { meta: { code: 200 }, data: { tracking } }) });
    expect((await a.fetchTrackingById('as_1')).events).toHaveLength(2);
    const b = new AfterShipAdapter({ apiKey: 'k', mode: 'live', fetchImpl: answer(200, { meta: { code: 200 }, data: tracking }) });
    expect((await b.fetchTrackingById('as_1')).trackingNo).toBe('YT123456789CN');
  });
});

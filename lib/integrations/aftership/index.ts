import crypto from 'node:crypto';
import { AfterShipError, type AfterShipCall, type AfterShipEvent, type AfterShipTracking, type TrackingStatus } from './types';

export { AfterShipError } from './types';
export type { AfterShipCall, AfterShipEvent, AfterShipTracking, TrackingStatus } from './types';

export const AFTERSHIP_BASE = 'https://api.aftership.com/tracking/2026-07';

/**
 * AfterShip PascalCase tag (+ subtag) → our lowercase status. Unknown tags fail closed to 'info' (shown to buyers as a
 * generic "Shipment update"), never passed through raw. There is no "Returned" tag: returns arrive as Exception /
 * AttemptFail with a return subtag, so the subtag (and its message) is checked first.
 */
export function aftershipStatus(tag: unknown, subtag?: unknown, subtagMessage?: unknown): TrackingStatus {
  const t = typeof tag === 'string' ? tag : '';
  const sub = `${typeof subtag === 'string' ? subtag : ''} ${typeof subtagMessage === 'string' ? subtagMessage : ''}`;
  if ((t === 'Exception' || t === 'AttemptFail') && /return/i.test(sub)) return 'returned';
  switch (t) {
    case 'Delivered':
      return 'delivered';
    case 'OutForDelivery':
      return 'out_for_delivery';
    case 'InTransit':
      return 'in_transit';
    case 'Exception':
    case 'AttemptFail':
      return 'exception';
    // AvailableForPickup has no buyer-safe equivalent in our enum ("out for delivery" would be wrong) → generic update
    case 'AvailableForPickup':
    case 'InfoReceived':
    case 'Pending':
    case 'Expired':
    default:
      return 'info';
  }
}

type Checkpoint = {
  checkpoint_time?: string; created_at?: string; message?: string; location?: string | null; city?: string | null;
  country_region_name?: string | null; tag?: string; subtag?: string; subtag_message?: string;
};
type RawTracking = { id?: string; tracking_number?: string; slug?: string | null; checkpoints?: Checkpoint[] };

/** Stable id per checkpoint, so replays and the reconcile job dedupe on tracking_events.provider_event_id. */
function checkpointId(trackingId: string, c: Checkpoint): string {
  const h = crypto.createHash('sha256').update(`${c.checkpoint_time ?? ''}|${c.tag ?? ''}|${c.subtag ?? ''}|${c.message ?? ''}|${c.location ?? ''}`).digest('hex').slice(0, 24);
  return `aftership:${trackingId}:${h}`;
}

/** AfterShip tracking object (API `data` or webhook `msg`) → normalised events. */
export function eventsFromTracking(raw: unknown): AfterShipTracking | null {
  const t = raw as RawTracking | null;
  if (!t || typeof t.id !== 'string' || typeof t.tracking_number !== 'string') return null;
  const events: AfterShipEvent[] = (Array.isArray(t.checkpoints) ? t.checkpoints : [])
    .filter((c) => typeof c?.checkpoint_time === 'string' && !Number.isNaN(Date.parse(c.checkpoint_time)))
    .map((c) => ({
      providerEventId: checkpointId(t.id!, c),
      trackingNo: t.tracking_number!,
      status: aftershipStatus(c.tag, c.subtag, c.subtag_message),
      description: typeof c.message === 'string' && c.message.trim() ? c.message.trim().slice(0, 500) : null,
      location: (c.location || [c.city, c.country_region_name].filter(Boolean).join(', ') || null)?.slice(0, 200) ?? null,
      occurredAt: new Date(c.checkpoint_time!).toISOString(),
    }));
  return { id: t.id, trackingNo: t.tracking_number, slug: typeof t.slug === 'string' ? t.slug : null, events };
}

/** Webhook signature: `aftership-hmac-sha256` = base64(HMAC-SHA256(raw body, secret)), compared in constant time. */
export function verifyAfterShipSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  const given = Buffer.from(header, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * Outbound adapter. Constructed only for a LIVE integration with a key: there is no AfterShip sandbox host, so a
 * sandbox account must never call it (it would register a real, billable tracking). `onCall` lets the caller write one
 * integration_logs row per call.
 */
export class AfterShipAdapter {
  constructor(
    private readonly opts: { apiKey: string; mode: 'live' | 'sandbox' | 'off'; fetchImpl?: typeof fetch; onCall?: (c: AfterShipCall) => void | Promise<void> },
  ) {
    if (opts.mode !== 'live') throw new AfterShipError('SANDBOX', 'AfterShip is not in live mode: no call is made (there is no AfterShip sandbox).');
    if (!opts.apiKey) throw new AfterShipError('NOT_CONFIGURED', 'The AfterShip API key is not set on the server.');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ code: number; data: T; message?: string }> {
    const started = Date.now();
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(`${AFTERSHIP_BASE}${path}`, {
        method,
        headers: { 'as-api-key': this.opts.apiKey, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      await this.opts.onCall?.({ endpoint: `${method} ${path}`, status: 0, durationMs: Date.now() - started, request: body });
      throw new AfterShipError('UNREACHABLE', 'AfterShip did not answer.');
    }
    const json = (await res.json().catch(() => null)) as { meta?: { code?: number; message?: string }; data?: T } | null;
    await this.opts.onCall?.({ endpoint: `${method} ${path.replace(/\/trackings\/[^/?]+/, '/trackings/{id}')}`, status: res.status, durationMs: Date.now() - started, request: body, response: json });
    const code = Number(json?.meta?.code ?? res.status);
    if (res.status === 429) throw new AfterShipError('RATE_LIMITED', 'AfterShip rate limit reached.', 429);
    if (res.status >= 500) throw new AfterShipError('UNREACHABLE', `AfterShip error ${res.status}.`, res.status);
    return { code, data: (json?.data ?? null) as T, message: json?.meta?.message };
  }

  /** Register a tracking. 4003 (already exists) is success: the id is then looked up by number (best effort). */
  async createTracking(p: { trackingNo: string; slug?: string | null; orderRef?: string | null }): Promise<{ id: string | null; alreadyExisted: boolean }> {
    const body: Record<string, string> = { tracking_number: p.trackingNo };
    if (p.slug) body.slug = p.slug;
    if (p.orderRef) body.order_id = p.orderRef;
    const r = await this.call<{ id?: string; tracking?: { id?: string } }>('POST', '/trackings', body);
    if (r.code === 4003) {
      // AfterShip documents GET /trackings/{id} as the read; the list filter by number is used only to recover the id
      // after a lost create response. Not verified against a live account — if it returns nothing, the id stays empty
      // and the shipment is logged for a manual look rather than retried in a loop.
      const id = await this.findIdByNumber(p.trackingNo, p.slug ?? null).catch(() => null);
      return { id, alreadyExisted: true };
    }
    if (r.code === 404 || r.code === 4004) throw new AfterShipError('NOT_FOUND', r.message ?? 'Not found.', 404);
    if (r.code < 200 || r.code >= 300) throw new AfterShipError('REFUSED', `AfterShip refused: ${String(r.message ?? r.code).slice(0, 200)}`, r.code);
    const id = r.data?.id ?? r.data?.tracking?.id ?? null;
    if (!id) throw new AfterShipError('REFUSED', 'AfterShip created the tracking but returned no id.');
    return { id, alreadyExisted: false };
  }

  private async findIdByNumber(trackingNo: string, slug: string | null): Promise<string | null> {
    const q = new URLSearchParams({ tracking_numbers: trackingNo });
    if (slug) q.set('slug', slug);
    const r = await this.call<{ trackings?: { id?: string; tracking_number?: string }[] }>('GET', `/trackings?${q.toString()}`);
    const hit = (r.data?.trackings ?? []).find((t) => t.tracking_number === trackingNo);
    return hit?.id ?? null;
  }

  async fetchTrackingById(id: string): Promise<AfterShipTracking> {
    const r = await this.call<unknown>('GET', `/trackings/${encodeURIComponent(id)}`);
    if (r.code === 404 || r.code === 4004) throw new AfterShipError('NOT_FOUND', 'AfterShip has no tracking with that id.', 404);
    if (r.code < 200 || r.code >= 300) throw new AfterShipError('REFUSED', `AfterShip refused: ${String(r.message ?? r.code).slice(0, 200)}`, r.code);
    const data = r.data as { tracking?: unknown } | null;
    const t = eventsFromTracking(data && typeof data === 'object' && 'tracking' in data ? data.tracking : data);
    if (!t) throw new AfterShipError('REFUSED', 'AfterShip returned an unreadable tracking.');
    return t;
  }

  /** "Test connection": a read that needs a valid key. 401/403 = bad key; anything else answered = key accepted. */
  async validateCredentials(): Promise<{ ok: boolean; message: string }> {
    try {
      const r = await this.call<unknown>('GET', '/trackings?limit=1');
      if (r.code === 401 || r.code === 403) return { ok: false, message: 'AfterShip refused the API key.' };
      return { ok: true, message: 'AfterShip accepted the API key.' };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'AfterShip could not be reached.' };
    }
  }
}

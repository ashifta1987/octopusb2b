import { describe, expect, it } from 'vitest';
import { runTasks, shipmentFromTask, toStoreTask, type RuntimeDeps } from '@/lib/connectors/runtime';
import { shopifyTrackingInfo } from '@/lib/connectors/shopify-tracking';
import type { ConnectionRef, Connector, StoreTask } from '@/lib/connectors/types';

const ORG = '11111111-1111-4111-8111-111111111111';
const CONN = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://www.hostoctopus.com';
const TOKEN = 'a1b2c3d4'.repeat(4);

const conn: ConnectionRef = {
  id: CONN,
  orgId: ORG,
  platform: 'woocommerce',
  shopDomain: 'shop.example.com',
  storeUrl: 'https://shop.example.com',
};

function makeTask(over: Record<string, unknown> = {}) {
  return {
    id: 't-w9',
    action: 'update_tracking' as const,
    attempts: 1,
    store_order_id: 'so-orig-1',
    org_id: ORG,
    channel: 'woocommerce',
    store_connection_id: CONN,
    external_order_id: '9001',
    external_order_name: '#9001',
    order_number: 'DSO-100901',
    detail: {},
    ...over,
  };
}

function makeDeps(opts: {
  tasks: unknown[];
  trackingCompany?: string;
  carrierTrackingNumbers?: (soId: string, reshipId?: string | null) => Promise<string[]>;
}) {
  const sent: unknown[] = [];
  const doneCalls: Record<string, unknown>[] = [];
  const fakeConnector = {
    id: 'woocommerce',
    name: 'WooCommerce',
    status: () => 'ready',
    missingEnv: () => [],
    sendTracking: (async (_c, s) => {
      sent.push(s);
      return { ok: true };
    }) as Connector['sendTracking'],
  } as unknown as Connector;

  const deps: RuntimeDeps = {
    rpc: async (fn, args = {}) => {
      if (fn === 'c1_task_claim') return opts.tasks;
      if (fn === 'c1_task_done') doneCalls.push(args);
      return null;
    },
    getConnector: () => fakeConnector,
    loadConnection: async () => conn,
    trackingCompany: async () => opts.trackingCompany ?? 'Other',
    origin: ORIGIN,
    ...(opts.carrierTrackingNumbers ? { carrierTrackingNumbers: opts.carrierTrackingNumbers } : {}),
  };

  return { deps, sent, doneCalls };
}

describe('W9 · store tracking branded link & white-label runtime checks', () => {
  it('reproduces pre-319 broken payloads: legacy partner-shipped {tracking:[...]} and premature reship {reship_store_order_id,case} fail with "No tracking number yet." and send nothing', async () => {
    const legacyPartner = makeTask({
      id: 't-legacy-partner',
      detail: { tracking: [{ carrier: '4px', tracking_no: '4PX3000123456CN' }] },
    });
    const legacyReship = makeTask({
      id: 't-legacy-reship',
      detail: { reship_store_order_id: 'so-reship-1', case: 'DSC-00001' },
    });

    // shipmentFromTask ignores legacy {tracking} and yields empty numbers + null URL
    const s1 = shipmentFromTask(toStoreTask(legacyPartner as never), 'Other', ORIGIN);
    expect(s1.trackingNumbers).toEqual([]);
    expect(s1.trackingUrl).toBeNull();

    const s2 = shipmentFromTask(toStoreTask(legacyReship as never), 'Other', ORIGIN);
    expect(s2.trackingNumbers).toEqual([]);
    expect(s2.trackingUrl).toBeNull();

    const h = makeDeps({ tasks: [legacyPartner, legacyReship] });
    const res = await runTasks(h.deps);
    expect(res).toMatchObject({ picked: 2, ok: 0, failed: 2 });
    expect(h.sent).toHaveLength(0);
    expect(h.doneCalls).toEqual([
      { p_id: 't-legacy-partner', p_ok: false, p_error: 'No tracking number yet.' },
      { p_id: 't-legacy-reship', p_ok: false, p_error: 'No tracking number yet.' },
    ]);
  });

  it('maps post-319 partner-shipped and reship update_tracking payloads to our SHP-/WS- references, Other company, and /t/<token>', async () => {
    const partnerTask = makeTask({
      id: 't-partner',
      detail: {
        tracking_token: TOKEN,
        tracking_numbers: ['SHP-1042'],
        carrier: '4px',
        shipped_at: '2026-12-06T12:00:00Z',
      },
    });
    const reshipTask = makeTask({
      id: 't-reship',
      detail: {
        wh_order_code: 'WO-000888',
        tracking_token: TOKEN,
        tracking_numbers: ['WS-000888'],
        carrier: 'yunexpress',
        shipped_at: '2026-12-06T13:00:00Z',
        reship_store_order_id: 'so-reship-1',
      },
    });

    const h = makeDeps({
      tasks: [partnerTask, reshipTask],
      carrierTrackingNumbers: async () => ['4PX3000123456CN', 'YT8889990001'],
    });
    const res = await runTasks(h.deps);
    expect(res).toMatchObject({ picked: 2, ok: 2, failed: 0 });
    expect(h.sent).toEqual([
      {
        storeOrderNumber: 'DSO-100901',
        externalOrderId: '9001',
        externalOrderName: '#9001',
        trackingNumbers: ['SHP-1042'],
        trackingCompany: 'Other',
        trackingUrl: `${ORIGIN}/t/${TOKEN}`,
        shippedAt: '2026-12-06T12:00:00Z',
      },
      {
        storeOrderNumber: 'DSO-100901',
        externalOrderId: '9001',
        externalOrderName: '#9001',
        trackingNumbers: ['WS-000888'],
        trackingCompany: 'Other',
        trackingUrl: `${ORIGIN}/t/${TOKEN}`,
        shippedAt: '2026-12-06T13:00:00Z',
      },
    ]);

    const shopifyInfo = shopifyTrackingInfo(shipmentFromTask(toStoreTask(partnerTask as never), 'Other', ORIGIN));
    expect(shopifyInfo).toEqual({
      company: 'Other',
      number: 'SHP-1042',
      numbers: ['SHP-1042'],
      url: `${ORIGIN}/t/${TOKEN}`,
      urls: [`${ORIGIN}/t/${TOKEN}`],
    });
  });

  it('defense in depth: always builds trackingUrl from /t/<token> (never url_template) and strips known carrier tracking numbers', async () => {
    const withUrlTemplate = toStoreTask(
      makeTask({
        detail: {
          tracking_token: ` ${TOKEN} `,
          tracking_numbers: ['SHP-1042', '4PX3000123456CN'],
          url_template: 'https://track.4px.com/#/result/0/{tracking}',
          tracking_url: 'https://track.4px.com/bad',
        },
      }) as never,
    );
    const blocked = new Set(['4px3000123456cn']);
    const s = shipmentFromTask(withUrlTemplate, 'Other', ORIGIN, blocked);
    expect(s.trackingUrl).toBe(`${ORIGIN}/t/${TOKEN}`);
    expect(s.trackingNumbers).toEqual(['SHP-1042']);

    // If a buggy task ONLY has raw carrier numbers (even with a valid token), runTasks refuses to send it
    const rawOnly = makeTask({
      id: 't-raw-only',
      detail: {
        tracking_token: TOKEN,
        tracking_numbers: ['4PX3000123456CN'],
        reship_store_order_id: 'so-reship-99',
      },
    });
    let capturedReshipArg: string | null | undefined;
    const h = makeDeps({
      tasks: [rawOnly],
      carrierTrackingNumbers: async (_so, reshipId) => {
        capturedReshipArg = reshipId;
        return ['4PX3000123456CN'];
      },
    });
    const res = await runTasks(h.deps);
    expect(capturedReshipArg).toBe('so-reship-99');
    expect(res).toMatchObject({ picked: 1, ok: 0, failed: 1 });
    expect(h.sent).toHaveLength(0);
    expect(h.doneCalls[0]).toMatchObject({ p_id: 't-raw-only', p_ok: false, p_error: 'Refused raw carrier tracking number.' });
  });

  it('preserves buyer_collects (collected: true) own courier reference even when carrierTrackingNumbers is wired', async () => {
    const selfCollect = makeTask({
      id: 't-collect',
      action: 'send_tracking',
      detail: {
        wh_order_code: 'WO-000999',
        tracking_token: null,
        tracking_numbers: ['BUYER-AWB-123'],
        carrier: 'Buyer Courier',
        collected: true,
        shipped_at: '2026-12-06T14:00:00Z',
      },
    });
    const h = makeDeps({
      tasks: [selfCollect],
      trackingCompany: 'Buyer Courier',
      carrierTrackingNumbers: async () => ['BUYER-AWB-123'],
    });
    const res = await runTasks(h.deps);
    expect(res).toMatchObject({ picked: 1, ok: 1, failed: 0 });
    expect(h.sent[0]).toMatchObject({
      trackingNumbers: ['BUYER-AWB-123'],
      trackingUrl: null,
    });
  });

  it('handles whitespace-only tracking_token safely as null', () => {
    const task: StoreTask = toStoreTask(
      makeTask({
        detail: { tracking_token: '   ', tracking_numbers: ['SHP-1'] },
      }) as never,
    );
    expect(shipmentFromTask(task, 'Other', ORIGIN).trackingUrl).toBeNull();
  });
});

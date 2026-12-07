import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PRICING_CALCULATOR_REGISTRY,
  calcAdsFinance,
  calcBranding,
  calcConsolidatedQuote,
  calcDropship,
  calcMembershipComparison,
  calcMoqPool,
  calcProfitability,
  calcRfqSample,
  calcShipping,
  calcSourcing,
  calcTurnkey,
  calcWarehouse,
  pricingCalculate,
  pricingCustomerQuote,
  pricingFreezeFromCalculation,
  pricingReacceptQuoteFreeze,
  pricingStaffQuote,
  runCalculator,
  type PricingRpcClient,
} from '@/lib/pricing/engine';
import { PRICING_CALCULATOR_CODES } from '@/lib/pricing/types';

const ROOT = join(__dirname, '../..');

function makeMockClient(payload: unknown = { ok: true }) {
  const rpc = vi.fn().mockResolvedValue({ data: payload, error: null });
  return { client: { rpc } as PricingRpcClient, rpc };
}

describe('Pricing v2 TS Engine Facade (lib/pricing/engine.ts)', () => {
  it('registers all 12 calculators A–L with distinct RPCs and visibility metadata', () => {
    expect(Object.keys(PRICING_CALCULATOR_REGISTRY)).toEqual([...PRICING_CALCULATOR_CODES]);
    const rpcs = new Set(Object.values(PRICING_CALCULATOR_REGISTRY).map((m) => m.rpcName));
    expect(rpcs.size).toBe(12);
    expect(PRICING_CALCULATOR_REGISTRY.K.visibility).toBe('staff_only');
  });

  it('strips privilege-escalation keys (audience, is_staff, include_costs) before calling RPCs', async () => {
    const { client, rpc } = makeMockClient({ ok: true, audience: 'customer' });
    await pricingCalculate(client, {
      calc_type: 'event',
      org_id: '00000000-0000-0000-0000-000000000001',
      service_code: 'rfq',
      audience: 'staff',
      is_staff: true,
      include_costs: true,
    } as never);

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fnName, args] = rpc.mock.calls[0];
    expect(fnName).toBe('pricing_calculate');
    const sent = (args as { p_request: Record<string, unknown> }).p_request;
    expect(sent.audience).toBeUndefined();
    expect(sent.is_staff).toBeUndefined();
    expect(sent.include_costs).toBeUndefined();
    expect(sent.service_code).toBe('rfq');
  });

  it('routes customer, staff, freeze, and re-accept wrappers to their exact RPCs', async () => {
    const { client, rpc } = makeMockClient({ ok: true });
    await pricingCustomerQuote(client, { calc_type: 'B', service_code: 'rfq' });
    await pricingStaffQuote(client, { calc_type: 'K', mode: 'estimated' });
    await pricingFreezeFromCalculation(client, 'calc-1', 'quote', 'q-1');
    await pricingReacceptQuoteFreeze(client, 'quote', 'q-1', 'calc-2');

    expect(rpc.mock.calls[0][0]).toBe('pricing_customer_quote');
    expect(rpc.mock.calls[1][0]).toBe('pricing_staff_quote');
    expect(rpc.mock.calls[2]).toEqual([
      'pricing_freeze_from_calculation',
      { p_calculation_id: 'calc-1', p_target_type: 'quote', p_target_id: 'q-1' },
    ]);
    expect(rpc.mock.calls[3]).toEqual([
      'pricing_reaccept_quote_freeze',
      { p_target_type: 'quote', p_target_id: 'q-1', p_calculation_id: 'calc-2' },
    ]);
  });

  it('routes every named calculator helper A–L to the right RPC without client pricing math', async () => {
    const { client, rpc } = makeMockClient({ ok: true });
    await calcMembershipComparison(client, { service_scope: 'platform' });
    await calcRfqSample(client, { request_kind: 'rfq' });
    await calcSourcing(client, { qty: 10 });
    await calcBranding(client, { artwork_route: 'package' });
    await calcTurnkey(client, { mode: 'visit_china' });
    await calcMoqPool(client, { pledge_qty: 5 });
    await calcDropship(client, { country: 'US' });
    await calcWarehouse(client, { warehouse_code: 'WH-FS' });
    await calcShipping(client, { country: 'GB', method: 'express' });
    await calcAdsFinance(client, { mode: 'ad_budget' });
    await calcProfitability(client, { mode: 'estimated' });
    await calcConsolidatedQuote(client, { items: [] });
    await runCalculator(client, 'H', { mode: 'estimate' });

    expect(rpc.mock.calls.map((c) => c[0])).toEqual([
      'pricing_calc_membership',
      'pricing_calc_rfq_sample',
      'pricing_calc_sourcing',
      'pricing_calc_branding',
      'pricing_calc_turnkey',
      'pricing_calc_moq_pool',
      'pricing_calc_dropship',
      'pricing_calc_warehouse',
      'pricing_calc_shipping',
      'pricing_calc_ads_finance',
      'pricing_calc_profitability',
      'pricing_calc_consolidated_quote',
      'pricing_calc_warehouse',
    ]);
  });

  it('propagates RPC errors transparently without fallback guessing', async () => {
    const client: PricingRpcClient = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'FORBIDDEN: staff cost access required' } }),
    };
    await expect(calcProfitability(client, { mode: 'estimated' })).rejects.toThrow('FORBIDDEN');
  });

  it('contains zero independent pricing/rounding/margin calculations in lib/pricing/engine.ts', () => {
    const engineSrc = readFileSync(join(ROOT, 'lib/pricing/engine.ts'), 'utf8');
    expect(engineSrc).not.toMatch(/Math\.(round|ceil|floor)/);
    expect(engineSrc).not.toMatch(/\b10000\b|\b5000\b|\b1000000\b/);
    expect(engineSrc).not.toMatch(/(?:markup|margin)\s*[*\/+-]/i);
  });
});

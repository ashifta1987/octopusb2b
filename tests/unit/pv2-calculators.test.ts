import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  CALCULATOR_LIST,
  CALCULATOR_SPECS,
  CUSTOMER_CALCULATOR_LIST,
  formatMinorToMajorString,
  formatMoneyMinor,
  getCalculatorSpec,
  getDefaultInputs,
  parseMajorToMinor,
  parseMoneyInput,
} from '@/lib/pricing/calculators';
import { PRICING_CALCULATOR_REGISTRY } from '@/lib/pricing/engine';
import {
  assertCustomerSafePayload,
  scanJsonForCustomerLeaks,
  scanRenderedHtmlForCustomerLeaks,
} from '@/lib/pricing/leak-scan';
import { PRICING_CALCULATOR_CODES, PRICING_DEPARTMENTS } from '@/lib/pricing/types';

const ROOT = join(__dirname, '../..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walkTs(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walkTs(abs, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(abs);
  }
  return out;
}

describe('Pricing v2 Calculator Registry (A–L)', () => {
  it('registers all 12 calculators A–L with matching RPCs, departments, and built/pending flags', () => {
    expect(CALCULATOR_LIST.map((c) => c.code)).toEqual([...PRICING_CALCULATOR_CODES]);

    for (const code of PRICING_CALCULATOR_CODES) {
      const spec = CALCULATOR_SPECS[code];
      expect(spec.rpcName).toBe(PRICING_CALCULATOR_REGISTRY[code].rpcName);
      expect(PRICING_DEPARTMENTS).toContain(spec.department);
      expect(getCalculatorSpec(code)).toBe(spec);
      expect(getCalculatorSpec(spec.slug)).toBe(spec);
    }

    for (const code of ['A', 'B', 'C', 'D', 'E', 'F'] as const) {
      expect(CALCULATOR_SPECS[code].buildStatus).toBe('built');
    }
    for (const code of ['G', 'H', 'I', 'J', 'K', 'L'] as const) {
      expect(['built', 'pending']).toContain(CALCULATOR_SPECS[code].buildStatus);
    }

    // Staff-only K must never appear in customer directory
    expect(CALCULATOR_SPECS.K.audience).toBe('staff');
    expect(CUSTOMER_CALCULATOR_LIST.some((c) => c.code === 'K')).toBe(false);
    expect(CUSTOMER_CALCULATOR_LIST.map((c) => c.code)).toEqual([
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
      'H',
      'I',
      'J',
      'L',
    ]);
  });

  it('handles major/minor conversions cleanly without floating point drift or NULL-to-0 coercion', () => {
    expect(parseMajorToMinor('12.50', 'USD')).toBe(1250);
    expect(parseMajorToMinor('1.255', 'KWD')).toBe(1255);
    expect(parseMajorToMinor('1.255', 'USD')).toBeNull();
    expect(parseMajorToMinor('500', 'JPY')).toBe(500);
    expect(parseMajorToMinor('500.5', 'JPY')).toBeNull();
    expect(parseMajorToMinor('-10', 'USD')).toBeNull();

    expect(formatMinorToMajorString(1250, 'USD')).toBe('12.50');
    expect(formatMinorToMajorString(1255, 'KWD')).toBe('1.255');
    expect(formatMinorToMajorString(500, 'JPY')).toBe('500');

    expect(formatMoneyMinor(0, 'USD')).toContain('0.00');
    expect(formatMoneyMinor(null, 'USD')).toBe('—');
    expect(formatMoneyMinor(1255, 'KWD')).toBe('KWD 1.255');

    // Empty input stays null (UNSET), explicit 0 stays 0 (FREE)
    expect(parseMoneyInput('', 'USD', 'minor')).toEqual({ empty: true, value: null });
    expect(parseMoneyInput('0', 'USD', 'minor')).toEqual({ empty: false, value: 0 });
    expect(parseMoneyInput('-5', 'USD', 'minor')).toHaveProperty('error');
  });

  it('validates inputs strictly and strips staff-only fields for customer payloads', () => {
    const specC = CALCULATOR_SPECS.C;
    const defaultsC = getDefaultInputs(specC);
    const badCountry = specC.validateInputs({ ...defaultsC, country: 'USA' }, { isStaff: false });
    expect(badCountry.ok).toBe(false);

    const badQty = specC.validateInputs({ ...defaultsC, qty: '0' }, { isStaff: false });
    expect(badQty.ok).toBe(false);

    const custValid = specC.validateInputs(
      { ...defaultsC, qty: 25, order_value_minor: '5000', supplier_cost_minor: '1000', markup_bp: '2000', country: 'ae' },
      { isStaff: false },
    );
    expect(custValid.ok).toBe(true);
    if (custValid.ok) {
      expect(custValid.value.country).toBe('AE');
      expect(custValid.value.supplier_cost_minor).toBeUndefined();
      expect(custValid.value.markup_bp).toBeUndefined();
      const payload = specC.buildRpcPayload(custValid.value, { isStaff: false });
      expect(payload.supplier_cost_minor).toBeUndefined();
      expect(payload.markup_bp).toBeUndefined();
    }

    const staffValid = specC.validateInputs(
      { ...defaultsC, qty: 25, supplier_cost_minor: '1000', markup_bp: '2000' },
      { isStaff: true },
    );
    expect(staffValid.ok).toBe(true);
    if (staffValid.ok) {
      const payload = specC.buildRpcPayload(staffValid.value, { isStaff: true });
      expect(payload.supplier_cost_minor).toBe(1000);
      expect(payload.markup_bp).toBe(2000);
    }

    // Calculator E date range validation
    const specE = CALCULATOR_SPECS.E;
    const badDates = specE.validateInputs(
      { ...getDefaultInputs(specE), mode: 'visit_china', start_on: '2027-05-10', end_on: '2027-05-05' },
      { isStaff: false },
    );
    expect(badDates.ok).toBe(false);
  });
});

describe('Pricing v2 Customer Leak Scanner (lib/pricing/leak-scan.ts)', () => {
  it('flags forbidden keys, INTERNAL_COST, non-empty staff_only_details, and carrier names in JSON', () => {
    const clean = {
      ok: true,
      calc_code: 'C',
      audience: 'customer',
      currency: 'USD',
      lines: [
        { code: 'goods', label: 'Goods subtotal', rate_status: 'FIXED', display_state: 'FREE', amount_minor: 0 },
        { code: 'commission', label: 'Commission', rate_status: 'UNSET', display_state: 'QUOTE_REQUIRED', amount_minor: null },
      ],
      staff_only_details: {},
      requires_quote: true,
    };
    expect(scanJsonForCustomerLeaks(clean)).toEqual([]);
    expect(() => assertCustomerSafePayload(clean)).not.toThrow();

    const leaky = {
      ...clean,
      staff_only_details: { supplier_cost_minor: 500, markup_bp: 1200 },
      lines: [
        ...clean.lines,
        { code: 'internal', rate_status: 'INTERNAL_COST', amount_minor: 200 },
        { code: 'ship', label: 'YunExpress express', carrier_code: 'yunexpress', margin_bp: 500 },
      ],
    };
    const leaks = scanJsonForCustomerLeaks(leaky);
    expect(leaks.some((l) => l.includes('staff_only_details'))).toBe(true);
    expect(leaks.some((l) => l.includes('INTERNAL_COST'))).toBe(true);
    expect(leaks.some((l) => l.includes('carrier_code'))).toBe(true);
    expect(leaks.some((l) => l.includes('margin_bp'))).toBe(true);
    expect(() => assertCustomerSafePayload(leaky)).toThrow('CUSTOMER_LEAK_BLOCKED');
  });

  it('scans rendered HTML, RSC payloads, and gated preview sections for forbidden keys and amounts', () => {
    const cleanGatedHtml = `<section data-testid="calculator-gated-C"><h3>Sourcing</h3><span>Preview / Available at launch</span></section>`;
    expect(
      scanRenderedHtmlForCustomerLeaks(cleanGatedHtml, {
        expectGatedText: 'Preview / Available at launch',
        calculatorSectionHtml: cleanGatedHtml,
      }),
    ).toEqual([]);

    const leakyHtml = `<script>self.__next_f.push([1,"{\\"supplier_cost_minor\\":500,\\"rate_status\\":\\"INTERNAL_COST\\"}"])</script>`;
    const htmlLeaks = scanRenderedHtmlForCustomerLeaks(leakyHtml);
    expect(htmlLeaks.length).toBeGreaterThanOrEqual(2);

    const leakyGatedSection = `<section>Preview / Available at launch US\u0024 45.00</section>`;
    const gatedLeaks = scanRenderedHtmlForCustomerLeaks(leakyGatedSection, {
      expectGatedText: 'Preview / Available at launch',
      calculatorSectionHtml: leakyGatedSection,
    });
    expect(gatedLeaks.some((l) => l.includes('numeric currency breakdown'))).toBe(true);
  });
});

describe('Pricing v2 Calculator Auth, Routes & Bundle Isolation', () => {
  it('ensures staff and customer calculator routes exist in both Classic and ODS trees with proper guards', () => {
    const staffPages = [
      'admin/pricing/calculators/page.tsx',
      'admin/pricing/calculators/[code]/page.tsx',
    ];
    for (const p of staffPages) {
      expect(existsSync(join(ROOT, 'app', p))).toBe(true);
      expect(existsSync(join(ROOT, 'app/ods', p))).toBe(true);
      expect(src(`app/${p}`)).toContain('requirePricingStaff(');
      expect(src(`app/ods/${p}`)).toContain(`from '@/app/${p.replace(/\.tsx$/, '')}'`);
    }

    const custPages = [
      'account/calculators/page.tsx',
      'account/calculators/[code]/page.tsx',
    ];
    for (const p of custPages) {
      expect(existsSync(join(ROOT, 'app', p))).toBe(true);
      expect(existsSync(join(ROOT, 'app/ods', p))).toBe(true);
      expect(src(`app/${p}`)).toContain('requireCustomer(');
      expect(src(`app/ods/${p}`)).toContain('requireAccount(');
    }

    // Customer detail routes refuse staff-only calculator K
    expect(src('app/account/calculators/[code]/page.tsx')).toContain("spec.audience === 'staff'");
    expect(src('app/ods/account/calculators/[code]/page.tsx')).toContain("spec.audience === 'staff'");
  });

  it('enforces server-side permissions in customer and staff calculator actions', () => {
    const custActions = src('app/account/calculators/actions.ts');
    expect(custActions).toContain("spec.audience === 'staff'");
    expect(custActions).toContain('isDepartmentSwitchOpen(');
    expect(custActions).toContain('Preview / Available at launch');
    expect(custActions).toContain('pricingCustomerQuote(');
    expect(custActions).toContain('assertCustomerSafePayload(');
    expect(custActions).not.toContain('pricingStaffQuote');

    const staffActions = src('app/admin/pricing/calculators/actions.ts');
    const exportsCount = [...staffActions.matchAll(/export async function (\w+)/g)].length;
    const guardsCount = (staffActions.match(/requirePricingAction\(/g) ?? []).length;
    expect(exportsCount).toBeGreaterThanOrEqual(4);
    expect(guardsCount).toBeGreaterThanOrEqual(exportsCount);
  });

  it('customer calculator UI components never import staff/admin modules or contain price literals', () => {
    const custSafeFiles = [
      'lib/pricing/calculators.ts',
      'lib/pricing/leak-scan.ts',
      'lib/pricing/calculator-server.ts',
      'components/pricing/calculator-shell.tsx',
      'components/pricing/customer-calculator-panel.tsx',
      'components/pricing/calculator-embed.tsx',
      'components/pricing/calculator-embed-loader.tsx',
      'app/account/calculators/actions.ts',
    ];
    const forbiddenAdminImport = /@\/(?:app\/admin\/pricing|components\/pricing\/staff-|lib\/pricing\/(?:guard|metadata|versions))/;
    for (const rel of custSafeFiles) {
      expect(forbiddenAdminImport.test(src(rel)), rel).toBe(false);
    }

    const literalPrice = /(?:US\u0024|\$\s*\d+(?:\.\d{2})?)/;
    for (const abs of [
      ...walkTs(join(ROOT, 'lib/pricing')),
      ...walkTs(join(ROOT, 'components/pricing')),
      ...walkTs(join(ROOT, 'app/admin/pricing/calculators')),
      ...walkTs(join(ROOT, 'app/account/calculators')),
    ]) {
      expect(literalPrice.test(readFileSync(abs, 'utf8')), abs).toBe(false);
    }
  });
});

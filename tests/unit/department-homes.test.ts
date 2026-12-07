/**
 * Department homes (moves only): screens moved to the department that owns them — Shipping (/office/shipping/*) and
 * Warehouse (/office/warehouse/fees). Checks the route map, the redirects, that each guard travelled with its page in
 * both UI trees, and that nothing outside next.config.ts still links to an old path.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// old → new, the guard (and its `next` argument) each page keeps
const MOVES: { from: string; to: string; guard: string }[] = [
  { from: '/office/dropship/rates', to: '/office/shipping/rates', guard: "requireFeesRatesDutyStaff('/office/shipping/rates')" },
  { from: '/office/warehouse/carriers', to: '/office/shipping/carriers', guard: "requireWarehouseStaff('/office/shipping/carriers')" },
  { from: '/office/warehouse/dispatch', to: '/office/shipping/dispatch', guard: "requireWarehouseStaff('/office/shipping/dispatch')" },
  { from: '/office/warehouse/b2b-shipments', to: '/office/shipping/b2b-shipments', guard: "requireStaff('orders', 'view'" },
  { from: '/office/dropship/fees', to: '/office/warehouse/fees', guard: "requireFeesRatesDutyStaff('/office/warehouse/fees')" },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(abs);
  }
  return out;
}

describe('department homes', () => {
  it('each moved page exists at its new path in both trees and not at its old one', () => {
    for (const m of MOVES) {
      expect(existsSync(join(ROOT, 'app', m.to, 'page.tsx')), m.to).toBe(true);
      expect(existsSync(join(ROOT, 'app/ods', m.to, 'page.tsx')), `ods ${m.to}`).toBe(true);
      expect(existsSync(join(ROOT, 'app', m.from)), m.from).toBe(false);
      expect(existsSync(join(ROOT, 'app/ods', m.from)), `ods ${m.from}`).toBe(false);
    }
    // not moved: 3PL client rates
    expect(existsSync(join(ROOT, 'app/office/warehouse/rates/page.tsx'))).toBe(true);
    expect(existsSync(join(ROOT, 'app/ods/office/warehouse/rates/page.tsx'))).toBe(true);
  });

  it('the guard travelled with each page (both trees)', () => {
    for (const m of MOVES) {
      expect(src(`app${m.to}/page.tsx`), m.to).toContain(m.guard);
      expect(src(`app/ods${m.to}/page.tsx`), `ods ${m.to}`).toContain(m.guard);
    }
    expect(src('app/office/shipping/rates/page.tsx')).toContain("if (!access.canReadRates) redirect('/forbidden')");
  });

  it('old paths (and sub-paths) are permanent redirects; query strings pass through', async () => {
    const cfg = (await import('@/next.config')).default;
    const list = await cfg.redirects!();
    for (const m of MOVES) {
      expect(list).toContainEqual({ source: `${m.from}/:path*`, destination: `${m.to}/:path*`, permanent: true });
    }
    expect(list).toContainEqual({ source: '/office/shipping', destination: '/office/shipping/b2b-shipments', permanent: true });
  });

  it('duty module removed (migration 308): the customs page is gone in both trees; old paths go to Shipping rates in one hop', async () => {
    for (const p of ['app/office/shipping/customs', 'app/ods/office/shipping/customs', 'app/ods/office/dropship/_components/compliance-screen.tsx']) {
      expect(existsSync(join(ROOT, p)), p).toBe(false);
    }
    const list = await (await import('@/next.config')).default.redirects!();
    for (const source of ['/office/shipping/customs', '/office/shipping/customs/:path*', '/office/dropship/compliance', '/office/dropship/compliance/:path*']) {
      expect(list).toContainEqual({ source, destination: '/office/shipping/rates', permanent: true });
    }
  });

  it('the ODS Shipping layout gives moved pages the same .ds-v2 app-shell wrapper', () => {
    const t = src('app/ods/office/shipping/layout.tsx');
    expect(t).toContain('data-testid="shipping-staff-shell"');
    expect(t).toContain('className="ds-v2 app-shell"');
  });

  it('no link, import or revalidatePath still points at an old path (outside next.config.ts redirects)', () => {
    const OLD = /\/office\/(dropship\/(rates|compliance|fees)|warehouse\/(carriers|dispatch|b2b-shipments))\b/;
    const hits: string[] = [];
    for (const dir of ['app', 'components', 'lib', 'packages']) {
      for (const abs of walk(join(ROOT, dir))) {
        readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
          // comments that record where a page came from ("moved from …", "was …") are allowed
          if (OLD.test(line) && !/moved from|; was \//.test(line)) hits.push(`${abs.slice(ROOT.length + 1)}:${i + 1}`);
        });
      }
    }
    expect(hits).toEqual([]);
  });
});

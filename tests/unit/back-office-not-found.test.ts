import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** ADDON-49 PART 4 · Back Office 404 keeps staff inside the staff frame instead of the storefront 404. */
const src = (p: string) => readFileSync(p, 'utf8');
const AREAS = ['app/office', 'app/admin', 'app/ods/office', 'app/ods/admin'];

describe('back-office 404', () => {
  it.each(AREAS)('%s has a not-found page that renders the shared Back Office 404', (area) => {
    expect(src(`${area}/not-found.tsx`)).toContain(area.startsWith('app/ods/') ? '<BackOfficeNotFound />' : '<BackOfficeNotFound legacy />');
  });

  it.each(['app/office', 'app/admin'])('%s routes unknown URLs to notFound() and does nothing else', (area) => {
    const page = src(`${area}/[...missing]/page.tsx`);
    expect(page).toMatch(/export default function \w+\(\): never \{\s*notFound\(\);\s*\}/);
    // no data access, auth or redirects in the catch-all: the layout and proxy guards stay the only gate
    expect(page).not.toMatch(/createClient|requireStaff|redirect\(|fetch\(/);
  });

  it.each(['office', 'admin'])('the ODS %s catch-all re-exports today\'s module (ODS convention)', (a) => {
    expect(src(`app/ods/${a}/[...missing]/page.tsx`)).toContain(`export { default } from '@/app/${a}/[...missing]/page';`);
  });

  it('no other dynamic segment sits beside the catch-alls (a catch-all must never shadow a real page)', () => {
    for (const area of AREAS) {
      const dynamic = readdirSync(area, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('[')).map((e) => e.name);
      expect(dynamic).toEqual(['[...missing]']);
    }
  });

  it('offers the dashboard and the command palette, without storefront links', () => {
    const view = src('components/backoffice/back-office-not-found.tsx');
    expect(view).toContain('href="/office"');
    expect(view).toContain('OPEN_PALETTE_EVENT');
    expect(view).not.toContain('href="/products"');
    expect(view).not.toContain('href="/"');
  });

  it('the ODS frame opens its palette on request and reports it handled', () => {
    const frame = src('app/ods/office/_components/office-frame.tsx');
    expect(frame).toMatch(/addEventListener\(OPEN_PALETTE_EVENT[\s\S]{0,40}\)/);
    expect(frame).toMatch(/e\.preventDefault\(\);\s*setPaletteOpen\(true\);/);
  });
});

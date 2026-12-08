import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionClass, ACTION_ICONS, ACTION_INTENTS } from '@octopus/ui/actions';
import { buttonClass } from '@octopus/ui/styles';

/** Back-office semantic action buttons (packages/ui/src/actions.css + actions.ts). */

const css = readFileSync('packages/ui/src/actions.css', 'utf8');
const token = (name: string) => {
  const m = css.match(new RegExp(`--act-${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  if (!m) throw new Error(`token --act-${name} missing`);
  return m[1];
};
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('semantic action buttons', () => {
  it('maps intent, appearance and size to act classes', () => {
    expect(actionClass('success')).toBe('act act-success act-solid');
    expect(actionClass('destructive', 'soft', 'sm')).toBe('act act-destructive act-soft act-sm');
    expect(actionClass('utility', 'ghost', 'icon')).toBe('act act-utility act-ghost act-icon');
    expect(actionClass('create', 'solid', 'lg', true)).toBe('act act-create act-solid act-lg act-block');
  });

  it('is opt-in: ODS buttons without an intent keep their classic classes (public site and customer portal unchanged)', () => {
    expect(buttonClass('primary')).not.toMatch(/\bact\b/);
    expect(buttonClass('primary')).toContain('bg-ods-blue');
    expect(buttonClass('secondary', 'sm')).not.toMatch(/\bact\b/);
    expect(buttonClass('primary', 'md', false, 'publish', 'outline')).toBe('act act-publish act-outline');
  });

  it('every intent has its CSS rule and full token set', () => {
    for (const i of ACTION_INTENTS) {
      expect(css).toMatch(new RegExp(`\\.act-${i}\\s*\\{`));
      for (const t of ['', '-hover', '-fg', '-soft', '-soft-fg', '-line']) token(`${i}${t}`);
    }
  });

  it('meets WCAG contrast: text ≥ 4.5:1 (solid, hover, soft, outline/ghost on white); control borders ≥ 3:1', () => {
    for (const i of ACTION_INTENTS) {
      if (i !== 'secondary') {
        expect(ratio(token(`${i}-fg`), token(i)), `${i} solid`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(token(`${i}-fg`), token(`${i}-hover`)), `${i} hover`).toBeGreaterThanOrEqual(4.5);
      }
      expect(ratio(token(`${i}-soft-fg`), token(`${i}-soft`)), `${i} soft`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(token(`${i}-soft-fg`), '#ffffff'), `${i} outline/ghost text`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(token(`${i}-line`), '#ffffff'), `${i} outline border`).toBeGreaterThanOrEqual(3);
    }
    expect(ratio(token('secondary-fg'), token('secondary')), 'secondary text').toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the brief’s geometry and states', () => {
    expect(css).toMatch(/--act-radius:\s*6px/);
    expect(css).toMatch(/\.act\s*\{[^}]*height:\s*36px/);
    expect(css).toMatch(/\.act\.act-sm\s*\{[^}]*height:\s*30px/);
    expect(css).toMatch(/\.act\.act-lg\s*\{[^}]*height:\s*40px/);
    expect(css).toMatch(/\.act\.act-icon\s*\{[^}]*width:\s*32px/);
    expect(css).toMatch(/\.act:focus-visible/);
    expect(css).toMatch(/\.act:disabled, \.act\[aria-disabled="true"\]/);
    expect(css).toMatch(/@media \(pointer: coarse\)/);
    expect(css).not.toMatch(/gradient|box-shadow:\s*0\s+\d/);
  });

  it('has the standard icons', () => {
    expect(Object.keys(ACTION_ICONS)).toEqual(expect.arrayContaining(['add', 'edit', 'save', 'approve', 'verify', 'publish', 'reject', 'delete', 'view', 'download', 'export', 'import', 'print', 'hold', 'archive', 'cancel', 'back', 'next', 'refresh', 'duplicate', 'settings', 'draft', 'generate', 'track', 'dispatch', 'payment']));
  });
});

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement, lazy } from 'react';
import { Save } from 'lucide-react';
import { isIconComponent } from '@octopus/ui/actions';

/**
 * Guard rails for the back-office button colour system: it must stay inside the staff back office, and admin buttons
 * must take their colour from the shared intent tokens, never from hard-coded hex values.
 */

const walk = (d: string): string[] =>
  existsSync(d)
    ? readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(d, e.name)) : /\.(tsx|ts)$/.test(e.name) ? [path.join(d, e.name)] : [],
      )
    : [];

const PUBLIC = ['app/(store)', 'app/(auth)', 'app/account', 'app/shop', 'app/ods/(site)', 'app/ods/account', 'app/ods/shop', 'components/store', 'components/account', 'components/site'];
const ADMIN = ['app/admin', 'app/office', 'app/distributor', 'app/ods/admin', 'app/ods/office', 'components/admin', 'components/backoffice', 'components/office'];

describe('icon props', () => {
  it('treats lucide icons as components and elements / lazy server references as nodes', () => {
    expect(isIconComponent(Save)).toBe(true);
    expect(isIconComponent(() => null)).toBe(true);
    expect(isIconComponent(createElement(Save))).toBe(false);
    // a server-sent element can reach the client as a lazy reference: never render it as a component type
    expect(isIconComponent(lazy(async () => ({ default: () => null })))).toBe(false);
    expect(isIconComponent(undefined)).toBe(false);
  });
});

describe('button colour system scope', () => {
  it('is not used on the public site or customer portal', () => {
    const offenders = PUBLIC.flatMap(walk).filter((f) => {
      const s = readFileSync(f, 'utf8');
      return /@octopus\/ui\/actions|actionClass\(|\bact-(?:create|edit|success|verify|publish|warning|destructive|utility|secondary)\b|confirmIntent=|\bsubmitIntent=/.test(s);
    });
    expect(offenders).toEqual([]);
  });

  it('admin buttons carry no hard-coded hex colours', () => {
    const offenders: string[] = [];
    for (const f of ADMIN.flatMap(walk)) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/<(?:button|Button|RunButton|RunAction|IconButton)\b[^>]*?#[0-9a-fA-F]{3,8}\b[^>]*>/g)) {
        offenders.push(`${f}: ${m[0].slice(0, 80)}`);
      }
      if (/actionClass\([^)]*#[0-9a-fA-F]{3,8}/.test(s)) offenders.push(`${f}: hex inside actionClass()`);
    }
    expect(offenders).toEqual([]);
  });

  it('server components pass icons as elements, not component functions (cannot cross into client buttons)', () => {
    // Pre-existing usages that target server-rendered components, unchanged by the button work.
    const allow = new Set([
      'app/ods/admin/customers/[id]/_components/panels.tsx',
      'app/ods/office/_components/admin-c-backups.tsx',
      'app/ods/office/turnkey/inspect/_components/inspect-views.tsx',
    ]);
    const offenders: string[] = [];
    for (const f of [...ADMIN, 'components/shell'].flatMap(walk)) {
      if (allow.has(f.split(path.sep).join('/'))) continue;
      const s = readFileSync(f, 'utf8');
      if (/^\s*['"]use client['"]/.test(s)) continue;
      for (const m of s.matchAll(/\b(?:icon|submitIcon|iconStart|iconEnd)=\{(?:[A-Z]\w*|[^}]*\?\s*[A-Z]\w*\s*:\s*[A-Z]\w*)\}/g)) offenders.push(`${f}: ${m[0]}`);
    }
    expect(offenders).toEqual([]);
  });

  it('migrated admin files do not mix in legacy primary button classes', () => {
    const offenders = ADMIN.flatMap(walk).filter((f) => {
      const s = readFileSync(f, 'utf8');
      // A file that uses the intent system should not still hand-style buttons with the old blue/black classes.
      return /actionClass\(|\bintent=/.test(s) && /className=["'`][^"'`]*\bbtn btn-primary\b/.test(s);
    });
    expect(offenders).toEqual([]);
  });
});

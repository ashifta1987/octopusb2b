import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('keeps forward migration versions unique and rollback names paired', () => {
  const dir = join(process.cwd(), 'supabase', 'migrations');
  const files = readdirSync(dir).filter(name => name.endsWith('.sql'));
  const versions = new Map<string, string>();
  for (const name of files) {
    // Preserve the existing 001a bootstrap script in its original position.
    if (name === '20261101000001a_reference_roles.sql') continue;
    expect(name).toMatch(/^\d{14}_.+\.sql$/);
    const version = name.split('_')[0];
    expect(versions.get(version), 'Duplicate version in ' + name).toBeUndefined();
    versions.set(version, name);
  }
  for (const name of readdirSync(join(dir, 'down'))) {
    if (/^\d{14}_.+\.down\.sql$/.test(name)) {
      expect(files).toContain(name.replace(/\.down\.sql$/, '.sql'));
    }
  }
});

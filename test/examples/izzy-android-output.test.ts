// The IZZY example's generated Android token output (Plan 6 Task 18): `izzy-ds build` in examples/izzy, with `android`
// in `outputs` and no `outputOptions.android`, so every Material role comes from the 'auto' mapping of IZZY's names.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const DIST = path.join(EXAMPLE, 'tokens-dist/android');
const json = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

type Roles = Record<'colorScheme' | 'typography' | 'shapes', Record<string, string>>;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

describe('examples/izzy/tokens-dist/android', () => {
  it("izzy-ds-material-roles.json is the 'auto' mapping of IZZY's names", () => {
    const roles = json<Roles>(path.join(DIST, 'izzy-ds-material-roles.json'));
    expect(roles.colorScheme.outline).toBe('color.border.control');
    expect(roles.colorScheme.surfaceContainerHigh).toBe('color.surface.raised');
    expect(roles.typography.displayLarge).toBe('typography.title');
    expect(roles.shapes.medium).toBe('radius.surface');
  });

  it('every role maps to a token of the registry', () => {
    const roles = json<Roles>(path.join(DIST, 'izzy-ds-material-roles.json'));
    const registry = new Set(json<{ tokens: { name: string }[] }>(path.join(EXAMPLE, 'tokens-dist/registry.json')).tokens.map((t) => t.name));
    const values = Object.values(roles).flatMap((group) => Object.entries(group));
    expect(values.length).toBeGreaterThan(0);
    for (const [role, token] of values) expect(registry.has(token), `${role} → ${token}`).toBe(true);
  });

  it('DsFonts takes the two brand families from the app', () => {
    const theme = readFileSync(path.join(DIST, 'kotlin/agency/izzy/ds/tokens/DsMaterialTheme.kt'), 'utf8');
    expect(theme).toContain('data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)');
  });

  it("names no app resource: no R.font, no example R class", () => {
    expect(existsSync(DIST)).toBe(true);
    const all = files(DIST);
    expect(all.length).toBeGreaterThan(0);
    for (const f of all) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toContain('R.font.');
      expect(text, f).not.toContain('agency.izzy.ds.example.R');
    }
  });
});

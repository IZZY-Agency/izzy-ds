// The IZZY example's licensing (Plan 4 Task 20): the brand and copy are © IZZY Agency and outside MIT, the fonts are
// OFL from the pinned google/fonts commit, served with @font-face (never @fontsource), and PRODUCT.md states the facts.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '../..');
const EXAMPLE = path.join(ROOT, 'examples/izzy');
const read = (p: string) => readFileSync(p, 'utf8');

const BRAND_LICENSE = `# IZZY brand and copy

The IZZY name, the IZZY logo (\`web/src/assets/Logo.svg\`), the IZZY brand assets and colour palette as a brand identity, and all copy in this example (\`web/src/i18n/*.json\`, \`web/src/content/**\`) are © IZZY Agency. All rights reserved.

They are excluded from the MIT licence. The licence list in the repository's \`CREDITS.md\` names every part that isn't MIT. You may read and run this example to learn izzy-ds. You may not reuse the IZZY name, logo, brand assets or copy in your own products.

The example's code is MIT, like the izzy-ds code. The fonts in \`fonts/\`, Space Grotesk and JetBrains Mono, are not IZZY brand assets. They come from the google/fonts repository at commit \`e7db6ca\` and are used under the SIL Open Font License 1.1. The licence texts are in \`fonts/OFL-SpaceGrotesk.txt\` and \`fonts/OFL-JetBrainsMono.txt\`.
`;

// every package.json under examples/izzy, outside node_modules
function packageJsons(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules') return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return packageJsons(p);
    return e.name === 'package.json' ? [p] : [];
  });
}

describe('IZZY example licensing', () => {
  const license = () => read(path.join(EXAMPLE, 'BRAND-LICENSE.md'));

  it('BRAND-LICENSE.md is the plan text exactly', () => {
    expect(license()).toBe(BRAND_LICENSE);
  });

  it('every fonts/ path it names exists, and its commit prefixes the font lock', () => {
    const paths = [...license().matchAll(/`(fonts\/[^`]+)`/g)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) expect(existsSync(path.join(EXAMPLE, p)), p).toBe(true);
    const commit = /commit `([0-9a-f]+)`/.exec(license())?.[1];
    expect(commit).toBeDefined();
    const lock = JSON.parse(read(path.join(EXAMPLE, 'fonts/fonts.lock.json'))) as { source: { commit: string } };
    expect(lock.source.commit.startsWith(commit!)).toBe(true);
  });

  it('no package.json under examples/izzy lists an @fontsource package', () => {
    const files = packageJsons(EXAMPLE);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const pkg = JSON.parse(read(f)) as Record<string, unknown>;
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const deps = Object.keys((pkg[field] ?? {}) as Record<string, string>);
        expect(deps.filter((d) => d.startsWith('@fontsource/')), `${f} ${field}`).toEqual([]);
      }
    }
  });

  it('README.md points at the brand licence', () => {
    expect(read(path.join(ROOT, 'README.md'))).toContain('examples/izzy/BRAND-LICENSE.md');
  });

  it('PRODUCT.md lists WCAG 2.2 AA, en and fr', () => {
    const product = read(path.join(EXAMPLE, 'PRODUCT.md'));
    expect(product).toContain('WCAG 2.2 AA');
    expect(product).toMatch(/\ben\b/);
    expect(product).toMatch(/\bfr\b/);
  });
});

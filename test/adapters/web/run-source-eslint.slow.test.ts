// Needs the web-react fixture installed: npm ci --prefix test/fixtures/web-react.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));

// A temporary repo whose packageDir `app` links the web-react fixture's node_modules (ESLint 9 with the jsx-a11y and
// i18next packs), with sources inside and outside it. Every file written here is a test input.
function repo(): string {
  const root = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-run-source-eslint-'))), 'repo');
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  write('.izzy-ds/config.json', JSON.stringify({
    version: 1, role: 'home', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
    platforms: { web: { level: 'strict', source: ['app/src/**/*', 'shared/**/*'] } }, outputs: ['web'], packageDir: 'app',
  }));
  mkdirSync(path.join(root, 'dist'));
  copyFileSync(path.join(fixture('web-source'), 'dist/registry.json'), path.join(root, 'dist/registry.json'));
  mkdirSync(path.join(root, 'app'));
  copyFileSync(path.join(fixture('web-react'), 'package.json'), path.join(root, 'app/package.json'));
  symlinkSync(path.join(fixture('web-react'), 'node_modules'), path.join(root, 'app/node_modules'));
  write('app/.eslintignore', 'src/legacy/**\n'); // ESLint 9 and 10 warn on stderr when this file exists
  write('app/src/App.tsx', '// Test input\nexport function Logo() {\n  return <img src="logo.svg" />;\n}\n');
  write('app/src/util.ts', "// Test input: TypeScript without JSX, which the ESLint packs don't lint\nexport const kind = 'test input';\n");
  write('app/src/x.mjs', '// Test input\nexport const X = () => <img src="x.svg" />;\n');
  write('app/src/y.cjs', '// Test input\nmodule.exports = () => <img src="y.svg" />;\n');
  write('app/src/z.mts', "// Test input: TypeScript without JSX\nexport const z: string = 'test input';\n");
  write('shared/Outside.jsx', '// Test input: outside packageDir\nexport const Mark = () => <img src="mark.svg" />;\n');
  return root;
}

describe('runSource with ESLint packs (test/fixtures/web-react packages)', () => {
  let root: string;
  let units: CheckUnitResult[];
  const warnings: string[] = [];
  const onWarning = (w: Error) => warnings.push(w.name);
  const emitWarning = process.emitWarning;

  beforeAll(async () => {
    root = repo();
    process.on('warning', onWarning);
    const config = await loadConfig(root);
    const ctx: AdapterContext<WebOptions> = {
      root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
      specs: [], tier: 'pr', scope: { all: true },
    };
    units = await runSource(ctx);
    await new Promise((resolve) => setImmediate(resolve)); // process warnings are emitted on the next tick
  }, 120_000);

  afterAll(() => {
    process.off('warning', onWarning);
    if (root) rmSync(path.dirname(root), { recursive: true, force: true });
  });

  const eslintUnits = () => units.filter((u) => u.unit.startsWith('web:source:eslint'));

  it('lints the JSX inside packageDir', () => {
    const app = eslintUnits().find((u) => u.unit === 'web:source:eslint:app/src/App.tsx');
    expect(app?.outcome).toBe('fail');
    expect(app?.findings.map((f) => [f.rule, f.file, f.line])).toEqual([['web/eslint/jsx-a11y/alt-text', 'app/src/App.tsx', 3]]);
  });

  it('lints .mjs and .cjs, and gives .ts and .mts no ESLint unit', () => {
    for (const file of ['app/src/x.mjs', 'app/src/y.cjs']) {
      const u = eslintUnits().find((x) => x.unit === `web:source:eslint:${file}`);
      expect(u?.findings.map((f) => [f.rule, f.line])).toEqual([['web/eslint/jsx-a11y/alt-text', 2]]);
    }
  });

  it('gives a file outside packageDir an error unit without handing it to ESLint, and .ts files no ESLint unit', () => {
    expect(eslintUnits().map((u) => u.unit)).toEqual([
      'web:source:eslint:app/src/App.tsx', 'web:source:eslint:app/src/x.mjs', 'web:source:eslint:app/src/y.cjs', 'web:source:eslint:shared/Outside.jsx',
    ]);
    const outside = eslintUnits().find((u) => u.unit === 'web:source:eslint:shared/Outside.jsx')!;
    expect(outside).toMatchObject({ outcome: 'error', findings: [] });
    expect(outside.detail).toBe('outside packageDir app: ESLint runs from the project there, so izzy-ds does not lint this file');
  });

  it("keeps ESLint's .eslintignore warning out of the output and restores process.emitWarning", () => {
    expect(warnings).not.toContain('ESLintIgnoreWarning');
    expect(process.emitWarning).toBe(emitWarning);
  });
});

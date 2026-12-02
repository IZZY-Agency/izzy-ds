// PR #29 review F07: the states route izzy-ds scaffolds into an Astro app never breaks the app's own `astro build`. An app
// with no i18n block in astro.config gets its pages from the locales the scaffold was planned with (config.locales), plus
// the pseudo-locale when IZZY_DS_PSEUDO=1 (the rendered stage's build); an empty gallery builds no state page at all.
// Real Astro: a copy of the web-install-astro fixture (test inputs, see its README.md), `npm ci` from its lockfile, the
// route and index as webInstallSteps plans them, and izzy-ds linked in from this worktree's build (`npm run build` first).
// The gallery component and its states file below are test inputs. Slow: run with IZZY_DS_SLOW_TESTS=1.
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { parseConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { tempDir } from '../../helpers/temp.js';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const configFor = (locales: string[]) =>
  parseConfig(JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: locales[0], locales, a11yLevel: 'AA', core: { level: 'strict' },
    outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.{css,astro,tsx}'] } }, packageDir: '.',
  }));

let installed: string; // the fixture with its node_modules, copied for each case
beforeAll(async () => {
  installed = tempDir('izzy-ds-astro-route-');
  cpSync(path.join(packageRoot(), 'test/fixtures/web-install-astro'), installed, { recursive: true });
  await run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: installed, timeout: 280_000 });
  mkdirSync(path.join(installed, 'node_modules'), { recursive: true });
  symlinkSync(packageRoot(), path.join(installed, 'node_modules/izzy-ds'), 'dir');
});

async function project(astroConfig: string, locales: string[], gallery: boolean): Promise<string> {
  const root = tempDir('izzy-ds-astro-route-case-');
  cpSync(installed, root, { recursive: true, verbatimSymlinks: true });
  writeFileSync(path.join(root, 'astro.config.mjs'), astroConfig);
  const steps = await webInstallSteps({ root, config: configFor(locales), mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
  for (const s of steps) {
    if (s.kind === 'create' && s.path.startsWith('src/pages/')) {
      mkdirSync(path.dirname(path.join(root, s.path)), { recursive: true });
      writeFileSync(path.join(root, s.path), s.contents);
    }
    if (s.kind === 'integrate') writeFileSync(path.join(root, s.path), (s as Extract<PlanStep, { kind: 'integrate' }>).after);
  }
  if (gallery) {
    mkdirSync(path.join(root, 'src/izzy-ds/gallery'), { recursive: true });
    // test inputs: one gallery component and its one state
    writeFileSync(path.join(root, 'src/izzy-ds/gallery/Note.astro'), '---\nconst { text } = Astro.props;\n---\n<p>{text}</p>\n');
    writeFileSync(path.join(root, 'src/izzy-ds/gallery/Note.states.ts'), "export default { plain: { text: 'Test input' } };\n");
  }
  return root;
}

async function build(root: string, pseudo: boolean): Promise<{ code: number; out: string }> {
  const { IZZY_DS_PSEUDO: _inherited, ...rest } = process.env;
  const env = { ...rest, ...(pseudo ? { IZZY_DS_PSEUDO: '1' } : {}), ASTRO_TELEMETRY_DISABLED: '1' };
  try {
    const r = await run(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], { cwd: root, env, timeout: 240_000 });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof x.code === 'number' ? x.code : -1, out: (x.stdout ?? '') + (x.stderr ?? '') };
  }
}
const statePages = (root: string) => {
  const dist = path.join(root, 'dist');
  return existsSync(dist) ? readdirSync(dist).filter((d) => existsSync(path.join(dist, d, 'izzy-ds/states/Note/plain/index.html'))).sort() : [];
};

describe('the Astro states route in an app without i18n', () => {
  it("doesn't break `astro build` with defineConfig({}), one locale and an empty gallery", async () => {
    const root = await project("import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n", ['en'], false);
    const r = await build(root, false);
    expect(r.code, r.out).toBe(0);
    expect(statePages(root)).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  it("builds each state in the scaffold's locales, and in the pseudo-locale only for the rendered stage's build", async () => {
    const root = await project("import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n", ['en', 'fr'], true);
    const plain = await build(root, false);
    expect(plain.code, plain.out).toBe(0);
    expect(statePages(root)).toEqual(['en', 'fr']);
    const rendered = await build(root, true);
    expect(rendered.code, rendered.out).toBe(0);
    expect(statePages(root)).toEqual(['en', 'en-XA', 'fr']);
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps using Astro's own i18n.locales when the app has them (the fixture's literal array, extended by the install)", async () => {
    const root = await project(
      "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({\n  i18n: { defaultLocale: 'en', locales: ['en'], routing: { prefixDefaultLocale: true } },\n});\n",
      ['en'],
      true,
    );
    const rendered = await build(root, true);
    expect(rendered.code, rendered.out).toBe(0);
    expect(statePages(root)).toEqual(['en', 'en-XA']);
    rmSync(root, { recursive: true, force: true });
  });
});

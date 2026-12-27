// Plan 4 Task 15: the web install steps, the kit files they create and the generated web CI job.
import { gapLines } from '../../helpers/gap-lines.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { renderWebWorkflow, webGalleries, webInstallSteps } from '../../../src/adapters/web/install.js';
import { kitWebFiles } from '../../../src/adapters/web/kit-files.js';
import { LOOPBACK } from '../../../src/adapters/web/rendered/server.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { classifyProject, type ProjectTraits } from '../../../src/adapters/web/project.js';
import { pseudoFiles } from '../../../src/adapters/web/pseudo/catalogs.js';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { loadCompat } from '../../../src/core/compat.js';
import { parseConfig, type Config } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { isRepoPath, sha256 } from '../../../src/core/safe-fs.js';
import type { InstallContext, PackageManager, PlanStep } from '../../../src/core/seams.js';
import { ACTION_PINS } from '../../../src/lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../src/lifecycle/ci/workflow.js';
import { workflowHygieneProblems } from '../../../src/lifecycle/ci/hygiene.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));
// A test input: the playwright image's form, as compat.json pins it (64 hex digits after @sha256:).
const IMAGE = `mcr.microsoft.com/playwright:v1.64.1-noble@sha256:${'a1'.repeat(32)}`;
const TIER = "${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}";

// The config init drafts for a web project (test input), with `packageDir` and the web source globs under it.
function configFor(packageDir: string, extra: Record<string, unknown> = {}): Config {
  const at = (g: string) => (packageDir === '.' ? g : `${packageDir}/${g}`);
  return parseConfig(
    JSON.stringify({
      version: 1,
      role: 'home',
      prefix: 'fx',
      sourceLocale: 'en',
      locales: ['en'],
      a11yLevel: 'AA',
      core: { level: 'strict' },
      outputs: ['web'],
      platforms: { web: { level: 'strict', source: [at('src/**/*.{css,astro,tsx}')], ...extra } },
      packageDir,
    }),
  );
}
const ctxOf = (root: string, config: Config, packageManager: PackageManager = 'npm'): InstallContext => ({
  root, config, mode: 'init', packageManager, plannedFiles: new Map(),
});

// Every file under `dir` (node_modules aside) with its digest, to show webInstallSteps writes nothing.
function digestTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel)).sort()) {
      if (name === 'node_modules') continue;
      const r = rel === '' ? name : `${rel}/${name}`;
      if (statSync(path.join(dir, r)).isDirectory()) walk(r);
      else out[r] = sha256(readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return out;
}

// The Astro fixture under `site/` in a fresh git repo (the tool lookups ask git what the repo tracks).
function nestedAstro(): string {
  const root = tempDir('izzy-ds-install-');
  cpSync(fixture('web-install-astro'), path.join(root, 'site'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

const kinds = (steps: PlanStep[]) => steps.map((s) => [s.kind, 'path' in s ? s.path : s.kind === 'run' ? s.command[0] : s.platform]);
const runOf = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'run' }> => s.kind === 'run')!;
const patchOf = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')!;
const createOf = (steps: PlanStep[], p: string) => steps.find((s): s is Extract<PlanStep, { kind: 'create' }> => s.kind === 'create' && s.path === p);

describe('webInstallSteps on the Astro fixture', () => {
  it('plans the tool install, the kit files, the project stylelint config, the states route, the pseudo-locale, the config patch and the web CI job, in that order', async () => {
    const root = fixture('web-install-astro');
    const before = digestTree(root);
    const steps = await webInstallSteps(ctxOf(root, configFor('.')));
    expect(kinds(steps)).toEqual([
      ['integrate', 'package.json'],
      ['run', 'npm'],
      ['create', '.izzy-ds/web/playwright.config.mjs'],
      ['create', '.izzy-ds/web/rendered.spec.mjs'],
      ['create', 'izzy-ds.stylelint.config.mjs'],
      ['create', 'stylelint.config.mjs'],
      ['create', 'src/pages/[locale]/izzy-ds/states/[component]/[state].astro'],
      ['create', 'src/pages/izzy-ds/states/index.json.ts'],
      ['create', 'src/i18n/en-XA.json'],
      ['integrate', 'astro.config.mjs'],
      ['set-platform-config', 'web'],
      ['create', '.github/workflows/izzy-ds-web.yml'],
    ]);
    for (const s of steps) if ('path' in s) expect(isRepoPath(s.path)).toBe(true);
    expect(digestTree(root)).toEqual(before); // read only
  });

  it('owns each file as the plan says: kit files kit, the stylelint config the project, the pseudo catalog generated', async () => {
    const steps = await webInstallSteps(ctxOf(fixture('web-install-astro'), configFor('.')));
    expect(createOf(steps, 'izzy-ds.stylelint.config.mjs')).toMatchObject({ owner: 'kit', contents: "export { default } from 'izzy-ds/stylelint/editor';\n" });
    expect(createOf(steps, 'stylelint.config.mjs')).toMatchObject({ owner: 'project', contents: "export { default } from './izzy-ds.stylelint.config.mjs';\n" });
    expect(createOf(steps, 'src/i18n/en-XA.json')?.owner).toBe('generated');
    for (const p of ['.izzy-ds/web/playwright.config.mjs', 'src/pages/izzy-ds/states/index.json.ts', '.github/workflows/izzy-ds-web.yml']) {
      expect(createOf(steps, p)?.owner).toBe('kit');
    }
  });

  // issue #31: the plan's own files are linted too
  it('pins the tool of a kind of file that only the plan creates', async () => {
    const root = fixture('web-install-astro');
    const pinned = async (plannedFiles: Map<string, string>) =>
      JSON.stringify(await webInstallSteps({ ...ctxOf(root, configFor('.', { source: ['src/**'] })), plannedFiles })).includes('postcss-less');
    expect(await pinned(new Map())).toBe(false);
    expect(await pinned(new Map([['lib/a.less', '/* test input */\n']]))).toBe(false); // outside the source globs
    expect(await pinned(new Map([['src/a.less', '/* test input */\n']]))).toBe(true);
  });

  // issue #121
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says that a tool may not be pinned for what it could not look at under the source globs', async () => {
    const root = tempDir('izzy-web-install-gaps-');
    cpSync(fixture('web-install-astro'), root, { recursive: true });
    const noted = async (source = ['src/**']) => gapLines(await webInstallSteps(ctxOf(root, configFor('.', { source }))));
    const before = await noted();
    mkdirSync(path.join(root, 'src/locked'));
    mkdirSync(path.join(root, 'data/db'), { recursive: true });
    for (const ext of ['css', 'scss', 'ts', 'astro']) writeFileSync(path.join(root, `src/o\\dd.${ext}`), 'test input\n');
    writeFileSync(path.join(root, 'src/o\\dd.md'), 'test input\n');
    for (const d of ['src/locked', 'data/db']) chmodSync(path.join(root, d), 0o000);
    try {
      const why = "so a tool that izzy-ds needs to check it may not be pinned";
      expect((await noted()).filter((n) => !before.includes(n))).toEqual([
        `src/locked can't be listed (EACCES), ${why}; make the folder readable (run chmod u+rx src/locked from the repository root), and the next check names any tool that is missing`,
        `"src/o\\\\dd.scss" has a backslash in its name, ${why}; rename it, and the next check names any tool that is missing`,
      ]);
      // review 1 of #260: only for a kind of file whose tool is not pinned yet. The fixture has markup (.astro) already
      const only = async (source: string[]) => (await noted(source)).filter((n) => n.includes(why)).map((n) => n.split(' ')[0]);
      expect(await only(['src/**/*.ts', 'src/**/*.{css,astro}'])).toEqual([]);
      expect(await only(['src/**/*.less'])).toEqual(['src/locked']);
      expect(await only(['src/**/*s'])).toEqual(['src/locked', '"src/o\\\\dd.scss"']);
      for (const ext of ['scss', 'less']) writeFileSync(path.join(root, `src/plain.${ext}`), '/* test input */\n');
      expect(await only(['src/**'])).toEqual([]);
    } finally {
      for (const d of ['src/locked', 'data/db']) chmodSync(path.join(root, d), 0o755);
    }
  });

  it("appends the pseudo-locale to astro.config's literal i18n.locales, behind IZZY_DS_PSEUDO", async () => {
    const root = fixture('web-install-astro');
    const steps = await webInstallSteps(ctxOf(root, configFor('.')));
    const integrate = steps.find((s) => s.kind === 'integrate' && s.path === 'astro.config.mjs')!;
    const before = readFileSync(path.join(root, 'astro.config.mjs'), 'utf8');
    expect(integrate).toMatchObject({
      path: 'astro.config.mjs',
      before,
      after: before.replace("locales: ['en'],", "locales: ['en', ...(process.env.IZZY_DS_PSEUDO === '1' ? ['en-XA'] : [])],"),
    });
  });

  it('creates the pseudo catalog pseudoFiles writes for the config with the patch applied, though the config has no catalogs yet', async () => {
    const root = fixture('web-install-astro');
    const config = configFor('.');
    expect(webOptionsSchema.parse(config.platforms.web?.options ?? {}).i18n.catalogs).toEqual([]);
    const steps = await webInstallSteps(ctxOf(root, config));
    const patched: Config = { ...config, platforms: { web: { ...config.platforms.web!, options: patchOf(steps).patch.options } } };
    const expected = await pseudoFiles(root, patched);
    expect(expected.length).toBe(1);
    expect(createOf(steps, expected[0]!.path)?.contents).toBe(expected[0]!.contents);
  });

  // PR #29 review F01: the tools' install is the wire's model, a planned edit of package.json (in the plan's base, its
  // diff and the rollback's copies) followed by the package manager's plain install, never a command that edits the
  // manifest unplanned.
  it('pins the required tools at compat.json versions in package.json, never izzy-ds, then runs the plain install', async () => {
    const compat = await loadCompat();
    const root = fixture('web-install-astro');
    const steps = await webInstallSteps(ctxOf(root, configFor('.')));
    const before = readFileSync(path.join(root, 'package.json'), 'utf8');
    const edit = steps.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === 'package.json')!;
    expect(edit.before).toBe(before);
    const dev = (JSON.parse(edit.after) as { devDependencies: Record<string, string> }).devDependencies;
    expect(dev.stylelint).toBe(compat.tools.stylelint);
    expect(dev['postcss-html']).toBe(compat.tools['postcss-html']); // the fixture has markup
    expect(dev.stylelint).toBe('17.16.0');
    expect(Object.hasOwn(dev, 'izzy-ds')).toBe(false);
    for (const [name, version] of Object.entries(dev)) expect(compat.tools[name]).toBe(version);
    const { devDependencies: _d, ...rest } = JSON.parse(edit.after) as Record<string, unknown>;
    expect(rest).toEqual(JSON.parse(before)); // only devDependencies is added
    expect(runOf(steps).command).toEqual(['npm', 'install']);
    expect(steps.indexOf(edit)).toBeLessThan(steps.indexOf(runOf(steps))); // the edit, then the install that reads it
  });

  it("runs pnpm's plain install after the edit", async () => {
    const run = runOf(await webInstallSteps(ctxOf(fixture('web-install-astro'), configFor('.'), 'pnpm')));
    expect(run.command).toEqual(['pnpm', 'install']);
  });

  // PR #29 review F14: `yarn add` at a Yarn Classic workspace root exits 1 without -W (yarn 1.22.22, run in
  // pr-review/rv-install/red/f14-yarn1.txt); the plain install after the planned edit installs there.
  it('runs Yarn Classic\'s plain install, never `yarn add`, so a workspace root needs no -W', async () => {
    const run = runOf(await webInstallSteps(ctxOf(fixture('web-install-astro'), configFor('.'), 'yarn-classic')));
    expect(run.command).toEqual(['yarn', 'install']);
  });

  it('refuses, naming it, a tool the project already lists under dependencies', async () => {
    const root = tempDir('izzy-ds-install-');
    cpSync(fixture('web-install-astro'), root, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: root });
    // test input: the team keeps stylelint as a runtime dependency
    writeFileSync(path.join(root, 'package.json'), '{\n  "name": "site",\n  "private": true,\n  "dependencies": { "astro": "7.4.2", "stylelint": "17.16.0" }\n}\n');
    await expect(webInstallSteps(ctxOf(root, configFor('.')))).rejects.toThrow(/stylelint is under dependencies in package\.json/);
  });

  it('sets options webOptionsSchema accepts, the Astro rendered commands and gallery, and no packageDir', async () => {
    const patch = patchOf(await webInstallSteps(ctxOf(fixture('web-install-astro'), configFor('.')))).patch;
    expect(patch).not.toHaveProperty('packageDir');
    const options = webOptionsSchema.parse(patch.options);
    expect(options.i18n.catalogs).toEqual([{ path: 'src/i18n/{locale}.json', keep: [] }]);
    expect(options.rendered).toMatchObject({
      build: ['node', 'node_modules/astro/bin/astro.mjs', 'build'],
      // an address, never localhost: astro preview binds getaddrinfo's first localhost address (::1 where IPv6 is on),
      // and Node's HTTP client resolves localhost with AI_ADDRCONFIG (127.0.0.1 only in a container with no global IPv6)
      serve: ['node', 'node_modules/astro/bin/astro.mjs', 'preview', '--host', '127.0.0.1', '--port', '4329'],
      baseUrl: 'http://127.0.0.1:4329',
      gallery: {
        kind: 'states-route',
        index: '/izzy-ds/states/index.json',
        page: '/{locale}/izzy-ds/states/{component}/{state}/?brand={brand}&theme={appearance}&dir={direction}',
      },
    });
    // the server's --host and the baseUrl the stage polls are one IPv4 loopback address (LOOPBACK)
    const serve = options.rendered!.serve!;
    expect(serve[serve.indexOf('--host') + 1]).toBe(LOOPBACK);
    expect(new URL(options.rendered!.baseUrl!).hostname).toBe(LOOPBACK);
    expect(patch.galleries).toEqual(['src/izzy-ds/gallery/<component>.*', 'src/pages/**/izzy-ds/states/**']);
    const config = configFor('.', { galleries: patch.galleries, options: patch.options });
    expect(config.platforms.web?.galleries).toEqual(patch.galleries); // Plan 0's parseConfig accepts them
  });

  it("reads astro's bin path from astro's own package.json bin field", () => {
    // the path the rendered commands name, as astro 7.4.2 publishes it (fixture lockfile)
    const lock = JSON.parse(readFileSync(path.join(fixture('web-install-astro'), 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; bin?: Record<string, string> }>;
    };
    expect(lock.packages['node_modules/astro']).toMatchObject({ version: '7.4.2', bin: { astro: 'bin/astro.mjs' } });
  });
});

// PR #29 review F13. Invariant: the package setup classifies (packageDir) is a web package whenever detection found
// one; a packageDir with no web framework while one exists elsewhere is refused, naming it, never installed as a
// source-only app. The root package.json is a test input: a tooling-only monorepo root.
describe('webInstallSteps when the web app is not in packageDir', () => {
  const toolingRoot = () => {
    const root = nestedAstro(); // the Astro fixture under site/
    writeFileSync(path.join(root, 'package.json'), '{\n  "name": "mono",\n  "private": true,\n  "devDependencies": { "typescript": "6.0.3" }\n}\n');
    return root;
  };
  it('refuses packageDir "." with a tooling-only root and names the app it detected', async () => {
    await expect(webInstallSteps(ctxOf(toolingRoot(), configFor('.')))).rejects.toThrow(/packageDir "\.".*no web framework.*site.*--package-dir site/);
  });
  // issue #253: the same search where it can't look
  describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('and a folder that may hold it cannot be listed', () => {
    const locked: string[] = [];
    const lock = (root: string, rel: string) => {
      locked.push(path.join(root, rel));
      chmodSync(path.join(root, rel), 0o000);
      return root;
    };
    afterEach(() => {
      for (const p of locked.splice(0)) chmodSync(p, 0o755); // so the temp folder can be removed
    });
    const elsewhere = "izzy-ds could not look everywhere (site can't be listed (EACCES): make the folder readable (run chmod u+rx site from the repository root))";

    it('the default packageDir is refused, naming the folder and the way on', async () => {
      await expect(webInstallSteps({ ...ctxOf(lock(toolingRoot(), 'site'), configFor('.')), packageDirDefaulted: true })).rejects.toThrow(
        `packageDir "." has no web framework in its package.json, no other package with one was found, and ${elsewhere}; then run this again, or name the app's folder with --package-dir (--package-dir . for the one in the repository root)`);
    });

    it('a packageDir that was named is taken, and the folder is said', async () => {
      const steps = await webInstallSteps(ctxOf(lock(toolingRoot(), 'site'), configFor('.')));
      expect(gapLines(steps)).toEqual([
        'site can\'t be listed (EACCES), so izzy-ds could not look for a web app there and took packageDir ".", which has no web framework in its package.json; if the app is there, make the folder readable (run chmod u+rx site from the repository root) and set packageDir to its folder (init --package-dir, or .izzy-ds/config.json on a re-run)',
      ]);
    });

    it('a package.json it cannot read is said the same way (issue #307)', async () => {
      const root = lock(toolingRoot(), 'site/package.json');
      const fix = 'make the file readable (run chmod u+r site/package.json from the repository root)';
      await expect(webInstallSteps({ ...ctxOf(root, configFor('.')), packageDirDefaulted: true })).rejects.toThrow(`no other package with one was found, and izzy-ds could not look everywhere (site/package.json can't be read (EACCES): ${fix}); then run this again`);
      expect(gapLines(await webInstallSteps(ctxOf(root, configFor('.'))))).toEqual([
        `site/package.json can't be read (EACCES), so izzy-ds could not look for a web app in it and took packageDir ".", which has no web framework in its package.json; if the app is there, ${fix} and set packageDir to its folder (init --package-dir, or .izzy-ds/config.json on a re-run)`,
      ]);
    });

    it('two of them are said in one line, in the plural', async () => {
      const root = toolingRoot();
      mkdirSync(path.join(root, 'other'), { recursive: true });
      writeFileSync(path.join(root, 'other/package.json'), '{}');
      expect(gapLines(await webInstallSteps(ctxOf(lock(lock(root, 'site/package.json'), 'other/package.json'), configFor('.'))))).toEqual([
        expect.stringMatching(/^each of other\/package\.json and site\/package\.json can't be read \(EACCES\), so izzy-ds could not look for a web app in them and took packageDir/),
      ]);
    });

    it('the refusal that names the app it found names the folder too', async () => {
      const root = toolingRoot();
      cpSync(fixture('web-install-react'), path.join(root, 'admin'), { recursive: true });
      await expect(webInstallSteps({ ...ctxOf(lock(root, 'site'), configFor('.')), packageDirDefaulted: true })).rejects.toThrow(`but admin has one, and ${elsewhere}; run init with --package-dir admin`);
    });
  });
  it('plans for the detected app when packageDir names it', async () => {
    const steps = await webInstallSteps(ctxOf(toolingRoot(), configFor('site')));
    expect(patchOf(steps).uncovered).toBeUndefined();
  });
  it('keeps planning a web packageDir when other web apps exist beside it', async () => {
    const root = nestedAstro();
    cpSync(fixture('web-install-react'), path.join(root, 'admin'), { recursive: true });
    const steps = await webInstallSteps(ctxOf(root, configFor('site')));
    expect(runOf(steps).command.slice(0, 3)).toEqual(['npm', '--prefix', 'site']);
  });
});

describe('webInstallSteps with packageDir site', () => {
  it('puts the dir flag right after npm, keeps the runner files at the repo root and every other path under site/', async () => {
    const root = nestedAstro();
    const steps = await webInstallSteps(ctxOf(root, configFor('site')));
    expect(runOf(steps).command.slice(0, 4)).toEqual(['npm', '--prefix', 'site', 'install']);
    const paths = steps.flatMap((s) => ('path' in s ? [s.path] : []));
    const runner = ['.izzy-ds/web/playwright.config.mjs', '.izzy-ds/web/rendered.spec.mjs'];
    expect(paths.filter((p) => p.startsWith('.izzy-ds/'))).toEqual(runner);
    for (const p of paths) if (!runner.includes(p) && p !== '.github/workflows/izzy-ds-web.yml') expect(p.startsWith('site/')).toBe(true);
    expect(patchOf(steps).patch.galleries).toEqual(['site/src/izzy-ds/gallery/<component>.*', 'site/src/pages/**/izzy-ds/states/**']);
    expect(createOf(steps, '.github/workflows/izzy-ds-web.yml')?.contents).toBe(renderWebWorkflow('npm', 'site', (await loadCompat()).tools['playwright-image']!));
  });
});

describe('webInstallSteps on the React/Vite fixture (no Storybook)', () => {
  // A Vite app has no states route the rendered stage can read (it needs a JSON index a Vite build can't serve), so init
  // writes no states files and no gallery globs: nothing inert looks live. The rendered stage says so in its not-run unit.
  it('plans no states files, no Astro route and no gallery globs', async () => {
    const steps = await webInstallSteps(ctxOf(fixture('web-install-react'), configFor('.')));
    const paths = steps.flatMap((s) => ('path' in s ? [s.path] : []));
    expect(paths).not.toContain('izzy-ds-states.html');
    expect(paths).not.toContain('src/izzy-ds/states-main.tsx');
    expect(paths.some((p) => p.includes('states'))).toBe(false);
    expect(paths.some((p) => p.includes('src/pages/'))).toBe(false);
    expect(steps.some((s) => s.kind === 'integrate' && s.path !== 'package.json')).toBe(false); // no astro.config edit (the tools' pin edit is every project's)
    expect(patchOf(steps).patch.galleries ?? []).toEqual([]);
    expect((patchOf(steps).patch.options as { rendered?: unknown } | undefined)?.rendered ?? null).toBeNull();
  });

  it('keeps the kit files and the source setup: only the states files are gone', async () => {
    const steps = await webInstallSteps(ctxOf(fixture('web-install-react'), configFor('.')));
    const paths = steps.flatMap((s) => ('path' in s ? [s.path] : []));
    expect(paths).toContain('izzy-ds.stylelint.config.mjs');
    expect(paths).toContain('stylelint.config.mjs');
  });
});

// An app with nothing to render component states with reports the one unit it can't run, so setup can set the web
// platform up at the level the app can meet. The rule is "no rendered options planned", whatever the project kind.
describe('webInstallSteps reports what it cannot render with', () => {
  const uncoveredOf = (steps: PlanStep[]) => patchOf(steps).uncovered;
  // test inputs: a Vue project (no Astro, no Storybook, no Vite+React: the install's `none` kind) and a bare package.json
  const bare = (pkg: Record<string, unknown>) => {
    const root = tempDir('izzy-ds-norender-');
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fx', private: true, ...pkg }));
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'src/app.css'), '.a { color: red; }\n');
    return root;
  };

  it.each([
    ['a React/Vite app without Storybook', () => fixture('web-install-react')],
    ['a Vue app (no gallery kind at all)', () => bare({ dependencies: { vue: '3.5.0' } })],
    ['a package.json with no framework', () => bare({})],
  ])('%s: one uncovered unit, web:rendered:setup, with a reason and a note', async (_name, root) => {
    const uncovered = uncoveredOf(await webInstallSteps(ctxOf(root(), configFor('.'))));
    expect(uncovered).toHaveLength(1);
    expect(uncovered![0]!.unit).toBe('web:rendered:setup');
    expect(uncovered![0]!.reason).toMatch(/nothing to render component states with/);
    expect(uncovered![0]!.note).toContain('platforms.web.options.rendered');
    expect(uncovered![0]!.note).toContain('Storybook');
    expect(uncovered![0]!.note).toMatch(/source checks/);
  });

  it('an Astro project and a Storybook project plan rendered options, so nothing is uncovered', async () => {
    // Storybook is read from node_modules (the install has run): the React fixture with a test-input storybook package
    const storybook = tempDir('izzy-ds-storybook-');
    // without the fixture's installed packages (hundreds of MB where the web job installed them: the copy alone passed
    // this test's 5 s); the storybook package.json written below is all the test reads from node_modules
    const installed = path.join(fixture('web-react'), 'node_modules');
    cpSync(fixture('web-react'), storybook, { recursive: true, filter: (src) => src !== installed });
    mkdirSync(path.join(storybook, 'node_modules/storybook'), { recursive: true });
    writeFileSync(path.join(storybook, 'node_modules/storybook/package.json'), JSON.stringify({ name: 'storybook', version: '10.6.4' }));
    for (const [name, root] of [['astro', fixture('web-install-astro')], ['storybook', storybook]] as const) {
      const steps = await webInstallSteps(ctxOf(root, configFor('.')));
      expect(uncoveredOf(steps), name).toBeUndefined();
      expect((patchOf(steps).patch.options as { rendered?: unknown }).rendered, name).not.toBeNull();
    }
  });

  it("a re-run whose config already holds the developer's rendered options reports nothing uncovered", async () => {
    const rendered = { build: ['npm', 'run', 'build'], serve: ['npm', 'run', 'preview'], baseUrl: 'http://localhost:4173', gallery: { kind: 'states-route', index: '/states.json', page: '/states/{component}/{state}' } };
    const config = configFor('.', { options: { rendered } });
    expect(uncoveredOf(await webInstallSteps(ctxOf(fixture('web-install-react'), config)))).toBeUndefined();
  });
});

describe('kitWebFiles', () => {
  const traits = (over: Partial<ProjectTraits>): ProjectTraits => ({ ...classifyProject({}, {}), ...over });
  const paths = (t: ProjectTraits, dir: string) => kitWebFiles(t, dir).map((f) => f.path);

  it('adds the stylelint editor config always, the ESLint one when packs apply and the decorator for Storybook, under packageDir', () => {
    expect(paths(traits({}), '.')).toEqual(['.izzy-ds/web/playwright.config.mjs', '.izzy-ds/web/rendered.spec.mjs', 'izzy-ds.stylelint.config.mjs']);
    const all = traits({ frameworks: ['react'], eslintMajor: 9, storybook: { major: 10, a11y: true, vitest: true } });
    expect(paths(all, 'site')).toEqual([
      '.izzy-ds/web/playwright.config.mjs',
      '.izzy-ds/web/rendered.spec.mjs',
      'site/izzy-ds.stylelint.config.mjs',
      'site/izzy-ds.eslint.config.mjs',
      'site/.storybook/izzy-ds.decorator.tsx',
    ]);
    const eslint = kitWebFiles(all, '.').find((f) => f.path === 'izzy-ds.eslint.config.mjs')!;
    expect(eslint.contents).toBe("export { default } from 'izzy-ds/eslint/editor';\n");
    const decorator = kitWebFiles(all, '.').find((f) => f.path === '.storybook/izzy-ds.decorator.tsx')!;
    expect(decorator.contents).toBe(readFileSync(path.join(packageRoot(), 'templates/web/storybook/izzy-ds.decorator.tsx'), 'utf8'));
  });

});

describe('webGalleries', () => {
  it('lists nothing for a React/Vite project without Storybook, and for a project with no gallery', () => {
    expect(webGalleries({ kind: 'vite' }, '.')).toEqual([]);
    expect(webGalleries({ kind: 'vite' }, 'site')).toEqual([]);
    expect(webGalleries({ kind: 'none' }, '.')).toEqual([]);
  });

  it("lists a Storybook project's stories per component and its config dir as a shared glob, under packageDir", () => {
    const sb = { kind: 'storybook', configDir: '.storybook' } as const;
    expect(webGalleries(sb, '.')).toEqual(['src/**/<component>.stories.{ts,tsx,js,jsx}', '.storybook/**']);
    expect(webGalleries(sb, 'site')).toEqual(['site/src/**/<component>.stories.{ts,tsx,js,jsx}', 'site/.storybook/**']);
    for (const dir of ['.', 'site']) expect(configFor(dir, { galleries: webGalleries(sb, dir) }).platforms.web?.galleries).toEqual(webGalleries(sb, dir));
  });
});

describe('the states-page template', () => {
  it('maps the theme with appearanceAttributes from izzy-ds/web/appearance, never a copy of the mapping', () => {
    const page = readFileSync(path.join(packageRoot(), 'templates/web/astro/states-page.astro'), 'utf8');
    expect(page).toContain("from 'izzy-ds/web/appearance'");
    expect(page).toContain('appearanceAttributes');
    expect(page).not.toContain('data-contrast');
  });
});

describe('renderWebWorkflow', () => {
  for (const pm of ['npm', 'pnpm'] as const) {
    for (const dir of ['.', 'site']) {
      it(`is a hygienic workflow for ${pm} in ${dir}`, () => {
        const text = renderWebWorkflow(pm, dir, IMAGE);
        const wf = parse(text) as {
          on: Record<string, unknown>;
          permissions: unknown;
          jobs: Record<string, { container: string | { image: string }; 'timeout-minutes': number; steps: Record<string, unknown>[] }>;
        };
        expect(workflowHygieneProblems(text)).toEqual([]);
        for (const m of text.matchAll(/uses:\s*(\S+)/g)) expect(m[1]).toMatch(/@[0-9a-f]{40}$/);
        expect(wf.permissions).toEqual({ contents: 'read' });
        expect(text).not.toContain('pull_request_target');
        expect(Object.keys(wf.on).sort()).toEqual(['pull_request', 'push', 'schedule']);
        expect(wf.on.push).toEqual({ branches: ['main'] });
        const job = Object.values(wf.jobs)[0]!;
        const image = typeof job.container === 'string' ? job.container : job.container.image;
        expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
        expect(job['timeout-minutes']).toBe(30);
        expect(job.steps[0]).toEqual({ uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } });
        const install = ciInstallSteps(pm, dir);
        expect(job.steps.slice(1, 1 + install.length)).toEqual(install);
        if (pm === 'pnpm') expect(text).not.toContain('npm ci');
        const checks = job.steps.map((s) => String(s.run ?? '')).filter((r) => r.includes('izzy-ds check'));
        expect(checks.length).toBe(1);
        const cli = dir === '.' ? './node_modules/.bin/izzy-ds' : 'site/node_modules/.bin/izzy-ds';
        expect(checks[0]).toBe(`${cli} check --platform web --tier ${TIER}`);
        expect(text.match(/--tier/g)?.length).toBe(1);
      });
    }
  }
});

describe('webAdapter.installSteps', () => {
  it('is webInstallSteps', () => {
    expect(webAdapter.installSteps).toBe(webInstallSteps);
  });
});

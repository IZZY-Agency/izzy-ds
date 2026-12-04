// Issue #31: webInstallSteps in a workspace whose dependencies are hoisted to the repository root, and the tools it
// picks for the files the plan itself creates. Every package.json written here is a test input: a hoisted install as
// npm, pnpm (hoisted) and Yarn workspaces lay it out, with the package's own manifest and nothing else.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { parseConfig, type Config } from '../../../src/core/config.js';
import type { InstallContext, PlanStep } from '../../../src/core/seams.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));

// The config init drafts for a web app in `packageDir` (test input). No .izzy-ds/config.json is on disk: on a first
// scaffold the plan writes it.
function configFor(packageDir: string, source: string): Config {
  return parseConfig(
    JSON.stringify({
      version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
      outputs: ['web'], platforms: { web: { level: 'strict', source: [`${packageDir}/${source}`] } }, packageDir,
    }),
  );
}
const ctxOf = (root: string, config: Config): InstallContext => ({ root, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() });

// A package installed at `<root>/<at>/node_modules/<name>` with the manifest fields given (test input).
function installAt(root: string, at: string, name: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void {
  const dir = path.join(root, at, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, ...manifest }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}

// A git repo with the fixture app under apps/web and a workspace root package.json (test input).
function workspace(app: string): string {
  const root = tempDir('izzy-ds-install-ws-');
  cpSync(fixture(app), path.join(root, 'apps/web'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true, workspaces: ['apps/*'] }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

const devOf = (steps: PlanStep[]) => {
  const edit = steps.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === 'apps/web/package.json')!;
  return (JSON.parse(edit.after) as { devDependencies: Record<string, string> }).devDependencies;
};
const renderedOf = (steps: PlanStep[]) => {
  const patch = steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')!;
  return (patch.patch.options as { rendered: { build: string[]; serve: string[] | null } }).rendered;
};

describe('webInstallSteps in a workspace with hoisted dependencies (#31)', () => {
  // Invariant: on a first scaffold the read boundary of the project's tool lookups is the repository root init plans
  // for, not packageDir: a package hoisted to that root is the project's own.
  it('reads ESLint hoisted to the repository root on a first scaffold and picks the tools it implies', async () => {
    const root = workspace('web-install-react');
    installAt(root, '.', 'eslint', { version: '10.0.0' });
    const steps = await webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,tsx}')));
    expect(Object.keys(devOf(steps))).toContain('eslint-plugin-jsx-a11y-x'); // a React app with ESLint 10
  });

  it('still refuses a package above the repository root', async () => {
    const outer = tempDir('izzy-ds-install-outer-');
    const root = path.join(outer, 'repo');
    mkdirSync(root);
    cpSync(fixture('web-install-react'), path.join(root, 'apps/web'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true }));
    execFileSync('git', ['init', '-q'], { cwd: root });
    installAt(outer, '.', 'eslint', { version: '10.0.0' });
    await expect(webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,tsx}')))).rejects.toThrow(/eslint/);
  });

  // Invariant: the rendered commands run the framework's CLI the project resolves from packageDir, by its own bin
  // field, wherever the package manager put it.
  it("runs Astro's CLI from the root node_modules when Astro is hoisted there", async () => {
    const root = workspace('web-install-astro');
    installAt(root, '.', 'astro', { version: '7.4.2', bin: { astro: './bin/astro.mjs' } }, { 'bin/astro.mjs': '' });
    const r = renderedOf(await webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,astro}'))));
    expect(r.build).toEqual(['node', '../../node_modules/astro/bin/astro.mjs', 'build']);
    expect(r.serve?.slice(0, 2)).toEqual(['node', '../../node_modules/astro/bin/astro.mjs']);
  });

  it("runs Astro's CLI from packageDir's node_modules when it is installed there", async () => {
    const root = workspace('web-install-astro');
    installAt(root, 'apps/web', 'astro', { version: '7.4.2', bin: { astro: './bin/astro.mjs' } }, { 'bin/astro.mjs': '' });
    installAt(root, '.', 'astro', { version: '7.4.2', bin: { astro: './bin/astro.mjs' } }, { 'bin/astro.mjs': '' });
    const r = renderedOf(await webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,astro}'))));
    expect(r.build).toEqual(['node', 'node_modules/astro/bin/astro.mjs', 'build']);
  });

  // Invariant: the tools are chosen for the project as the plan leaves it, so a file the plan creates under the source
  // globs counts as the project's.
  // PR #47 review W14: the CLI path is binOf's, so a bin that is lexically in its package but links out of it is refused
  // (named), never recorded; a package that isn't installed yet still gets packageDir's path
  it.skipIf(process.platform === 'win32')("refuses Astro's bin when it links outside its package", async () => {
    const root = workspace('web-install-astro');
    installAt(root, '.', 'astro', { version: '7.4.2', bin: { astro: './bin/astro.mjs' } });
    writeFileSync(path.join(root, 'outside.mjs'), ''); // test input: the file the link leads to
    mkdirSync(path.join(root, 'node_modules/astro/bin'), { recursive: true });
    symlinkSync(path.join(root, 'outside.mjs'), path.join(root, 'node_modules/astro/bin/astro.mjs'));
    await expect(webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,astro}')))).rejects.toThrow(/astro.*outside its package/);
  });

  it("gives packageDir's path to Astro's CLI before Astro is installed", async () => {
    const root = workspace('web-install-astro');
    const r = renderedOf(await webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,astro}'))));
    expect(r.build).toEqual(['node', 'node_modules/astro/bin/astro.mjs', 'build']);
  });

  it('pins postcss-html when the only markup under the source globs is the states page the plan creates', async () => {
    const root = workspace('web-install-astro');
    rmSync(path.join(root, 'apps/web/src/components'), { recursive: true }); // the fixture's one .astro component
    writeFileSync(path.join(root, 'apps/web/src/site.css'), 'a { color: red; }\n'); // test input: the app's only stylesheet
    const steps = await webInstallSteps(ctxOf(root, configFor('apps/web', 'src/**/*.{css,astro}')));
    expect(steps.some((s) => s.kind === 'create' && s.path.endsWith('.astro'))).toBe(true);
    expect(Object.keys(devOf(steps))).toContain('postcss-html');
  });

  // The issue's fourth item (src/lifecycle/setup.ts): a re-run after the first SCSS file is added. The adapter's own
  // part: the package.json edit that pins postcss-scss is a file step that changes something, so it is never one of
  // the "unchanged" steps the setup plan drops along with the install.
  it('on a re-run after a first SCSS file, plans a package.json edit that adds postcss-scss', async () => {
    const root = workspace('web-install-astro');
    const config = configFor('apps/web', 'src/**/*.{css,scss,astro}');
    const first = await webInstallSteps(ctxOf(root, config));
    const pin = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === 'apps/web/package.json')!;
    writeFileSync(path.join(root, 'apps/web/package.json'), pin(first).after); // the first plan applied
    expect(pin(await webInstallSteps(ctxOf(root, config))).after).toBe(pin(first).after); // a plain re-run changes nothing
    writeFileSync(path.join(root, 'apps/web/src/a.scss'), '$x: 1px;\n'); // test input: the first SCSS file
    const again = pin(await webInstallSteps(ctxOf(root, config)));
    expect(again.after).not.toBe(again.before);
    expect(Object.keys(devOf([again]))).toContain('postcss-scss');
  });
});

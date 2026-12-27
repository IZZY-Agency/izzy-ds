import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { isRepoPath, sha256 } from '../../../src/core/safe-fs.js';
import { prettyJson } from '../../../src/lifecycle/json.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, Finding } from '../../../src/core/types.js';
import { fingerprintAll } from '../../../src/check/baseline.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { sourceFiles, valueScope } from '../../../src/adapters/web/source/files.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';
import { tempDir } from '../../helpers/temp.js';
import { STORED_CLI as CLI } from '../../lifecycle/helpers/printed.js';

// test/fixtures/web-source is a test input (see its README.md). Tests that need another layout copy it to a temporary
// directory and change the copy; those copies link the kit's node_modules, so the tools resolve as they do in the repo.
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-source'));
const ALL: CheckScope = { all: true };

async function ctxOf(root: string, scope: CheckScope = ALL): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  const registryRoot = config.role === 'consumer' ? path.join(root, '.izzy-ds/home') : root;
  return {
    root,
    config,
    options: webOptionsSchema.parse(config.platforms.web?.options ?? {}),
    registry: await loadRegistry(registryRoot),
    specs: [],
    tier: 'pr',
    scope,
  };
}

// The "Expected units" table of the fixture README, written with the fixture before the implementation.
function expectedUnits(): [string, string][] {
  const readme = readFileSync(path.join(fixture, 'README.md'), 'utf8');
  const section = readme.split(/^## /m).find((s) => s.startsWith('Expected units'));
  if (section === undefined) throw new Error('the fixture README has no "## Expected units" section');
  return section
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .slice(2)
    .map((l) => l.slice(1, -1).split('|').map((c) => c.trim().replace(/^`(.*)`$/, '$1')) as [string, string])
    .sort(byPair);
}
const byPair = (a: [string, string], b: [string, string]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1);
const pairs = (units: CheckUnitResult[]) => units.map((u) => [u.unit, u.outcome] as [string, string]).sort(byPair);
const unit = (units: CheckUnitResult[], id: string) => {
  const found = units.find((u) => u.unit === id);
  if (found === undefined) throw new Error(`no unit ${id}; units: ${units.map((u) => u.unit).join(', ')}`);
  return found;
};

const temps: string[] = [];
/**
 * A copy of the fixture in a temporary directory, changed by `edit`, with the kit's node_modules linked (unless `link` is
 * false). It has a `.git` folder, as a checked-out repo does, which ends impeccable's DESIGN.md lookup at its root.
 */
function copyOf(edit: (root: string) => void, link = true): string {
  const dir = realpathSync(tempDir('izzy-run-source-'));
  temps.push(dir);
  const root = path.join(dir, 'project');
  cpSync(fixture, root, { recursive: true });
  mkdirSync(path.join(root, '.git'));
  if (link) symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  edit(root);
  return root;
}
const write = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

describe('runSource on test/fixtures/web-source', () => {
  let units: CheckUnitResult[];
  beforeAll(async () => {
    units = await runSource(await ctxOf(fixture));
  }, 60_000);

  it('gives exactly the unit list in the fixture README', () => {
    expect(pairs(units)).toEqual(expectedUnits());
  });

  it('puts every unit in the web source stage, and every finding at a repo-relative POSIX path', () => {
    for (const u of units) {
      expect(u).toMatchObject({ scope: 'web', stage: 'source' });
      expect(u.findings.length > 0).toBe(u.outcome === 'fail');
      for (const f of u.findings) {
        expect(f.file).toBeDefined();
        expect(isRepoPath(f.file!)).toBe(true);
        expect(f).toMatchObject({ scope: 'web', stage: 'source' });
      }
    }
  });

  it('reports a raw custom property declared in one file and used in another (feeds across the run)', () => {
    const gap = unit(units, 'web:source:stylelint:src/gap.css');
    expect(gap.findings.map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/no-raw-custom-property', 3, '--gap: 13px']]);
    expect(unit(units, 'web:source:stylelint:src/b.css').findings.map((f) => [f.rule, f.line])).toEqual([['web/registry-only', 3]]);
  });

  it("judges a .vue style site with the file's own custom properties", () => {
    expect(unit(units, 'web:source:templates:src/Card.vue')).toMatchObject({ outcome: 'pass', findings: [] });
  });

  it('reports a Tailwind arbitrary value in JSX', () => {
    const button = unit(units, 'web:source:templates:src/Button.tsx');
    expect(button.findings.map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/tailwind-arbitrary-value', 3, 'p-[13px]']]);
  });

  it('reports what impeccable finds, on the file it is in', () => {
    const notes = unit(units, 'web:source:impeccable:src/notes.ts');
    expect(notes.findings.map((f) => f.rule).sort()).toEqual(['web/impeccable/design-system-font', 'web/impeccable/overused-font']);
  });

  it('reports a compiled-only raw value on the SCSS line that wrote it', () => {
    const main = unit(units, 'web:source:stylelint:src/main.scss');
    expect(main.findings.map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/registry-only', 6, 'padding: 13px']]);
    expect(main.findings[0]!.message).toContain('(in the compiled CSS of src/main.scss)');
  });

  it('gives no tool units to generated files', async () => {
    const ids = units.map((u) => u.unit);
    expect(ids.filter((id) => id.includes('tokens-dist/css/'))).toEqual([]);
    expect(ids.filter((id) => id.endsWith(':src/i18n/en-XA.json'))).toEqual(['web:source:pseudo-locale:src/i18n/en-XA.json']);
    const files = await sourceFiles(await ctxOf(fixture));
    expect([...files.css, ...files.markup, ...files.scripts].filter((f) => f.startsWith('tokens-dist/'))).toEqual([]);
  });

  it('reports the stale pseudo-locale file', () => {
    const pseudo = unit(units, 'web:source:pseudo-locale:src/i18n/en-XA.json');
    expect(pseudo.outcome).toBe('fail');
    expect(pseudo.findings).toHaveLength(1);
    expect(pseudo.findings[0]).toMatchObject({ rule: 'web/pseudo-locale-stale', file: 'src/i18n/en-XA.json' });
    expect(pseudo.findings[0]!.message).toContain(`run ${CLI} build`);
  });

  it('reports .sass and .styl files as errors, never a silent skip', async () => {
    for (const file of ['src/legacy.sass', 'src/legacy.styl']) {
      expect(unit(units, `web:source:stylelint:${file}`)).toMatchObject({
        outcome: 'error',
        findings: [],
        // W1 Next.js run (L6): the message says what to do
        detail: "unsupported stylesheet syntax (.sass / .styl); izzy-ds can't check it; exclude it from platforms.web.source",
      });
    }
    expect((await sourceFiles(await ctxOf(fixture))).unsupported).toEqual(['src/legacy.sass', 'src/legacy.styl']);
  });
});

describe('runSource under scope.files', () => {
  it('gives only the scoped file its units', async () => {
    const units = await runSource(await ctxOf(fixture, { all: false, files: ['src/a.css'], components: [] }));
    expect(pairs(units)).toEqual([
      ['web:source:impeccable:src/a.css', 'pass'],
      ['web:source:stylelint:src/a.css', 'pass'],
    ]);
  }, 60_000);

  it('compiles the entries whose closure holds a scoped file, and reports their findings on the file they sit in', async () => {
    const units = await runSource(await ctxOf(fixture, { all: false, files: ['src/_spacing.scss'], components: [] }));
    expect(pairs(units)).toEqual([
      ['web:source:impeccable:src/_spacing.scss', 'pass'],
      ['web:source:stylelint:src/_spacing.scss', 'pass'],
      ['web:source:stylelint:src/main.scss', 'fail'],
    ]);
    const main = unit(units, 'web:source:stylelint:src/main.scss');
    expect(main.findings.map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/registry-only', 6, 'padding: 13px']]);
  }, 60_000);

  it('runs the pseudo-locale check only when a catalog or a pseudo file is in scope, and the copy check only on a catalog in scope', async () => {
    const run = async (file: string) => pairs(await runSource(await ctxOf(fixture, { all: false, files: [file], components: [] })));
    expect(await run('src/i18n/en.json')).toEqual([
      ['web:source:copy:src/i18n/en.json', 'pass'],
      ['web:source:pseudo-locale:src/i18n/en-XA.json', 'fail'],
    ]);
    expect(await run('src/i18n/en-XA.json')).toEqual([['web:source:pseudo-locale:src/i18n/en-XA.json', 'fail']]);
  }, 60_000);
});

describe('runSource on changed copies of the fixture', () => {
  it('reports a design-md not-run when impeccable finds no DESIGN.md for a file', async () => {
    const root = copyOf((r) => rmSync(path.join(r, 'DESIGN.md')));
    const units = await runSource(await ctxOf(root));
    expect(unit(units, 'web:source:design-md')).toMatchObject({
      outcome: 'not-run',
      findings: [],
      detail: 'impeccable looks for DESIGN.md from src/Button.tsx, src/Card.vue, src/_spacing.scss (and 9 more) up to . and finds none; design-system drift rules did not run there',
    });
    // impeccable still ran, without DESIGN.md: only the overused font is left in notes.ts
    expect(unit(units, 'web:source:impeccable:src/notes.ts').findings.map((f) => f.rule)).toEqual(['web/impeccable/overused-font']);
  }, 60_000);

  it('finds a DESIGN.md in packageDir', async () => {
    const root = copyOf((r) => {
      const config = JSON.parse(readFileSync(path.join(r, '.izzy-ds/config.json'), 'utf8')) as {
        packageDir: string; platforms: { web: { source: string[]; generated: string[] } };
      };
      mkdirSync(path.join(r, 'app'));
      for (const f of ['DESIGN.md', 'package.json', 'src']) renameSync(path.join(r, f), path.join(r, 'app', f));
      config.packageDir = 'app';
      config.platforms.web.source = ['app/src/**/*'];
      config.platforms.web.generated = ['app/src/i18n/*-XA.json'];
      write(r, '.izzy-ds/config.json', JSON.stringify(config));
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['app/src/notes.ts'], components: [] }));
    expect(units.map((u) => u.unit)).not.toContain('web:source:design-md');
    // impeccable found it too: the design-system rule ran
    expect(unit(units, 'web:source:impeccable:app/src/notes.ts').findings.map((f) => f.rule)).toContain('web/impeccable/design-system-font');
  }, 60_000);

  it('looks for DESIGN.md as impeccable does: up from each file to the nearest folder with package.json or .git', async () => {
    // DESIGN.md stays at the root; the sources and package.json move into packageDir `app`, where impeccable stops
    const root = copyOf((r) => {
      const config = JSON.parse(readFileSync(path.join(r, '.izzy-ds/config.json'), 'utf8')) as {
        packageDir: string; platforms: { web: { source: string[]; generated: string[] } };
      };
      mkdirSync(path.join(r, 'app'));
      for (const f of ['package.json', 'src']) renameSync(path.join(r, f), path.join(r, 'app', f));
      config.packageDir = 'app';
      config.platforms.web.source = ['app/src/**/*'];
      config.platforms.web.generated = ['app/src/i18n/*-XA.json'];
      write(r, '.izzy-ds/config.json', JSON.stringify(config));
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['app/src/notes.ts'], components: [] }));
    expect(unit(units, 'web:source:design-md')).toMatchObject({
      outcome: 'not-run',
      detail: 'impeccable looks for DESIGN.md from app/src/notes.ts up to app and finds none; design-system drift rules did not run there',
    });
    // and impeccable indeed ran without it: no design-system rule
    expect(unit(units, 'web:source:impeccable:app/src/notes.ts').findings.map((f) => f.rule)).toEqual(['web/impeccable/overused-font']);
  }, 60_000);

  it("inherits a workspace root's DESIGN.md as impeccable does", async () => {
    // test input: the root declares the workspace `app`, which holds the sources and their own package.json
    const root = copyOf((r) => {
      const config = JSON.parse(readFileSync(path.join(r, '.izzy-ds/config.json'), 'utf8')) as {
        packageDir: string; platforms: { web: { source: string[]; generated: string[] } };
      };
      mkdirSync(path.join(r, 'app'));
      for (const f of ['package.json', 'src']) renameSync(path.join(r, f), path.join(r, 'app', f));
      write(r, 'package.json', JSON.stringify({ name: 'izzy-ds-test-workspaces', private: true, workspaces: ['app'] }));
      config.packageDir = 'app';
      config.platforms.web.source = ['app/src/**/*'];
      config.platforms.web.generated = ['app/src/i18n/*-XA.json'];
      write(r, '.izzy-ds/config.json', JSON.stringify(config));
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['app/src/notes.ts'], components: [] }));
    expect(units.map((u) => u.unit)).not.toContain('web:source:design-md');
    // impeccable found the root's DESIGN.md too: the design-system rule ran
    expect(unit(units, 'web:source:impeccable:app/src/notes.ts').findings.map((f) => f.rule)).toContain('web/impeccable/design-system-font');
  }, 60_000);

  // Issue #97 finding 1. A consumer holds the home's DESIGN.md and sidecar in its mirror (.izzy-ds/home/), and sync writes
  // a copy of each at the root, where impeccable's lookup finds them (consumerCopies). The copies are judged against the
  // pinned artifact by core:freshness:home-artifact (test/adapters/web/consumer-design-md.test.ts runs the whole check).
  // test input: a consumer's home pin (not a real repository), and the sidecar's text
  const SIDECAR = '{ "schemaVersion": 1, "note": "test input sidecar" }\n';
  // The mounted artifact sync writes (lifecycle/home/artifact.ts's format), listing `listed` of the home's files with
  // their digests, and its digest as the config's pin (test input: no home built it).
  const pinArtifact = (r: string, listed: readonly string[]): string => {
    const files: Record<string, string> = {};
    for (const f of [...listed].sort()) files[f] = sha256(readFileSync(path.join(r, '.izzy-ds/home', f)));
    const artifact = { version: 1, kit: '0.0.0', tools: {}, generators: [], sourceCommit: null, inputsDigest: sha256(prettyJson(files)), files };
    const text = prettyJson(artifact);
    write(r, '.izzy-ds/home/tokens-dist/artifact.json', text);
    return sha256(text);
  };
  const HOME_FILES = ['DESIGN.md', '.impeccable/design.json'];
  const consumerOf = (copies: boolean, edit: (root: string) => void = () => {}, listed: readonly string[] = HOME_FILES) =>
    copyOf((r) => {
      const config = JSON.parse(readFileSync(path.join(r, '.izzy-ds/config.json'), 'utf8')) as Record<string, unknown>;
      mkdirSync(path.join(r, '.izzy-ds/home/.impeccable'), { recursive: true });
      renameSync(path.join(r, 'tokens-dist'), path.join(r, '.izzy-ds/home/tokens-dist'));
      renameSync(path.join(r, 'DESIGN.md'), path.join(r, '.izzy-ds/home/DESIGN.md'));
      write(r, '.izzy-ds/home/.impeccable/design.json', SIDECAR);
      if (copies) {
        cpSync(path.join(r, '.izzy-ds/home/DESIGN.md'), path.join(r, 'DESIGN.md'));
        write(r, '.impeccable/design.json', SIDECAR);
      }
      config.role = 'consumer';
      config.outputs = []; // a consumer builds no token outputs
      config.home = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: pinArtifact(r, listed) };
      write(r, '.izzy-ds/config.json', JSON.stringify(config));
      edit(r);
      // a real work tree: the DESIGN.md units also list the design-system documents git sees
      rmSync(path.join(r, '.git'), { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: r });
    });
  const designMdUnits = (units: CheckUnitResult[]) => units.filter((u) => u.unit.startsWith('web:source:design-md'));

  it("in a consumer, judges drift against sync's root copy of the home's DESIGN.md, which is no stray copy", async () => {
    const root = consumerOf(true);
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/a.css', 'DESIGN.md', '.impeccable/design.json'], components: [] }));
    expect(designMdUnits(units)).toEqual([]);
  }, 60_000);

  it("in a consumer without sync's root copy, says impeccable's lookup finds no DESIGN.md, as in a home", async () => {
    const root = consumerOf(false);
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/a.css'], components: [] }));
    expect(unit(units, 'web:source:design-md')).toMatchObject({
      outcome: 'not-run',
      detail: 'impeccable looks for DESIGN.md from src/a.css up to . and finds none; design-system drift rules did not run there',
    });
  }, 60_000);

  it('in a consumer, reports a stray DESIGN.md on the lookup path and the sidecar beside it', async () => {
    const root = consumerOf(true, (r) => {
      cpSync(path.join(r, 'DESIGN.md'), path.join(r, 'src/kit/DESIGN.md'));
      write(r, 'src/kit/.impeccable/design.json', SIDECAR);
      write(r, 'src/kit/x.css', '/* Test input */\n.x {\n  color: var(--izzy-color-text);\n}\n');
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/kit/x.css'], components: [] }));
    expect(designMdUnits(units).map((u) => [u.unit, u.outcome])).toEqual([
      ['web:source:design-md:src/kit/.impeccable/design.json', 'fail'],
      ['web:source:design-md:src/kit/DESIGN.md', 'fail'],
    ]);
  }, 60_000);

  // Review codex-1 F01-F03, F06. The web stage vouches for a consumer copy only when this run verified it against the
  // pinned artifact; a run without the home check (here: runSource alone, as `check --stage source` runs it) reports it.
  const flip = (r: string, rel: string) => {
    const b = readFileSync(path.join(r, rel));
    b[b.length - 2]! ^= 0x01;
    writeFileSync(path.join(r, rel), b);
  };
  it.each(['DESIGN.md', '.impeccable/design.json'])('in a consumer, an edited root copy %s is an error the web stage reports itself', async (rel) => {
    const root = consumerOf(true, (r) => flip(r, rel));
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/a.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[`web:source:design-md:${rel}`, 'error']]);
    expect(units[0]!.detail).toBe(
      `${rel} is a copy of the home's ${path.posix.basename(rel)} that this run can't vouch for: it doesn't match the pinned home's artifact; ` +
        `keep any text you need from ${rel} elsewhere, delete it, then run ${CLI} sync and apply its plan (never edit them by hand)`,
    );
  }, 60_000);

  it('in a consumer whose mounted artifact is not the pinned one, no copy is vouched for', async () => {
    const root = consumerOf(true, (r) => write(r, '.izzy-ds/home/tokens-dist/artifact.json', '{}\n'));
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/a.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['web:source:design-md:.impeccable/design.json', 'error'],
      ['web:source:design-md:.izzy-ds/home/.impeccable/design.json', 'error'],
      ['web:source:design-md:.izzy-ds/home/DESIGN.md', 'error'],
      ['web:source:design-md:DESIGN.md', 'error'],
    ]);
    expect(units[0]!.detail).toContain('.izzy-ds/home/tokens-dist/artifact.json differs from the digest pinned in config.home.digest');
  }, 60_000);

  it.each([
    ['the sidecar', ['DESIGN.md'], '.impeccable/design.json'],
    ['DESIGN.md', ['.impeccable/design.json'], 'DESIGN.md'],
  ])('in a consumer whose pinned artifact omits %s, the root file is not vouched for', async (_what, listed, stray) => {
    const root = consumerOf(true, () => {}, listed);
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/a.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[`web:source:design-md:${stray}`, 'fail']]);
    expect(units[0]!.findings[0]!.message).toBe(`${stray} isn't generated by izzy-ds any more (or never was); delete it`);
  }, 60_000);

  const linkedFeature = (r: string) => {
    write(r, 'src/feature/x.css', '/* Test input */\n.x {\n  color: var(--izzy-color-text);\n}\n');
    symlinkSync('../../DESIGN.md', path.join(r, 'src/feature/DESIGN.md'));
    write(r, '.gitignore', 'src/feature/DESIGN.md\n');
  };
  it('in a consumer, a link named like a DESIGN.md is judged by its own path, never by what it points at', async () => {
    const root = consumerOf(true, linkedFeature);
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/feature/x.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['web:source:design-md:src/feature/DESIGN.md', 'fail']]);
  }, 60_000);

  it('in a home, a link named like a DESIGN.md is judged by its own path, never by what it points at', async () => {
    const root = copyOf((r) => {
      linkedFeature(r);
      rmSync(path.join(r, '.git'), { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: r });
    });
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/feature/x.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['web:source:design-md:src/feature/DESIGN.md', 'fail']]);
  }, 60_000);

  it.each([
    ['the fallback pairing', 'src/feature/docs/DESIGN.md', 'src/feature/.impeccable/design.json'],
    ['the DESIGN.json spelling', 'src/feature/DESIGN.md', 'src/feature/DESIGN.json'],
  ])('reports the sidecar impeccable pairs with a stray DESIGN.md by %s', async (_how, md, sidecar) => {
    const root = consumerOf(true, (r) => {
      cpSync(path.join(r, 'DESIGN.md'), path.join(r, md));
      write(r, sidecar, SIDECAR);
      write(r, 'src/feature/x.css', '/* Test input */\n.x {\n  color: var(--izzy-color-text);\n}\n');
    });
    const units = designMdUnits(await runSource(await ctxOf(root, { all: false, files: ['src/feature/x.css'], components: [] })));
    expect(units.map((u) => [u.unit, u.outcome]).sort()).toEqual([[`web:source:design-md:${md}`, 'fail'], [`web:source:design-md:${sidecar}`, 'fail']].sort());
  }, 60_000);

  it('gives a unit to an impeccable config file a finding lands on', async () => {
    // test input: an impeccable config that hides a design-system rule
    const root = copyOf((r) => write(r, '.impeccable/config.json', JSON.stringify({ detector: { ignoreRules: ['design-system-font'] } }, null, 2)));
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/notes.ts'], components: [] }));
    const config = unit(units, 'web:source:impeccable:.impeccable/config.json');
    expect(config.outcome).toBe('fail');
    expect(config.findings.map((f) => [f.rule, f.file, f.suppression?.marker])).toEqual([
      ['web/impeccable/design-system-font', '.impeccable/config.json', 'impeccable-config:ignoreRules'],
    ]);
  }, 60_000);

  it("gives an error unit to a page whose linked stylesheet impeccable would read outside the repo", async () => {
    // test inputs: a page in the repo linking a stylesheet beside the repo
    const root = copyOf((r) => {
      writeFileSync(path.join(r, '../outside.css'), '.x { font-family: Inter; }\n');
      write(r, 'src/leak.html', '<link rel="stylesheet" href="../../outside.css">\n<p class="x">test input</p>\n');
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/leak.html', 'src/a.css'], components: [] }));
    expect(unit(units, 'web:source:impeccable:src/leak.html')).toMatchObject({
      outcome: 'error',
      detail: "impeccable would read ../../outside.css outside the repo; izzy-ds doesn't pass this file",
    });
    expect(unit(units, 'web:source:impeccable:src/a.css').outcome).toBe('pass'); // the other target still ran
  }, 60_000);

  it("annotates template findings with their file's markers", async () => {
    const root = copyOf((r) =>
      write(r, 'src/Button.tsx', [
        '// Test input: a Tailwind arbitrary value with a raw length, under a marker.',
        'export function Button() {',
        '  // stylelint-disable-next-line -- test input',
        '  return <button className="p-[13px]" />;',
        '}',
        '',
      ].join('\n')),
    );
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/Button.tsx'], components: [] }));
    expect(unit(units, 'web:source:templates:src/Button.tsx').findings.map((f) => [f.line, f.suppression])).toEqual([
      [4, { marker: 'stylelint-disable-next-line', reason: 'test input' }],
    ]);
  }, 60_000);

  it('reads comment markers from the parsed source: a marker inside a string literal annotates nothing', async () => {
    const root = copyOf((r) => {
      write(r, 'src/Button.tsx', [
        '// Test input: marker-like text in a string, not a comment',
        'export function Button() {',
        "  const note = '/* stylelint-disable-next-line -- test input */';",
        '  return <button className="p-[13px]" title={note} />;',
        '}',
        '',
      ].join('\n'));
      write(r, 'src/Card.vue', [
        '<!-- Test input: an HTML comment marker in the template -->',
        '<template>',
        '  <!-- stylelint-disable-next-line -- test input -->',
        '  <div :style="{ padding: \'13px\' }"></div>',
        '</template>',
        '',
      ].join('\n'));
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/Button.tsx', 'src/Card.vue'], components: [] }));
    expect(unit(units, 'web:source:templates:src/Button.tsx').findings.map((f) => [f.line, f.suppression])).toEqual([[4, undefined]]);
    expect(unit(units, 'web:source:templates:src/Card.vue').findings.map((f) => [f.line, f.suppression])).toEqual([
      [4, { marker: 'stylelint-disable-next-line', reason: 'test input' }],
    ]);
  }, 60_000);

  it("reads a Svelte file's markers from its parser's comments, template expressions included", async () => {
    const root = copyOf((r) =>
      write(r, 'src/Item.svelte', [
        '<!-- Test input: markers in a Svelte file -->',
        '<script>',
        '  const pad = 1;',
        '</script>',
        "{/* stylelint-disable-next-line -- test input */ ''}",
        '<div class="p-[13px]"></div>',
        "<div title={'/* stylelint-disable-next-line -- a string, not a comment */'}></div>",
        '<div class="m-[13px]" data-pad={pad}></div>',
        '',
      ].join('\n')),
    );
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/Item.svelte'], components: [] }));
    expect(unit(units, 'web:source:templates:src/Item.svelte').findings.map((f) => [f.line, f.snippet, f.suppression])).toEqual([
      [6, 'p-[13px]', { marker: 'stylelint-disable-next-line', reason: 'test input' }],
      [8, 'm-[13px]', undefined],
    ]);
  }, 60_000);

  it("reads impeccable markers from the framework parser's style blocks and comments, never from a string", async () => {
    // Test inputs: a `<style>` element and an HTML comment inside Svelte and Vue template strings, beside a real comment
    const root = copyOf((r) => {
      write(r, 'src/Leak.svelte', '<p>{"<style>/* impeccable-disable overused-font -- in a string */</style>"}</p>\n<p>{"<!-- impeccable-disable overused-font -- in a string -->"}</p>\n<div style="font-family: Inter">x</div>\n');
      write(r, 'src/Leak.vue', '<template>\n  <p>{{ "<style>/* impeccable-disable overused-font -- in a string */</style>" }}</p>\n  <div style="font-family: Inter">x</div>\n</template>\n');
      write(r, 'src/Kept.svelte', '<!-- impeccable-disable-next-line overused-font -- a comment -->\n<div style="font-family: Inter">x</div>\n');
    });
    const files = ['src/Leak.svelte', 'src/Leak.vue', 'src/Kept.svelte'];
    const units = await runSource(await ctxOf(root, { all: false, files, components: [] }));
    const font = (file: string) => unit(units, `web:source:impeccable:${file}`).findings.filter((f) => f.rule === 'web/impeccable/overused-font');
    expect(font('src/Leak.svelte').map((f) => [f.line, f.suppression])).toEqual([[3, undefined]]);
    expect(font('src/Leak.vue').map((f) => [f.line, f.suppression])).toEqual([[3, undefined]]);
    expect(unit(units, 'web:source:impeccable:src/Leak.svelte').outcome).toBe('fail');
    expect(font('src/Kept.svelte').map((f) => [f.line, f.suppression])).toEqual([[2, { marker: 'impeccable-disable-next-line', reason: 'a comment' }]]);
  }, 60_000);

  it('scans JSX in .js files, and gives a script oxc cannot parse an error unit', async () => {
    const root = copyOf((r) => {
      write(r, 'src/page.js', "// Test input: JSX in a .js file\nexport const Page = () => <div style={{ padding: '13px' }} />;\n");
      write(r, 'src/Broken.tsx', "// Test input: not valid TSX\nexport const Broken = () => <div style={{ padding: '13px' }}\n");
      write(r, 'src/BadScript.vue', '<!-- Test input: a script block oxc cannot parse -->\n<script>\nconst = ;\n</script>\n<template>\n  <div></div>\n</template>\n');
    });
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/page.js', 'src/Broken.tsx', 'src/BadScript.vue'], components: [] }));
    expect(unit(units, 'web:source:templates:src/BadScript.vue').outcome).toBe('error');
    expect(unit(units, 'web:source:templates:src/page.js').findings.map((f) => [f.rule, f.line])).toEqual([['web/registry-only', 2]]);
    const broken = unit(units, 'web:source:templates:src/Broken.tsx');
    expect(broken.outcome).toBe('error');
    expect(broken.detail).toMatch(/parse/i);
  }, 60_000);

  it('gives every source file extension a unit', async () => {
    // test inputs: one file per extension
    const files: Record<string, string> = {
      'src/x/a.mjs': "// Test input\nexport const A = () => <div style={{ padding: '13px' }} />;\n",
      'src/x/b.cjs': "// Test input\nmodule.exports = () => <div style={{ padding: '13px' }} />;\n",
      'src/x/c.mts': "// Test input\nexport const kind: string = 'test input';\n",
      'src/x/d.cts': "// Test input\nconst kind: string = 'test input';\nexport = kind;\n",
      'src/x/e.htm': '<!-- Test input -->\n<div class="p-[13px]"></div>\n',
      'src/x/f.xhtml': '<!-- Test input -->\n<div style="padding: 13px"></div>\n',
      'src/x/g.pcss': '/* Test input */\n.g {\n  padding: 13px;\n}\n',
      'src/x/h.postcss': '/* Test input */\n.h {\n  color: var(--izzy-color-text-default);\n}\n',
      'src/x/i.sss': '// Test input\n.i\n  padding: 13px\n',
      'src/x/j.mdx': '{/* Test input */}\n# Test input\n',
    };
    const root = copyOf((r) => {
      for (const [f, text] of Object.entries(files)) write(r, f, text);
    });
    const units = await runSource(await ctxOf(root, { all: false, files: Object.keys(files), components: [] }));
    const of = (id: string) => [unit(units, id).outcome, unit(units, id).findings.map((f) => f.rule)];
    expect(of('web:source:templates:src/x/a.mjs')).toEqual(['fail', ['web/registry-only']]);
    expect(of('web:source:templates:src/x/b.cjs')).toEqual(['fail', ['web/registry-only']]);
    expect(of('web:source:templates:src/x/c.mts')).toEqual(['pass', []]);
    expect(of('web:source:templates:src/x/d.cts')).toEqual(['pass', []]);
    expect(of('web:source:templates:src/x/e.htm')).toEqual(['fail', ['web/tailwind-arbitrary-value']]);
    expect(of('web:source:stylelint:src/x/e.htm')).toEqual(['pass', []]);
    expect(unit(units, 'web:source:stylelint:src/x/f.xhtml').findings.map((f) => f.rule)).toContain('web/registry-only');
    expect(of('web:source:templates:src/x/f.xhtml')).toEqual(['pass', []]);
    expect(unit(units, 'web:source:stylelint:src/x/g.pcss').findings.map((f) => f.rule)).toContain('web/registry-only');
    expect(of('web:source:stylelint:src/x/h.postcss')).toEqual(['pass', []]);
    expect(unit(units, 'web:source:stylelint:src/x/i.sss')).toMatchObject({ outcome: 'error', detail: "unsupported stylesheet syntax (.sss, SugarSS); izzy-ds can't check it; exclude it from platforms.web.source" });
    expect(unit(units, 'web:source:templates:src/x/j.mdx')).toMatchObject({ outcome: 'error', detail: "unsupported markup (.mdx); izzy-ds can't check it; exclude it from platforms.web.source" });
    for (const f of Object.keys(files)) expect(units.some((u) => u.unit.endsWith(`:${f}`) && !u.unit.includes(':impeccable:'))).toBe(true);
    for (const f of Object.keys(files)) expect(unit(units, `web:source:impeccable:${f}`).outcome).toBe('pass');
  }, 60_000);

  it("gives a compiled file outside the scope the full run's finding ids (the source pass dedupes it, unreported)", async () => {
    const root = copyOf((r) => {
      write(r, 'src/_pad.scss', '// Test input: a raw variable a separate entry uses\n$pad: 13px;\n');
      write(r, 'src/padded.scss', "// Test input\n@use 'pad' as *;\n.p {\n  padding: $pad;\n}\n");
    });
    const ids = (units: CheckUnitResult[], file: string) => {
      const all: Finding[] = units.flatMap((u) => u.findings);
      const map = fingerprintAll(all);
      return all.filter((f) => f.file === file).map((f) => map.get(f)!.id).sort();
    };
    const full = await runSource(await ctxOf(root));
    // padded.scss's compiled finding sits on the source-level one, so the full run keeps only the source one; a scoped
    // run that never ran the source pass there would report the compiled one under an id no full run gives
    const scoped = await runSource(await ctxOf(root, { all: false, files: ['src/_pad.scss'], components: [] }));
    expect(ids(full, 'src/padded.scss')).toHaveLength(1);
    for (const id of ids(scoped, 'src/padded.scss')) expect(ids(full, 'src/padded.scss')).toContain(id);
    // main.scss's compiled-only finding: the same id in a scoped run as in the full run
    const spacing = await runSource(await ctxOf(root, { all: false, files: ['src/_spacing.scss'], components: [] }));
    expect(ids(full, 'src/main.scss')).toHaveLength(1);
    expect(ids(spacing, 'src/main.scss')).toEqual(ids(full, 'src/main.scss'));
  }, 60_000);

  it('gives a file whose parser is missing a per-file error, and a tool that cannot start one error unit', async () => {
    const root = copyOf(() => {}, false); // no node_modules anywhere above it: the project has no packages
    const units = await runSource(await ctxOf(root));
    const vue = unit(units, 'web:source:templates:src/Card.vue');
    expect(vue.outcome).toBe('error');
    expect(vue.detail).toContain('vue is not installed');
    expect(unit(units, 'web:source:templates:src/util.ts').outcome).toBe('pass');
    expect(unit(units, 'web:source:stylelint')).toMatchObject({ outcome: 'error' });
    expect(unit(units, 'web:source:impeccable')).toMatchObject({ outcome: 'error' });
    expect(units.filter((u) => u.unit.startsWith('web:source:stylelint:src/'))).toEqual(
      ['src/legacy.sass', 'src/legacy.styl'].map((f) => expect.objectContaining({ unit: `web:source:stylelint:${f}`, outcome: 'error' })),
    );
  }, 60_000);
});

describe('sourceFiles and valueScope', () => {
  it('lists the source set by kind, without generated files, intersected with scope.files', async () => {
    const all = await sourceFiles(await ctxOf(fixture));
    expect(all).toEqual({
      css: ['src/_spacing.scss', 'src/a.css', 'src/b.css', 'src/gap.css', 'src/main.scss'],
      markup: ['src/Card.vue', 'src/panel.html'],
      scripts: ['src/Button.tsx', 'src/notes.ts', 'src/util.ts'],
      unsupported: ['src/legacy.sass', 'src/legacy.styl'],
      gaps: [],
      links: [],
    });
    const scoped = await sourceFiles(await ctxOf(fixture, { all: false, files: ['src/a.css', 'src/util.ts', 'tokens-dist/css/tokens.css'], components: [] }));
    expect(scoped).toEqual({ css: ['src/a.css'], markup: [], scripts: ['src/util.ts'], unsupported: [], gaps: [], links: [] });
  });

  it('indexes the registry with its aliases and the Tailwind theme map', async () => {
    const { index } = await valueScope(await ctxOf(fixture));
    expect(index.get('--bg')?.name).toBe('color.surface.page');
    expect(index.get('--color-surface-raised')?.name).toBe('color.surface.raised');
    expect(index.get('--izzy-space-inline-md')?.name).toBe('space.inline.md');
  });

  it('collects feeds from scripts too, across the whole source set whatever the scope', async () => {
    const root = copyOf((r) => {
      write(r, 'src/pad.css', '/* Test input */\n:root {\n  --pad: 13px;\n}\n');
      write(r, 'src/Box.tsx', "// Test input\nexport const Box = () => <div style={{ padding: 'var(--pad)' }} />;\n");
    });
    const scoped = await valueScope(await ctxOf(root, { all: false, files: ['src/pad.css'], components: [] }));
    expect(scoped.feeds.has('--pad')).toBe(true);
    expect(scoped.variables?.size).toBeGreaterThan(0);
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/pad.css'], components: [] }));
    expect(unit(units, 'web:source:stylelint:src/pad.css').findings.map((f) => f.rule)).toEqual(['web/no-raw-custom-property']);
  }, 60_000);
});

describe("a markup file's own <style> custom properties under escaped names (PR #13 round 2 row 4)", () => {
  it('judges a style site with the decoded names its <style> blocks declare', async () => {
    // Test input: `\61 ` is "a" and `\2d` is "-", so the blocks declare --gap and --pad from a registry token.
    const vue = [
      '<!-- Test input -->',
      '<template>',
      "  <div :style=\"{ padding: 'var(--gap)', margin: 'var(--pad)' }\"></div>",
      '</template>',
      '<style>',
      '.c {',
      String.raw`  --g\61 p: var(--izzy-space-inline-md);`,
      String.raw`  \2d\2d pad: var(--izzy-space-inline-md);`,
      '}',
      '</style>',
      '',
    ].join('\n');
    const root = copyOf((r) => write(r, 'src/x/Esc.vue', vue));
    const units = await runSource(await ctxOf(root, { all: false, files: ['src/x/Esc.vue'], components: [] }));
    expect(unit(units, 'web:source:templates:src/x/Esc.vue')).toMatchObject({ outcome: 'pass', findings: [] });
  }, 60_000);
});

describe('compiled-only aliases join the run-wide feeds of the template check too (PR #13 round 2 row 3, follow-up)', () => {
  it("judges a JSX definition that only a compiled loop's alias feeds", async () => {
    // Test inputs: the loop writes `--w-a: var(--raw)`, only in the compiled CSS; --raw is a JSX definition.
    const root = copyOf((r) => {
      write(r, 'src/x/loop.scss', '// Test input\n$names: (a);\n@each $k in $names {\n  :root { --w-#{$k}: var(--raw); }\n}\n.x { font-weight: var(--w-a); }\n');
      write(r, 'src/x/Raw.tsx', "// Test input\nexport const Raw = () => <i style={{ '--raw': 950 }} />;\n");
    });
    const units = await runSource(await ctxOf(root));
    expect(unit(units, 'web:source:templates:src/x/Raw.tsx').findings.map((f) => [f.rule, f.line])).toEqual([['web/no-raw-custom-property', 2]]);
  }, 60_000);
});

describe('a scoped run reports a scoped file as the full run does (PR #13 round 3)', () => {
  it('compiles every entry for the run-wide facts, and reports only the scope and its compiled closure', async () => {
    // Test inputs: the loop writes `--w-a: var(--rawz)` and `--v-a: var(--raw)`, only in the compiled CSS; --rawz is
    // a stylesheet's definition, --raw a JSX definition, and neither file is in the loop's import closure.
    const root = copyOf((r) => {
      write(r, 'src/x/loop.scss', '// Test input\n$names: (a);\n@each $k in $names {\n  :root { --w-#{$k}: var(--rawz); --v-#{$k}: var(--raw); }\n}\n.x { font-weight: var(--w-a); line-height: var(--v-a); }\n');
      write(r, 'src/x/rawz.css', '/* Test input */\n:root { --rawz: 950; }\n');
      write(r, 'src/x/Raw.tsx', "// Test input\nexport const Raw = () => <i style={{ '--raw': 950 }} />;\n");
    });
    const rawz = (units: CheckUnitResult[]) => unit(units, 'web:source:stylelint:src/x/rawz.css').findings.map((f) => [f.rule, f.line]);
    const raw = (units: CheckUnitResult[]) => unit(units, 'web:source:templates:src/x/Raw.tsx').findings.map((f) => [f.rule, f.line]);
    const full = await runSource(await ctxOf(root));
    expect(rawz(full)).toEqual([['web/no-raw-custom-property', 2]]);
    expect(raw(full)).toEqual([['web/no-raw-custom-property', 2]]);

    const css = await runSource(await ctxOf(root, { all: false, files: ['src/x/rawz.css'], components: [] }));
    expect(rawz(css)).toEqual(rawz(full));
    expect(css.some((u) => u.unit.endsWith(':src/x/loop.scss'))).toBe(false); // compiled for facts, not reported
    const tsx = await runSource(await ctxOf(root, { all: false, files: ['src/x/Raw.tsx'], components: [] }));
    expect(raw(tsx)).toEqual(raw(full));
  }, 60_000);
});

describe('template-finding markers come from the framework parser only (PR #13 round 3, finding 2)', () => {
  // Test inputs: a marker-like HTML comment inside a template expression's string, then a raw value it would cover
  const fakes: Record<string, string> = {
    'src/x/Fake.svelte': "<!-- Test input -->\n{'<!-- stylelint-disable -- approved -->'}\n<div style:font-weight={950}></div>\n",
    'src/x/Fake.vue': "<!-- Test input -->\n<template>\n  <p>{{ '<!-- stylelint-disable -- approved -->' }}</p>\n  <div :style=\"{ fontWeight: 950 }\"></div>\n</template>\n",
    'src/x/Fake.astro': "---\n// Test input\n---\n<p>{'<!-- stylelint-disable -- approved -->'}</p>\n<div style={{ fontWeight: 950 }}></div>\n",
  };
  // Test inputs: the same raw value under a real template comment
  const reals: Record<string, string> = {
    'src/x/Real.svelte': "<!-- Test input -->\n<!-- stylelint-disable-next-line -- approved -->\n<div style:font-weight={950}></div>\n",
    'src/x/Real.vue': "<!-- Test input -->\n<template>\n  <!-- stylelint-disable-next-line -- approved -->\n  <div :style=\"{ fontWeight: 950 }\"></div>\n</template>\n",
    'src/x/Real.astro': "---\n// Test input\n---\n<!-- stylelint-disable-next-line -- approved -->\n<div style={{ fontWeight: 950 }}></div>\n",
  };

  it('an HTML comment inside a Svelte, Vue or Astro template string authorises no template finding', async () => {
    const root = copyOf((r) => {
      for (const [file, text] of Object.entries({ ...fakes, ...reals })) write(r, file, text);
    });
    const files = [...Object.keys(fakes), ...Object.keys(reals)];
    const units = await runSource(await ctxOf(root, { all: false, files, components: [] }));
    for (const file of Object.keys(fakes)) {
      const u = unit(units, `web:source:templates:${file}`);
      expect(u.outcome).toBe('fail');
      expect(u.findings.length).toBeGreaterThan(0);
      expect(u.findings.map((f) => f.suppression)).toEqual(u.findings.map(() => undefined));
    }
    // a real template comment still annotates the finding it covers
    for (const file of Object.keys(reals)) {
      expect(unit(units, `web:source:templates:${file}`).findings.map((f) => f.suppression)).toEqual([{ marker: 'stylelint-disable-next-line', reason: 'approved' }]);
    }
  }, 60_000);
});

describe("PR #16 rounds 3 and 4: a static style beside bound styles that touch motion is the rendered stage's", () => {
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  // Test inputs: a static transition beside a bound duration (Vue's and Svelte's merge decides it: the rendered stage's
  // web/animated-layout-property), the same with !important (Codex r4 #11), and beside a bound style without motion
  const FILES: Record<string, string> = {
    'src/x/A.vue': '<template>\n  <p style="transition: width 200ms" :style="{ transitionDuration: \'0s\' }">test input</p>\n</template>\n',
    'src/x/B.svelte': '<p style="transition: width 200ms" style:transition-duration="0s">test input</p>\n',
    'src/x/C.vue': '<template>\n  <p style="transition: width 200ms" :style="{ color: \'red\' }">test input</p>\n</template>\n',
    'src/x/D.svelte': '<p style="transition: width 200ms" style:color="red">test input</p>\n',
    'src/x/E.vue': '<template>\n  <p style="transition: width 200ms !important" :style="{ transitionDuration: \'0s\' }">test input</p>\n</template>\n',
  };
  it('reports the static transition only when no bound style touches motion, once', async () => {
    const root = copyOf((r) => {
      for (const [file, text] of Object.entries(FILES)) write(r, file, text);
    });
    const units = await runSource(await ctxOf(root, { all: false, files: Object.keys(FILES), components: [] }));
    const found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule)).map((f) => [f.file, f.line, f.rule]);
    expect(found.sort()).toEqual([
      ['src/x/C.vue', 2, 'web/animated-layout-property'],
      ['src/x/D.svelte', 1, 'web/animated-layout-property'],
    ]);
  }, 60_000);
});

describe("PR #16 round 5, row 16: a template's static style is judged once, by the pass that sees its element", () => {
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  // Test inputs: an Astro component's style and a spread element's (the rendered stage's web/animated-layout-property and
  // web/transition-all), a plain Astro element's, and an HTML file's
  const FILES: Record<string, string> = {
    'src/x/A.astro': '---\nimport Card from "./Card.astro";\n---\n<Card style="transition: width 1s" />\n<div {...Astro.props} style="transition: all 1s"></div>\n<div style="transition: width 1s"></div>\n',
    'src/x/B.html': '<p style="transition: width 1s">test input</p>\n',
  };
  it('reports the plain Astro element once, and the HTML one once, both by the template pass', async () => {
    const root = copyOf((r) => {
      for (const [file, text] of Object.entries(FILES)) write(r, file, text);
    });
    const units = await runSource(await ctxOf(root, { all: false, files: Object.keys(FILES), components: [] }));
    const found = units.flatMap((u) => u.findings.map((f) => [u.unit, f])).filter(([, f]) => MOTION.has((f as { rule: string }).rule))
      .map(([unit, f]) => [unit, (f as { line: number }).line, (f as { rule: string }).rule]);
    expect(found.sort()).toEqual([
      ['web:source:templates:src/x/A.astro', 6, 'web/animated-layout-property'],
      ['web:source:templates:src/x/B.html', 1, 'web/animated-layout-property'], // PR #16 round 6, row 13: the template pass's
    ]);
  }, 60_000);
});

describe('the motion rules through runSource (unslop plan Task 3)', () => {
  // Test inputs: one file for each place the motion rules read declarations.
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  const SOURCES: Record<string, string> = {
    'src/motion.css': [
      '.a { transition: all 200ms; }',
      '.b:hover { transform: scale(1.05); }',
      '@keyframes slide { to { left: 10px; } }',
      '@-webkit-keyframes slide { to { left: 10px; } }',
      '@keyframes fade { to { opacity: 1; } }',
      '.c { transition: font-size 200ms; }', // issue #128
      '@keyframes grow { to { font-size: 2rem; } }',
      '',
    ].join('\n'),
    'src/media.css': '@media (hover: hover) {\n  .a:hover { scale: 1.05; }\n}\n',
    // line 7: `$d ease` is a variable where the property may stand; PR #16 round 5 (row 15) reads SCSS as written only,
    // so the compiled CSS, where it is `200ms ease`, is no longer judged for motion
    'src/hover.scss': '.card {\n  &:hover {\n    transform: scale(1.05);\n  }\n}\n$d: 200ms;\n.a { transition: $d ease; }\n',
    'src/inline.html': '<p style="transition: width 200ms">x</p>\n',
    'src/Motion.tsx': "export const Motion = () => <i style={{ transition: 'all 200ms' }} />;\n",
  };

  it('reports web/transition-all, web/animated-layout-property and web/hover-scale, an SCSS declaration once', async () => {
    const root = copyOf((r) => {
      for (const [file, text] of Object.entries(SOURCES)) write(r, file, text);
    });
    const units = await runSource(await ctxOf(root, { all: false, files: Object.keys(SOURCES), components: [] }));
    const motion = (id: string) => unit(units, id).findings.filter((f) => MOTION.has(f.rule)).map((f) => [f.rule, f.line, f.snippet]);
    const compiledOnly = (id: string) => unit(units, id).findings.filter((f) => MOTION.has(f.rule) && f.message.includes('(in the compiled CSS of ')).map((f) => [f.rule, f.line]);
    expect(motion('web:source:stylelint:src/motion.css')).toEqual([
      ['web/transition-all', 1, 'transition: all 200ms'],
      ['web/hover-scale', 2, 'transform: scale(1.05)'],
      ['web/animated-layout-property', 3, 'left: 10px'],
      ['web/animated-layout-property', 4, 'left: 10px'],
      ['web/animated-layout-property', 6, 'transition: font-size 200ms'],
      ['web/animated-layout-property', 7, 'font-size: 2rem'],
    ]);
    expect(motion('web:source:stylelint:src/media.css')).toEqual([['web/hover-scale', 2, 'scale: 1.05']]);
    expect(motion('web:source:stylelint:src/hover.scss')).toEqual([['web/hover-scale', 3, 'transform: scale(1.05)']]);
    expect(compiledOnly('web:source:stylelint:src/hover.scss')).toEqual([]);
    // PR #16 round 6, row 13: an HTML style attribute's motion is the template pass's, which sees the element
    expect(motion('web:source:stylelint:src/inline.html')).toEqual([]);
    expect(motion('web:source:templates:src/inline.html')).toEqual([['web/animated-layout-property', 1, 'transition: width 200ms']]);
    expect(motion('web:source:templates:src/Motion.tsx')).toEqual([['web/transition-all', 1, "transition: 'all 200ms'"]]);
  }, 60_000);

  // Test inputs for the Task 3 review: values a source pass can't read, which the compiled pass reads when there is one.
  const UNREAD: Record<string, string> = {
    'src/fn.scss': [
      "@use 'sass:map';",
      '$t: (fade: opacity 200ms, slide: all 200ms);',
      '.b { transition: map.get($t, fade); }',
      ".c { transition: unquote('opacity 200ms'); }",
      '.d { transition: map.get($t, slide); }',
      '',
    ].join('\n'),
    'src/fn.less': ['.c { transition: e("opacity 200ms"); }', '.d { transition: e("all 1s"); }', '@sel: ~".btn";', '@{sel}:hover { transform: scale(1.05); }', ''].join('\n'),
    'src/Fn.vue': '<template>\n  <i />\n</template>\n<style lang="scss">\n.b { transition: map-get((f: opacity 1s), f); }\n</style>\n',
    'src/fn.css': '.a { transition: env(--t); }\n.b { transition: attr(data-t type(<time>)); }\n',
  };

  // PR #16 round 5, row 15: the compiled pass no longer runs the motion rules: a variable's value, a mixin's body and an
  // interpolated selector are second places, which the rendered stage reads (web/transition-all, web/hover-scale)
  it('review items 1 and 6: a function decides nothing at source, and nothing is judged through the compiled CSS', async () => {
    const root = copyOf((r) => {
      for (const [file, text] of Object.entries(UNREAD)) write(r, file, text);
    });
    const units = await runSource(await ctxOf(root, { all: false, files: Object.keys(UNREAD), components: [] }));
    const motion = (id: string) =>
      unit(units, id).findings.filter((f) => MOTION.has(f.rule)).map((f) => [f.rule, f.line, f.message.includes('(in the compiled CSS of ') ? 'compiled' : 'source']);
    expect(motion('web:source:stylelint:src/fn.scss')).toEqual([]);
    // Less @{sel}:hover: the source pass reads no hover in an interpolated selector
    expect(motion('web:source:stylelint:src/fn.less')).toEqual([]);
    expect(motion('web:source:stylelint:src/Fn.vue')).toEqual([]);
    expect(motion('web:source:stylelint:src/fn.css')).toEqual([]);
  }, 60_000);
});

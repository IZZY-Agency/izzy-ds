// Plans 0-2's messages that name an izzy-ds command (follow-up to PR #21, pinned2). Two kinds:
// - stored or compared (a finding's message in `check --json` and the last report, the baseline): cliCommand's form, the
//   one plans store, relative to the root, so the same project at two checkout paths stores the same bytes, and a
//   finding's id never depends on the install;
// - what the terminal prints: check's report and build's error line rewrite the stored form through the one helper
//   apply's next steps go through (printedSteps / printedTexts), so the reader gets printedCli's form for their folder.
// Configs, specs, registries, installs and folders below are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCommand } from '../../src/cli/commands/build.js';
import { checkCommand, type CheckCliOptions } from '../../src/cli/commands/check.js';
import { LAST_REPORT_PATH } from '../../src/check/run.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { escapeControls } from '../../src/check/format.js';
import type { Compat } from '../../src/core/compat.js';
import { cliCommand, kitVersion, printedCli, printedSteps } from '../../src/lifecycle/package.js';
import { specIntegrityCheck } from '../../src/spec/integrity.js';
import { createTokensGenerator } from '../../src/tokens/generator.js';
import { fixtureAdapter } from '../fixtures/tokens/fixture-output.js';
import { testRegistry } from '../support/fixtures.js';
import { isolateGit } from '../support/git.js';
import { fakeIO, makeRepo, removeRepo } from '../support/repo.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { installKit } from '../lifecycle/helpers/install-kit.js';

const VERSION = kitVersion();
const COMPAT: Compat = { izzyDs: '0.0.0', tools: {} };
// test input: the design §6.2 example spec, at a spec format this version doesn't read
const BUTTON = fs
  .readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8')
  .replace('spec: izzy-ds/component@1', 'spec: izzy-ds/component@9');
const CONFIG = JSON.stringify({
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
  core: { level: 'strict' }, platforms: { web: { level: 'strict', source: ['src/**/*.css'] } }, outputs: ['web'],
});

const cleanup: string[] = [];
beforeEach(() => isolateGit());
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

// A project whose spec stage reports a missing specs/index.md (a spec at a format this version reads) or, with `unread`,
// a spec at a format it doesn't read; with `installed`, the kit installed at the root at this version.
async function project(installed: boolean, unread = false): Promise<string> {
  const root = fs.realpathSync.native(
    await makeRepo({
      '.izzy-ds/config.json': CONFIG,
      [REGISTRY_PATH]: JSON.stringify(testRegistry(['color.action.primary'])),
      'specs/components/button.md': unread ? BUTTON : BUTTON.replace('spec: izzy-ds/component@9', 'spec: izzy-ds/component@1'),
      'src/a.css': 'a {}\n',
    }),
  );
  cleanup.push(root);
  if (installed) installKit(root, VERSION);
  return root;
}

// `check` over the spec stage, core only, with the reader's shell in `cwd` (the root when absent).
async function check(root: string, opts: Partial<CheckCliOptions> = {}, cwd?: string) {
  const io = fakeIO(cwd ?? root);
  if (cwd !== undefined) io.findRoot = async () => root;
  const scope: Partial<CheckCliOptions> = opts.accept === undefined ? { coreOnly: true, stage: ['spec'] } : {};
  const code = await checkCommand({ tier: 'pr', ...scope, ...opts }, io, {
    host: 'darwin',
    deps: { adapters: [], coreChecks: [specIntegrityCheck], compat: COMPAT },
  });
  return { code, out: io.stdout.join(''), err: io.stderr.join('') };
}

interface JsonFinding { id: string; rule: string; message: string }
const findingsOf = (json: string): JsonFinding[] => (JSON.parse(json) as { findings: JsonFinding[] }).findings;

describe('a stored text names cliCommand’s form and no checkout path', () => {
  it.each([
    ['with no install (npx)', false, `npx izzy-ds@${VERSION}`],
    ['with the kit installed at this version', true, './node_modules/.bin/izzy-ds'],
  ])('%s: check --json and the last report are byte-identical at two checkout paths', async (_name, installed, stored) => {
    const messages: string[][] = [];
    for (const unread of [false, true]) {
      const [a, b] = [await project(installed, unread), await project(installed, unread)];
      expect(await cliCommand(a, '.')).toBe(stored);
      const [ra, rb] = [await check(a, { json: true }), await check(b, { json: true })];
      expect(ra.code).toBe(1);
      expect(ra.out).toBe(rb.out);
      for (const root of [a, b]) expect(ra.out).not.toContain(root);
      const lastA = fs.readFileSync(path.join(a, LAST_REPORT_PATH), 'utf8');
      expect(lastA).toBe(fs.readFileSync(path.join(b, LAST_REPORT_PATH), 'utf8'));
      expect(lastA).not.toContain(a);
      messages.push(...findingsOf(ra.out).map((f) => [f.rule, f.message]));
    }
    expect(messages).toContainEqual(['core/spec-index-stale', `specs/index.md is missing or out of date; run ${stored} build`]);
    // PR #37 review G06: names no command (migrate isn't built), so it is the same text with any install
    expect(messages).toContainEqual(['core/spec-format', 'unsupported spec format izzy-ds/component@9; this version of izzy-ds reads izzy-ds/component@1 and izzy-ds/pattern@1']);
  });

  it('a finding’s id is the same with and without the install (the baseline compares ids)', async () => {
    const ids = async (installed: boolean) => findingsOf((await check(await project(installed, true), { json: true })).out).map((f) => [f.rule, f.id]);
    expect(await ids(true)).toEqual(await ids(false));
    // the identity's snippet is the command-free text, so no prefix (install, kit version) reaches the id
    const [format] = (JSON.parse((await check(await project(true, true), { json: true })).out) as { findings: (JsonFinding & { snippet?: string })[] }).findings.filter(
      (f) => f.rule === 'core/spec-format',
    );
    expect(format!.snippet).toBe('unsupported spec format izzy-ds/component@9; this version of izzy-ds reads izzy-ds/component@1 and izzy-ds/pattern@1');
  });
});

describe('the terminal prints the form apply prints, through the same helper', () => {
  it.each([
    ['no install, at the root', false, false],
    ['no install, from a subfolder', false, true],
    ['installed, at the root', true, false],
    ['installed, from a subfolder', true, true],
  ])('%s', async (_name, installed, below) => {
    const seen = new Set<string>();
    for (const unread of [false, true]) {
      const root = await project(installed, unread);
      const cwd = below ? path.join(root, 'src') : root;
      const stored = findingsOf((await check(root, { json: true })).out);
      const human = await check(root, {}, below ? cwd : undefined);
      const cli = await printedCli(root, '.', undefined, cwd);
      for (const f of stored.filter((x) => x.rule === 'core/spec-index-stale')) {
        const [printed] = await printedSteps([f.message], root, '.', undefined, cwd);
        expect(printed).toContain(`run ${cli} `);
        expect(human.out).toContain(escapeControls(printed!));
        seen.add(f.rule);
      }
      if (!installed) expect(human.out).not.toContain(`npx izzy-ds@${VERSION} `);
    }
    expect([...seen].sort()).toEqual(['core/spec-index-stale']);
  });

  it.each([
    ['at the root', false],
    ['from a subfolder', true],
  ])('check --accept with no previous run names the printed form (%s)', async (_name, below) => {
    const root = await project(true);
    const cwd = below ? path.join(root, 'src') : root;
    const r = await check(root, { accept: '9f3a1c2b4d5e', reason: 'Jane Doe: test input' }, below ? cwd : undefined);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`no previous run; run ${await printedCli(root, '.', undefined, cwd)} check first\n`);
  });

  it('check --accept over a last report that is not one names the printed form', async () => {
    const root = await project(false);
    fs.mkdirSync(path.dirname(path.join(root, LAST_REPORT_PATH)), { recursive: true });
    fs.writeFileSync(path.join(root, LAST_REPORT_PATH), '{"version":1}');
    const r = await check(root, { accept: '9f3a1c2b4d5e', reason: 'Jane Doe: test input' });
    expect(r.err).toBe(`${LAST_REPORT_PATH} is not a check report; run ${await printedCli(root, '.', undefined, root)} check again\n`);
  });

  it.each([
    ['at the root', false],
    ['from a subfolder', true],
  ])('build’s refusal of a team-edited DESIGN.md mirror names the printed form (%s)', async (_name, below) => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    cleanup.push(root);
    const configFile = path.join(root, '.izzy-ds/config.json');
    fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), packageDir: 'app' }));
    fs.mkdirSync(path.join(root, 'app'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app/package.json'), JSON.stringify({ name: 'izzy-ds-test-app', private: true }));
    fs.writeFileSync(path.join(root, 'app/DESIGN.md'), 'The team wrote this: test input.\n');
    installKit(root, VERSION, 'app');
    const cwd = below ? path.join(root, 'app') : root;
    const out: string[] = [];
    const err: string[] = [];
    const code = await buildCommand({
      root: cwd,
      ...(below ? { findRoot: async () => root } : {}),
      out: (s) => void out.push(s),
      err: (s) => void err.push(s),
      generators: [createTokensGenerator(() => [fixtureAdapter])],
    });
    expect(code).toBe(2);
    const cli = await printedCli(root, 'app', undefined, cwd);
    expect(err.join('')).toBe(
      `izzy-ds build: app/DESIGN.md exists and isn't izzy-ds's mirror; move what you need into DESIGN.md, delete app/DESIGN.md, then run ${cli} build\n`,
    );
  });
});

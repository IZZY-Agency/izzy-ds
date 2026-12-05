// Plan 3 Task 15: `izzy-ds migrate` plans the migration of schema-bearing files (.izzy-ds/config.json's `version` and the
// repo's own specs' `spec: izzy-ds/<kind>@<n>`) to the formats this kit reads. No format change exists yet (MIGRATIONS is
// empty), so the real command plans nothing on today's files: the machinery is proven with test-only migrations passed
// through `opts.migrations` (and `current`), each labelled below as a test input. Every repository, config, spec and
// version number here is a test input too: the basic token fixture and the fixture specs, copied into temp folders.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { migrateCommand } from '../../src/cli/commands/migrate.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { buildProgram } from '../../src/cli/program.js';
import { CONFIG_PATH, ConfigError, parseConfig } from '../../src/core/config.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { CURRENT_FORMATS, MIGRATIONS, draftMigrate, planMigrate, type Migration } from '../../src/lifecycle/migrate.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { MAX_CONFIG_BYTES } from '../../src/lifecycle/adopt/levels.js';
import { ONLY_WRITE } from '../../src/lifecycle/plan/run.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { assertAllowed, loadOwnership } from '../../src/lifecycle/plan/ownership.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_PATH, PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { SPEC_FORMATS, SpecError, parseSpec } from '../../src/spec/parse.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeIO } from '../support/repo.js';
import { cliAt } from './helpers/printed.js';

const PLANNED = '2026-12-05T09:00:00.000Z'; // test input: a planning run's time (plan.createdAt)
const VERSION = kitVersion();
const SPECS_FIXTURE = fileURLToPath(new URL('../fixtures/specs', import.meta.url));
const BUTTON = 'specs/components/button.md';
const FORM_ROW = 'specs/patterns/form-row.md';

// Test inputs: migrations that exist only in this file. Each raises one format by one step, as a real one would.
const specFormat = (n: number) => (text: string) => text.replace(/^spec: izzy-ds\/(component|pattern)@\d+$/m, `spec: izzy-ds/$1@${n}`);
const SPEC_1_TO_2: Migration = { file: 'spec', from: 1, to: 2, apply: specFormat(2) };
const SPEC_2_TO_3: Migration = { file: 'spec', from: 2, to: 3, apply: specFormat(3) };
const SPEC_0_TO_1: Migration = { file: 'spec', from: 0, to: 1, apply: specFormat(1) };
const configVersion = (n: number) => (text: string) => JSON.stringify({ ...JSON.parse(text), version: n }, null, 2) + '\n';
const CONFIG_1_TO_2: Migration = { file: 'config', from: 1, to: 2, apply: configVersion(2) };

// one line per step: a run step's command, else `<kind> <path>`
const stepLine = (s: ApplyStep): string => (s.kind === 'run' ? s.command.join(' ') : s.kind === 'set-platform-config' ? `${s.kind} ${s.platform}` : `${s.kind} ${s.path}`);
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
// Review 1 M09: "writes nothing" is the checkout and the per-user state folder (the plan record lives there) unchanged
const snapshot = (r: { root: string; env: NodeJS.ProcessEnv }) => ({ checkout: digestTree(r.root), user: digestTree(path.dirname(r.env.XDG_CONFIG_HOME!)) });

// every file under `root`, with its digest: "writes nothing" is this map unchanged
function digestTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) out[path.relative(root, p).split(path.sep).join('/')] = `link:${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) walk(p);
      else out[path.relative(root, p).split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(root);
  return out;
}

// A home (role "both", the basic fixture's config) with the fixture specs under specs/: every file at today's formats.
async function homeRepo(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = await copyFixture('basic');
  fs.cpSync(SPECS_FIXTURE, path.join(root, 'specs'), { recursive: true });
  return { root, env: userEnv() };
}

// A consumer (test-input pin, never fetched here) whose mounted home mirror holds a spec at @0, a format that never
// existed (a test input): the mirror is the home's generated copy, never migrated here.
const MIRRORED = `${HOME_DIR}/specs/components/button.md`;
function consumerRepo(): { root: string; env: NodeJS.ProcessEnv } {
  const root = tempDir('izzy-ds-consumer-');
  const config = {
    version: 1,
    role: 'consumer',
    prefix: 'fx',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'strict' },
    platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
    home: { url: 'vendor/home', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }, // test input
  };
  write(root, CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
  write(root, MIRRORED, specFormat(0)(fs.readFileSync(path.join(SPECS_FIXTURE, 'components/button.md'), 'utf8')));
  return { root, env: userEnv() };
}

const plan = (r: { root: string; env: NodeJS.ProcessEnv }, opts: { migrations?: Migration[]; current?: { config: number; spec: number } } = {}) =>
  planMigrate(r.root, { createdAt: PLANNED, ...opts }, { env: r.env });
const refusal = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a refusal');
};

describe('the formats', () => {
  it("CURRENT_FORMATS.spec is the number in Plan 2's SPEC_FORMATS (component and pattern share it), config is 1, and no migration exists yet", () => {
    const n = (f: string) => Number(/@(\d+)$/.exec(f)![1]);
    expect(CURRENT_FORMATS.spec).toBe(n(SPEC_FORMATS.component));
    expect(n(SPEC_FORMATS.pattern)).toBe(n(SPEC_FORMATS.component));
    expect(CURRENT_FORMATS.config).toBe(1);
    expect(MIGRATIONS).toEqual([]);
  });

  // Task 15 ruling (coordinator, 2026-12-05): finalizePlan parses the config on disk (finalize.ts:91) and the config each
  // step leaves (loadOwnership, ownership.ts:385), so migrate can plan a config format change only while the config loader
  // reads both the version it migrates from and the current one. This fails on the day the schema's version or
  // CURRENT_FORMATS.config changes alone: the loader must read every version from 1 to the current one, and no newer one.
  it('the config loader reads every config version from 1 to CURRENT_FORMATS.config, and no newer one', () => {
    const base = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../fixtures/tokens/basic/.izzy-ds/config.json', import.meta.url)), 'utf8'));
    for (let v = 1; v <= CURRENT_FORMATS.config; v++) expect(parseConfig(JSON.stringify({ ...base, version: v })).version).toBe(v);
    expect(() => parseConfig(JSON.stringify({ ...base, version: CURRENT_FORMATS.config + 1 }))).toThrow(ConfigError);
  });

  // What a reader sees today for a format this kit doesn't read, pinned as it is (Task 15 ruling: no `run migrate` hint,
  // since @1 is the first format of both files, so every format refused today is newer or never existed).
  it("pins the spec parser's and the config loader's refusals of another format as they are", () => {
    const button = fs.readFileSync(path.join(SPECS_FIXTURE, 'components/button.md'), 'utf8');
    const spec = (() => {
      try {
        parseSpec(specFormat(2)(button), BUTTON);
      } catch (e) {
        return e;
      }
    })();
    expect(spec).toBeInstanceOf(SpecError);
    expect((spec as SpecError).message).toContain('unsupported spec format izzy-ds/component@2; this version of izzy-ds reads izzy-ds/component@1 and izzy-ds/pattern@1');
    const base = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../fixtures/tokens/basic/.izzy-ds/config.json', import.meta.url)), 'utf8'));
    expect(() => parseConfig(JSON.stringify({ ...base, version: 2 }))).toThrow(new ConfigError('version', 'Invalid input: expected 1'));
  });
});

describe('draftMigrate (the steps before finalizePlan)', () => {
  it('with a test-only config migration 1→2 and current.config 2, drafts exactly one config integrate plus build', async () => {
    const r = await homeRepo();
    const before = read(r.root, CONFIG_PATH);
    const d = await draftMigrate(r.root, { createdAt: PLANNED, migrations: [CONFIG_1_TO_2], current: { config: 2, spec: 1 } });
    expect(d.command).toBe('migrate');
    expect(d.steps).toEqual([
      { kind: 'integrate', path: CONFIG_PATH, before, after: configVersion(2)(before), description: expect.stringContaining('version 1 to version 2') },
      { kind: 'run', command: ['izzy-ds', 'build'], description: expect.any(String) },
    ]);
  });

  it("in a consumer, a config migration drafts its integrate and no build (a consumer builds nothing)", async () => {
    const r = consumerRepo();
    const d = await draftMigrate(r.root, { createdAt: PLANNED, migrations: [CONFIG_1_TO_2], current: { config: 2, spec: 1 } });
    expect(d.steps!.map((s) => s.kind)).toEqual(['integrate']);
  });

  it('chains migrations from a file’s version to the current one as one integrate per file', async () => {
    const r = await homeRepo();
    const d = await draftMigrate(r.root, { createdAt: PLANNED, migrations: [SPEC_2_TO_3, SPEC_1_TO_2], current: { config: 1, spec: 3 } });
    expect(d.steps!.map((s) => stepLine(s))).toEqual([`integrate ${BUTTON}`, `integrate ${FORM_ROW}`, 'izzy-ds build']);
    const button = d.steps![0]!;
    expect(button.kind === 'integrate' && button.after).toBe(specFormat(3)(read(r.root, BUTTON)));
  });
});

describe('planMigrate', () => {
  it('with no migrations, plans nothing on a current home', async () => {
    const r = await homeRepo();
    const p = await plan(r);
    expect(p.command).toBe('migrate');
    expect({ steps: p.steps, conflicts: p.conflicts }).toEqual({ steps: [], conflicts: [] });
  });

  it("with a test-only spec migration, plans one integrate per spec plus build, and each integrate passes assertAllowed('migrate', …)", async () => {
    const r = await homeRepo();
    const p = await plan(r, { migrations: [SPEC_1_TO_2], current: { config: 1, spec: 2 } });
    expect(p.steps.map((s) => stepLine(s))).toEqual([`integrate ${BUTTON}`, `integrate ${FORM_ROW}`, 'izzy-ds build']);
    const own = await loadOwnership(r.root);
    const journal = await loadJournal(r.root);
    for (const s of p.steps) expect(() => assertAllowed('migrate', s, own, journal)).not.toThrow();
    expect(p.base[BUTTON]).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('refuses a spec made by a newer izzy-ds, writing nothing', async () => {
    const r = await homeRepo();
    write(r.root, BUTTON, specFormat(3)(read(r.root, BUTTON)));
    const before = snapshot(r);
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toContain(`made by a newer izzy-ds (${BUTTON}@3)`);
    expect(snapshot(r)).toEqual(before);
  });

  it('refuses a config made by a newer izzy-ds, writing nothing', async () => {
    const r = await homeRepo();
    write(r.root, CONFIG_PATH, configVersion(2)(read(r.root, CONFIG_PATH)));
    const before = snapshot(r);
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toContain(`made by a newer izzy-ds (${CONFIG_PATH}@2)`);
    expect(snapshot(r)).toEqual(before);
  });

  it('refuses a spec format no migration leads from, naming the file and the format', async () => {
    const r = await homeRepo();
    write(r.root, BUTTON, specFormat(0)(read(r.root, BUTTON)));
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON} is izzy-ds/component@0, and izzy-ds ${VERSION} has no migration from it to izzy-ds/component@1`);
  });

  // Known limit (Task 15 ruling): finalizePlan parses the config each step leaves with this kit's loader, which reads only
  // version 1. The reader gets that in plain words, not zod's.
  it('says in plain words that it cannot plan a config migration this kit’s config loader cannot read', async () => {
    const r = await homeRepo();
    const before = snapshot(r);
    const e = await refusal(plan(r, { migrations: [CONFIG_1_TO_2], current: { config: 2, spec: 1 } }));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(
      `izzy-ds ${VERSION} can't plan migrating ${CONFIG_PATH} from version 1 to version 2: its config loader doesn't read version 2, so the plan can't be checked`,
    );
    expect(e.message).not.toContain('Invalid input');
    expect(snapshot(r)).toEqual(before);
  });

  it("never migrates a consumer's mirror under .izzy-ds/home/specs, even with a migration that would apply to it", async () => {
    const r = consumerRepo();
    for (const migrations of [undefined, [SPEC_0_TO_1]]) {
      const p = await plan(r, migrations === undefined ? {} : { migrations });
      expect({ steps: p.steps, conflicts: p.conflicts }).toEqual({ steps: [], conflicts: [] });
    }
    expect(read(r.root, MIRRORED)).toContain('spec: izzy-ds/component@0');
  });
});

describe('izzy-ds migrate (the command)', () => {
  const run = async (r: { root: string; env: NodeJS.ProcessEnv }, deps: Parameters<typeof migrateCommand>[2] = {}) => {
    const io = { ...fakeIO(r.root, r.env), now: () => PLANNED };
    const code = await migrateCommand({}, io, deps);
    return { code, out: io.stdout.join(''), err: io.stderr.join('') };
  };

  it('is a built command: registered, and no longer in NOT_BUILT', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('migrate');
    const cmd = buildProgram().commands.find((c) => c.name() === 'migrate');
    expect(cmd?.description()).not.toMatch(/not built/);
  });

  it('on a current repository says there is nothing to migrate, exits 0 and writes nothing', async () => {
    const r = await homeRepo();
    const before = snapshot(r);
    expect(await run(r)).toEqual({
      code: 0,
      out: 'izzy-ds migrate: every schema-bearing file is at the format this izzy-ds reads (.izzy-ds/config.json version 1, izzy-ds/component@1, izzy-ds/pattern@1); nothing to apply\n',
      err: '',
    });
    expect(snapshot(r)).toEqual(before);
  });

  it('on a repository whose config or spec names a newer format, exits 2 with one line and writes nothing', async () => {
    for (const [rel, change] of [
      [CONFIG_PATH, configVersion(2)],
      [BUTTON, specFormat(2)],
    ] as const) {
      const r = await homeRepo();
      write(r.root, rel, change(read(r.root, rel)));
      const before = snapshot(r);
      expect(await run(r)).toEqual({
        code: 2,
        out: '',
        err: `izzy-ds migrate: ${rel} was made by a newer izzy-ds (${rel}@2); izzy-ds ${VERSION} reads ${rel === CONFIG_PATH ? 'version 1' : 'izzy-ds/component@1 and izzy-ds/pattern@1'}, so install a newer izzy-ds to migrate it\n`,
      });
      expect(snapshot(r)).toEqual(before);
    }
  });

  it('with a test-only migration, writes the plan and prints its steps and the apply that names it', async () => {
    const r = await homeRepo();
    const res = await run(r, { migrations: [SPEC_1_TO_2], current: { config: 1, spec: 2 } });
    expect(res.code).toBe(0);
    const p: Plan = await readPlan(r.root);
    const cli = await cliAt(r.root);
    expect(res.out.split('\n')).toEqual([
      `izzy-ds migrate: planned 3 steps in ${PLAN_PATH} (the diff is in .izzy-ds/plan.diff)`,
      `  integrate ${BUTTON}`,
      `  integrate ${FORM_ROW}`,
      `  run ${cli} build`,
      `next: ${cli} apply --plan ${printedWord(p.digest)}`,
      '',
    ]);
  });
});

describe('review 1: the migration list and each leg', () => {
  // M05: two migrations of one file type from one format are a kit bug, refused before any callback runs
  it('refuses a migration list with two migrations of one file type from one format, whatever their order', async () => {
    const r = await homeRepo();
    let called = 0;
    const other: Migration = { file: 'spec', from: 1, to: 2, apply: (t) => (called++, specFormat(2)(t)) };
    for (const migrations of [[SPEC_1_TO_2, other], [other, SPEC_1_TO_2]]) {
      const e = await refusal(draftMigrate(r.root, { createdAt: PLANNED, migrations, current: { config: 1, spec: 2 } }));
      expect(e).toBeInstanceOf(PlanError);
      expect(e.message).toBe(`izzy-ds ${VERSION} lists 2 migrations of the spec format from 1; each format has one way forward`);
    }
    expect(called).toBe(0);
  });

  // M06: each leg leaves exactly the format it claims, of the same kind
  it('refuses a leg that leaves another format, even when the next leg would hide it', async () => {
    const r = await homeRepo();
    const lazy: Migration = { file: 'spec', from: 1, to: 2, apply: (t) => t }; // test input: claims @2, leaves @1
    const e = await refusal(draftMigrate(r.root, { createdAt: PLANNED, migrations: [lazy, SPEC_2_TO_3], current: { config: 1, spec: 3 } }));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: izzy-ds ${VERSION}'s migration from izzy-ds/component@1 to izzy-ds/component@2 left izzy-ds/component@1`);
  });

  it('refuses a leg that changes a component into a pattern', async () => {
    const r = await homeRepo();
    const swap: Migration = { file: 'spec', from: 1, to: 2, apply: (t) => t.replace(/^spec: izzy-ds\/component@1$/m, 'spec: izzy-ds/pattern@2').replace(/^spec: izzy-ds\/pattern@1$/m, 'spec: izzy-ds/pattern@2') }; // test input
    const e = await refusal(draftMigrate(r.root, { createdAt: PLANNED, migrations: [swap], current: { config: 1, spec: 2 } }));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: izzy-ds ${VERSION}'s migration from izzy-ds/component@1 to izzy-ds/component@2 left izzy-ds/pattern@2`);
  });

  it('refuses a config leg that leaves another version', async () => {
    const r = await homeRepo();
    const skip: Migration = { file: 'config', from: 1, to: 2, apply: configVersion(3) }; // test input: claims 2, leaves 3
    const e = await refusal(draftMigrate(r.root, { createdAt: PLANNED, migrations: [skip], current: { config: 2, spec: 1 } }));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${CONFIG_PATH}: izzy-ds ${VERSION}'s migration from version 1 to version 2 left version 3`);
  });

  it('names the file and the leg when a migration throws, writing nothing', async () => {
    const r = await homeRepo();
    const broken: Migration = { file: 'spec', from: 1, to: 2, apply: () => { throw new Error('no anatomy section'); } }; // test input
    const before = snapshot(r);
    const e = await refusal(plan(r, { migrations: [broken], current: { config: 1, spec: 2 } }));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: izzy-ds ${VERSION}'s migration from izzy-ds/component@1 to izzy-ds/component@2 failed: no anatomy section`);
    expect(snapshot(r)).toEqual(before);
  });
});

describe('review 1: what migrate reads, and how it refuses', () => {
  const button = () => fs.readFileSync(path.join(SPECS_FIXTURE, 'components/button.md'), 'utf8');

  // M02: the config is read as the config editors read it (adopt --level): bounded, one value per key
  it('refuses a config larger than the editors read, by name, writing nothing', async () => {
    const r = await homeRepo();
    const config = JSON.parse(read(r.root, CONFIG_PATH));
    write(r.root, CONFIG_PATH, JSON.stringify({ ...config, prefix: 'x'.repeat(MAX_CONFIG_BYTES) })); // test input
    const before = snapshot(r);
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${CONFIG_PATH} is larger than ${MAX_CONFIG_BYTES} bytes; izzy-ds doesn't migrate it`);
    expect(snapshot(r)).toEqual(before);
  });

  it('refuses a config with a duplicate key, not JSON, or not an object, by name', async () => {
    const r = await homeRepo();
    const text = read(r.root, CONFIG_PATH);
    for (const [bad, why] of [
      [text.replace('"version": 1,', '"version": 2, "version": 1,'), 'duplicate-key'], // test input: the last value would win in JSON.parse
      ['{ "version": 1, ', 'not-json'],
      ['[1]', 'not an object'],
    ] as const) {
      write(r.root, CONFIG_PATH, bad);
      const e = await refusal(plan(r));
      expect(e).toBeInstanceOf(PlanError);
      expect(e.message).toBe(`${CONFIG_PATH} isn't a JSON object izzy-ds can read (${why})`);
    }
  });

  // M03: the spec's format tag is read by the spec parser's own rule
  it('refuses a spec format tag the parser refuses (@01 is not @1), naming the file', async () => {
    const r = await homeRepo();
    write(r.root, BUTTON, button().replace('spec: izzy-ds/component@1', 'spec: izzy-ds/component@01'));
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: unsupported spec format izzy-ds/component@01; izzy-ds ${VERSION} migrates izzy-ds/component@<n> and izzy-ds/pattern@<n>`);
  });

  it('refuses frontmatter the parser refuses (an alias, no format), naming the file', async () => {
    const r = await homeRepo();
    write(r.root, BUTTON, button().replace('status: stable', 'status: &s stable\nx: *s')); // test input: a YAML alias
    let e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: (frontmatter): YAML aliases are not allowed in a spec`);
    write(r.root, BUTTON, button().replace(/^spec: .*\n/m, ''));
    e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toBe(`${BUTTON}: names no spec format; izzy-ds ${VERSION} migrates izzy-ds/component@<n> and izzy-ds/pattern@<n>`);
  });

  // M04: the files the spec loader reads, by its own listing
  it('reads the files the spec loader reads: not a .MD file, nor a file outside specs/components and specs/patterns', async () => {
    const r = await homeRepo();
    write(r.root, 'specs/components/extra.MD', specFormat(2)(button())); // test inputs: files the loader never reads
    write(r.root, 'specs/drafts/button.md', specFormat(2)(button()));
    const p = await plan(r);
    expect({ steps: p.steps, conflicts: p.conflicts }).toEqual({ steps: [], conflicts: [] });
  });

  it('reads a contained spec link the loader reads: a newer spec behind it is refused', async () => {
    const r = await homeRepo();
    write(r.root, 'docs/old/button.md', specFormat(2)(button())); // test input
    fs.symlinkSync('../../docs/old/button.md', path.join(r.root, 'specs/components/linked.md'));
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toContain('made by a newer izzy-ds (specs/components/linked.md@2)');
  });

  // M07(b): a spec link is never written through, so its integrate is a conflict; the build goes with the last integrate
  it('plans no build when every integrate became a conflict, and the command exits 1 naming the conflict', async () => {
    const r = await homeRepo();
    for (const rel of [BUTTON, FORM_ROW]) fs.rmSync(path.join(r.root, rel));
    write(r.root, 'docs/old/button.md', specFormat(0)(button())); // test input
    fs.symlinkSync('../../docs/old/button.md', path.join(r.root, 'specs/components/linked.md'));
    const p = await plan(r, { migrations: [SPEC_0_TO_1] });
    expect(p.steps).toEqual([]);
    expect(p.conflicts).toEqual([{ path: 'specs/components/linked.md', reason: 'is a symlink; izzy-ds never writes through one' }]);
    const io = { ...fakeIO(r.root, r.env), now: () => PLANNED };
    expect(await migrateCommand({}, io, { migrations: [SPEC_0_TO_1] })).toBe(1);
    expect(io.stdout.join('')).toBe(
      [
        `izzy-ds migrate: planned 0 steps in ${PLAN_PATH} (the diff is in .izzy-ds/plan.diff)`,
        'izzy-ds migrate: 1 conflict; apply refuses this plan until they are resolved:',
        '  specs/components/linked.md: is a symlink; izzy-ds never writes through one',
        '',
      ].join('\n'),
    );
  });

  // M07(a) guard: apply backs up only plan.base, never a run step's outputs; migrate's build may write specs/index.md and
  // tokens-dist/**. The day a real migration exists, its build must carry a declared write set the engine backs up.
  it('has no real migration while its build carries no declared write set', async () => {
    const r = await homeRepo();
    const d = await draftMigrate(r.root, { createdAt: PLANNED, migrations: [SPEC_1_TO_2], current: { config: 1, spec: 2 } });
    const build = d.steps!.find((s) => s.kind === 'run');
    const declared = build?.kind === 'run' && build.command.some((a) => a.startsWith(ONLY_WRITE));
    expect(MIGRATIONS.length === 0 || declared).toBe(true);
  });

  // M08: the lifecycle's package-directory gate, as sync applies it
  it("refuses a config's packageDir the lifecycle gate refuses, naming the config", async () => {
    const r = await homeRepo();
    write(r.root, CONFIG_PATH, JSON.stringify({ ...JSON.parse(read(r.root, CONFIG_PATH)), packageDir: 'apps/My App' }, null, 2)); // test input
    const e = await refusal(plan(r));
    expect(e).toBeInstanceOf(PlanError);
    expect(e.message).toMatch(/\(in \.izzy-ds\/config\.json\)$/);
  });

  // M01: a command in a refusal reaches the reader in the printed form, naming the root when the shell is elsewhere
  it("prints the finalizer's build hint with the root, run from another folder", async () => {
    const r = await homeRepo();
    write(r.root, REGISTRY_PATH, '{ not json'); // test input: a registry izzy-ds can't read
    const elsewhere = tempDir('izzy-ds-shell-');
    const io = { ...fakeIO(elsewhere, r.env), findRoot: async () => r.root, now: () => PLANNED };
    expect(await migrateCommand({}, io)).toBe(2);
    expect(io.stderr.join('')).toContain(`; run ${cliAt(r.root)} build to rewrite it, then plan again\n`);
  });
});

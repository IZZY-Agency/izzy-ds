// Every owner, config, CODEOWNERS file and spec text below is a test input; the Button spec is Plan 2's labelled
// fixture (test/fixtures/specs/components/button.md, design §6.2's example).
import { chmod, mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildError, runBuild } from '../../src/build/run-build.js';
import { generators } from '../../src/build/generators.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import {
  CODEOWNERS_CANDIDATES,
  CODEOWNERS_MARKER,
  MAX_OWNERS,
  MAX_OWNERS_CHARS,
  NO_OWNERS_NOTE,
  OWNERS_PATH,
  OwnersError,
  codeownersGenerator,
  codeownersPath,
  codeownersSteps,
  isKitCodeownersBlock,
  parseOwners,
  readOwners,
  renderCodeownersBlock,
  skippedNote,
} from '../../src/lifecycle/codeowners.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { PROTECTED_KIT_BLOCKS } from '../../src/lifecycle/plan/ownership.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const OWNER = '@octo-org/design-system'; // test input
const HOME_PIN = { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) };
const WEB = { web: { level: 'strict', source: ['src/**/*.tsx'] } };
const homeConfig = () => testConfig({ role: 'home', outputs: ['web'], platforms: WEB });
const consumerConfig = () => testConfig({ role: 'consumer', outputs: [], home: HOME_PIN, platforms: WEB });
const BUTTON = path.join(import.meta.dirname, '../fixtures/specs/components/button.md');
const TEAM = '# team owners (test input)\n* @octo-org/everyone\n/docs/ @octo-org/writers\n';
const REJECTED = '---\nspec: izzy-ds/component@1\nname: broken\n---\n'; // test input parseSpec rejects

const HOME_LINES = ['/tokens/', '/specs/', '/.izzy-ds/reviews/', '/.izzy-ds/baseline.json', '/.izzy-ds/config.json'];
const CONSUMER_EXTRA = ['/.izzy-ds/home/', '/PRODUCT.md', '/DESIGN.md', '/.impeccable/design.json'];
const lines = (patterns: string[], owners = [OWNER]) => patterns.map((p) => `${p} ${owners.join(' ')}`).join('\n') + '\n';
// The block as renderCodeownersBlock writes it: `# izzy-ds sha256:<hex of the body>`, then the body.
const signed = (body: string) => `# izzy-ds sha256:${sha256(body.replace(/\n$/, '')).slice(7)}\n${body}`;
const block = (patterns: string[], owners = [OWNER]) => signed(lines(patterns, owners));

const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('constants', () => {
  it('protects every CODEOWNERS candidate with the kit marker (Task 2 PROTECTED_KIT_BLOCKS)', () => {
    expect(CODEOWNERS_MARKER).toBe('izzy-ds');
    expect(OWNERS_PATH).toBe('.izzy-ds/codeowners');
    for (const p of CODEOWNERS_CANDIDATES) expect(PROTECTED_KIT_BLOCKS).toContainEqual({ path: p, marker: CODEOWNERS_MARKER });
    expect([...CODEOWNERS_CANDIDATES]).toEqual(['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']);
  });
  it('registers the generator once, named codeowners, for the home role', () => {
    expect(generators.filter((g) => g.name === 'codeowners')).toEqual([codeownersGenerator]);
    expect(codeownersGenerator.roles ?? ['home']).toEqual(['home']);
  });
});

describe('parseOwners', () => {
  it('reads one owner per line and skips comments and blank lines', () => {
    expect(parseOwners(`${OWNER}\n# comment\n`)).toEqual([OWNER]);
    expect(parseOwners('\n  @octo-org  # inline comment\ndesign@example.com\r\n')).toEqual(['@octo-org', 'design@example.com']);
    expect(parseOwners('# only comments\n\n')).toEqual([]);
  });
  it('throws OwnersError with the 1-based line for an owner it cannot use', () => {
    const at = (text: string) => {
      try {
        parseOwners(text);
      } catch (e) {
        expect(e).toBeInstanceOf(OwnersError);
        return (e as OwnersError).line;
      }
      return null;
    };
    expect(at('octo')).toBe(1);
    expect(at(`${OWNER}\n# c\n@a @b\n`)).toBe(3);
    expect(at('@octo/team/extra')).toBe(1);
    expect(at('@octo_org')).toBe(1);
  });
  it(`caps the owners at ${MAX_OWNERS} and the file at ${MAX_OWNERS_CHARS} characters, naming the line that goes over`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `@team-${i}`); // test inputs
    expect(parseOwners([...many(MAX_OWNERS), '@team-0'].join('\n'))).toEqual(many(MAX_OWNERS));
    expect(() => parseOwners(many(MAX_OWNERS + 1).join('\n'))).toThrow(expect.objectContaining({ name: 'OwnersError', line: MAX_OWNERS + 1 }));
    const long = `${OWNER}\n${'#'.repeat(MAX_OWNERS_CHARS)}\n`; // a comment line that takes the file over the cap
    expect(() => parseOwners(long)).toThrow(expect.objectContaining({ name: 'OwnersError', line: 2 }));
    expect(parseOwners(`${OWNER}\n${'#'.repeat(MAX_OWNERS_CHARS - OWNER.length - 2)}\n`)).toEqual([OWNER]);
  });
});

describe('renderCodeownersBlock', () => {
  it('renders the home patterns, then the sorted implementations', () => {
    expect(renderCodeownersBlock({ owners: [OWNER, 'design@example.com'], implementations: ['src/b.tsx', 'src/a.tsx', 'src/a.tsx'], consumer: false })).toBe(
      block([...HOME_LINES, '/src/a.tsx', '/src/b.tsx'], [OWNER, 'design@example.com']),
    );
  });
  it('adds the root copies in a consumer', () => {
    expect(renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true })).toBe(block([...HOME_LINES, ...CONSUMER_EXTRA]));
  });
  it('escapes a space, and refuses a newline', () => {
    const out = renderCodeownersBlock({ owners: [OWNER], implementations: ['Sources/My View.swift'], consumer: false });
    expect(out).toContain(`/Sources/My\\ View.swift ${OWNER}\n`);
    expect(() => renderCodeownersBlock({ owners: [OWNER], implementations: ['a\nb.tsx'], consumer: false })).toThrow();
  });
  it('never renders a path holding * ? [ ] ! # or a backslash (GitHub: escaping # with \\ does not work)', () => {
    for (const bad of ['src/*', '*', 'src/a?.tsx', 'src/[ab].tsx', '!src/a.tsx', 'src/a#b.tsx', '#x/a.kt', 'src\\a.tsx'])
      expect(() => renderCodeownersBlock({ owners: [OWNER], implementations: [bad], consumer: false }), bad).toThrow();
  });
  it('adds a comment line per skipped path, under the digest', () => {
    const skipped = [{ spec: 'Button', platform: 'web' as const, path: 'src/*' }];
    const out = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: false, skipped });
    expect(out).toBe(signed(`${lines(HOME_LINES)}# ${skippedNote(skipped[0]!)}\n`));
    expect(skippedNote(skipped[0]!)).toBe(`izzy-ds left Button implementations.web "src/*" out of CODEOWNERS: a pattern can't hold * ? [ ] ! # or \\`);
  });
  it('throws on no owners, or an owner parseOwners would refuse', () => {
    expect(() => renderCodeownersBlock({ owners: [], implementations: [], consumer: false })).toThrow();
    expect(() => renderCodeownersBlock({ owners: ['@a\n/x @b'], implementations: [], consumer: false })).toThrow();
  });
});

describe('codeownersPath', () => {
  it('picks the first existing candidate, else .github/CODEOWNERS', async () => {
    expect(await codeownersPath(await repo({}))).toBe('.github/CODEOWNERS');
    expect(await codeownersPath(await repo({ CODEOWNERS: TEAM }))).toBe('CODEOWNERS');
    expect(await codeownersPath(await repo({ 'docs/CODEOWNERS': TEAM, CODEOWNERS: TEAM }))).toBe('CODEOWNERS');
    expect(await codeownersPath(await repo({ 'docs/CODEOWNERS': TEAM, '.github/CODEOWNERS': TEAM }))).toBe('.github/CODEOWNERS');
  });
  it('passes over a directory and a name in another case, as GitHub does', async () => {
    expect(await codeownersPath(await repo({ '.github/CODEOWNERS/notes.md': 'x\n', CODEOWNERS: TEAM }))).toBe('CODEOWNERS');
    expect(await codeownersPath(await repo({ '.github/codeowners': TEAM, CODEOWNERS: TEAM }))).toBe('CODEOWNERS');
  });
});

describe('codeownersSteps', () => {
  it('plans one consumer block with the spec implementations and skips a spec parseSpec rejects', async () => {
    const root = await repo({});
    const specFiles = [
      { path: '.izzy-ds/home/specs/components/button.md', text: await readFile(BUTTON, 'utf8') },
      { path: '.izzy-ds/home/specs/components/broken.md', text: REJECTED },
    ];
    const out = await codeownersSteps(root, consumerConfig(), specFiles, [OWNER]);
    const want = block([...HOME_LINES, ...CONSUMER_EXTRA, '/src/components/Button.tsx']);
    // no block on disk yet: the first one gives the Button implementation to the owners, so apply asks (Task 9 fix round 1)
    expect(out.steps).toEqual([{ kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block: want, confirm: 'needs-confirmation' }]);
    expect(out.notes).toEqual([`.github/CODEOWNERS: the izzy-ds block changes who approves implementation paths, so apply asks first: adds /src/components/Button.tsx ${OWNER}`]);
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: want });
  });
  it('writes no block with no owners, and notes how to enable it', async () => {
    const root = await repo({});
    expect(await codeownersSteps(root, consumerConfig(), [], [])).toEqual({ steps: [], conflicts: [], notes: [NO_OWNERS_NOTE], kitBlocks: {} });
    expect(NO_OWNERS_NOTE).toBe('set owners in .izzy-ds/codeowners to enable CODEOWNERS');
  });
  it('D04: a block whose own digest line matches is never taken for the kit\'s: the expected text is regenerated, so finalizePlan asks', async () => {
    const config = consumerConfig();
    const fresh = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    // test input: the team changed a fixed rule's owner and signed the block themselves; the implementation lines are the kit's
    const [, ...body] = fresh.split('\n');
    const teamBody = body.map((l) => (l.startsWith('/PRODUCT.md ') ? '/PRODUCT.md @octo-org/someone-else' : l)).join('\n');
    const forged = `# izzy-ds sha256:${sha256(teamBody.replace(/\n$/, '')).slice('sha256:'.length)}\n${teamBody}`; // signed as findBlock reads it
    expect(forged).not.toBe(fresh);
    const root = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', forged), [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    const out = await codeownersSteps(root, config, [], [OWNER]);
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh });
    const plan = await finalizePlan(root, { command: 'adopt', phase: 'test', createdAt: '2026-11-26', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.steps).toEqual([{ ...out.steps[0], confirm: 'needs-confirmation', expect: fresh }]);
  });
  it('D04: the previous sync\'s block, regenerated from the mounted home, is the expected text; any other is not', async () => {
    const config = consumerConfig();
    const old = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    const root = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', old) });
    expect((await codeownersSteps(root, config, [], [OWNER], [])).kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: old.replace(/\n$/, '') });
  });
  it("a block of the kit's lines but not its regenerated text, or holding a team line, makes finalizePlan ask", async () => {
    const config = consumerConfig();
    const fresh = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    const older = lines(['/tokens/', '/specs/']); // the kit's own lines, from an older block
    const kitRoot = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', older) });
    const kit = await codeownersSteps(kitRoot, config, [], [OWNER], []);
    expect(kit.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh }); // D04: derived, never trusted

    const planted = upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', `/secrets/ @octo-org/security\n${older}`);
    const root = await repo({ '.github/CODEOWNERS': planted, [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    const out = await codeownersSteps(root, config, [], [OWNER]);
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh });
    const plan = await finalizePlan(root, { command: 'sync', phase: 'test', createdAt: '2026-11-26', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.steps).toEqual([{ ...out.steps[0], confirm: 'needs-confirmation', expect: fresh }]);
  });
  it('asks for a signed block whose owners changed, and for a hand-added line under the digest (D04: derived, not trusted)', async () => {
    const config = consumerConfig();
    const signedOld = renderCodeownersBlock({ owners: ['@octo-org/old-team'], implementations: ['src/gone.tsx'], consumer: true }); // test input
    const kitRoot = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', signedOld) });
    const freshNow = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    expect((await codeownersSteps(kitRoot, config, [], [OWNER], [])).kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: freshNow });
    const [digestLine, ...rest] = signedOld.split('\n');
    const tampered = [digestLine, '/secrets/ @octo-org/security', ...rest].join('\n');
    const root = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', tampered) });
    const fresh = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    expect((await codeownersSteps(root, config, [], [OWNER])).kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh });
  });
  it('skips an implementation path CODEOWNERS cannot hold, with a note naming the spec and path', async () => {
    const text = (await readFile(BUTTON, 'utf8')).replace('web: src/components/Button.tsx', 'web: src/*'); // test input
    const config = testConfig({ role: 'consumer', outputs: [], home: HOME_PIN, platforms: { ...WEB, android: { level: 'strict', source: ['designsystem/**/*.kt'] } } });
    const out = await codeownersSteps(await repo({}), config, [{ path: '.izzy-ds/home/specs/components/button.md', text }], [OWNER]);
    const skipped = { spec: 'Button', platform: 'web' as const, path: 'src/*' };
    const kotlin = '/designsystem/src/main/kotlin/designsystem/Button.kt';
    expect(out.notes).toEqual([skippedNote(skipped), `.github/CODEOWNERS: the izzy-ds block changes who approves implementation paths, so apply asks first: adds ${kotlin} ${OWNER}`]);
    const want = signed(`${lines([...HOME_LINES, ...CONSUMER_EXTRA, kotlin])}# ${skippedNote(skipped)}\n`);
    expect(out.steps).toEqual([{ kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block: want, confirm: 'needs-confirmation' }]);
  });
  it("doesn't ask when the block changes but its implementation lines stay those on disk", async () => {
    const config = consumerConfig();
    const button = await readFile(BUTTON, 'utf8');
    // on disk: the kit's signed block for Button; the new one adds only a comment for a spec whose path it can't hold
    const before = renderCodeownersBlock({ owners: [OWNER], implementations: ['src/components/Button.tsx'], consumer: true });
    const root = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', before) });
    const globbed = button.replace('name: Button', 'name: Globbed').replace('web: src/components/Button.tsx', 'web: src/*'); // test input
    const out = await codeownersSteps(root, config, [{ path: '.izzy-ds/home/specs/components/button.md', text: button }, { path: '.izzy-ds/home/specs/components/globbed.md', text: globbed }], [OWNER]);
    expect(out.steps).toHaveLength(1);
    expect(out.steps[0]!.kind === 'managed-block' && out.steps[0]!.block).not.toBe(before);
    expect(out.steps[0]).not.toHaveProperty('confirm');
    expect(out.notes).toEqual([skippedNote({ spec: 'Globbed', platform: 'web', path: 'src/*' })]);
  });
  it('targets a root CODEOWNERS when that is the only one', async () => {
    const out = await codeownersSteps(await repo({ CODEOWNERS: TEAM }), consumerConfig(), [], [OWNER]);
    expect(out.steps).toMatchObject([{ kind: 'managed-block', path: 'CODEOWNERS' }]);
    expect(Object.keys(out.kitBlocks)).toEqual([blockKey('CODEOWNERS', 'izzy-ds')]);
  });
  it('never judges a CODEOWNERS that is not UTF-8, and finalizePlan refuses it unchanged', async () => {
    const config = consumerConfig();
    const older = lines(['/tokens/', '/specs/']); // the kit's own lines, from an older block
    const root = await repo({ [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    const bytes = Buffer.concat([Buffer.from(upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', older)), Buffer.from('# M\xfcller\n', 'latin1')]); // Latin-1 test input
    await mkdir(path.join(root, '.github'));
    await writeFile(path.join(root, '.github/CODEOWNERS'), bytes);
    const out = await codeownersSteps(root, config, [], [OWNER]);
    const fresh = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh });
    const plan = await finalizePlan(root, { command: 'sync', phase: 'test', createdAt: '2026-11-26', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([{ path: '.github/CODEOWNERS', reason: 'is not valid UTF-8 text; not changed' }]);
    expect(await readFile(path.join(root, '.github/CODEOWNERS'))).toEqual(bytes);
  });
});

describe('isKitCodeownersBlock', () => {
  const config = homeConfig();
  const specFiles = () => readFile(BUTTON, 'utf8').then((text) => [{ path: 'specs/components/button.md', text }]);
  const own = (owners = [OWNER]) => renderCodeownersBlock({ owners, implementations: ['src/components/Button.tsx'], consumer: false });
  const asFound = (b: string) => b.replace(/\n$/, '');
  it("is true for the kit's own output, and a subset of it", async () => {
    expect(isKitCodeownersBlock(asFound(own()), config, await specFiles(), [OWNER])).toBe(true);
    expect(isKitCodeownersBlock(`/specs/ ${OWNER}`, config, await specFiles(), [OWNER])).toBe(true);
  });
  it('is false with a foreign pattern, other owners, an extra line or a consumer-only pattern in a home', async () => {
    const s = await specFiles();
    expect(isKitCodeownersBlock(`${asFound(own())}\n/secrets/ ${OWNER}`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(lines(HOME_LINES, [OWNER, '@octo-org/security']), config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`${asFound(own())}\n# a team note`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/tokens/ ${OWNER}\n/secrets/ @octo-org/security`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/PRODUCT.md ${OWNER}`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/tokens/`, config, s, [OWNER])).toBe(false);
  });
  it('is true for any block that matches its own digest, and false when the body or the digest line is touched', async () => {
    const s = await specFiles();
    const other = renderCodeownersBlock({ owners: ['@octo-org/old-team'], implementations: ['src/renamed.tsx'], consumer: true }); // test input
    expect(isKitCodeownersBlock(asFound(other), config, s, [OWNER])).toBe(true);
    expect(isKitCodeownersBlock(`${asFound(other)}\n/secrets/ ${OWNER}`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(asFound(other).replace('old-team', 'new-team'), config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(asFound(other).replace(/^(# izzy-ds sha256:)[0-9a-f]/, '$1-'), config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`# izzy-ds sha256:\n/tokens/ ${OWNER}`, config, s, [OWNER])).toBe(false);
  });
});

describe('codeownersGenerator', () => {
  async function homeRepo(owners: string | null, codeowners: string | null = TEAM, config = homeConfig()): Promise<string> {
    return repo({
      [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n',
      'specs/components/button.md': await readFile(BUTTON, 'utf8'),
      ...(codeowners === null ? {} : { '.github/CODEOWNERS': codeowners }),
      ...(owners === null ? {} : { [OWNERS_PATH]: owners }),
    });
  }
  // PR #21 review, area 3: the owners file is read never past what its character cap allows, by sync, a consumer's init
  // and build alike (test input: a sparse 600 MB file, past what a string can hold)
  it('refuses an owners file past its cap naming the cap, never reading it whole', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    await truncate(path.join(root, OWNERS_PATH), 600 * 1024 * 1024);
    const msg = `${OWNERS_PATH}: the owners file is longer than ${MAX_OWNERS_CHARS} characters`;
    for (const command of ['init', 'sync'] as const) {
      const err = await readOwners(root, command).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as Error).message).toBe(msg);
    }
    const built = await codeownersGenerator.generate(root, homeConfig()).then(() => null, (e: unknown) => e);
    expect(built).toBeInstanceOf(BuildError);
    expect((built as Error).message).toContain(msg);
  });
  it('keeps the team lines, appends a block listing the implementation, and is stable', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    const out = await codeownersGenerator.generate(root, homeConfig());
    const want = block([...HOME_LINES, '/src/components/Button.tsx']);
    expect(out).toEqual([{ path: '.github/CODEOWNERS', contents: `${TEAM}\n# izzy-ds:begin izzy-ds\n${want}# izzy-ds:end izzy-ds\n` }]);
    expect(String(out[0]!.contents).startsWith(TEAM)).toBe(true);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    expect(await readFile(path.join(root, '.github/CODEOWNERS'), 'utf8')).toBe(out[0]!.contents);
    expect(await codeownersGenerator.generate(root, homeConfig())).toEqual(out);
  });
  it('returns [] without the owners file, with only comments in it, and for a consumer', async () => {
    expect(await codeownersGenerator.generate(await homeRepo(null), homeConfig())).toEqual([]);
    expect(await codeownersGenerator.generate(await homeRepo('# owners go here\n'), homeConfig())).toEqual([]);
    expect(await codeownersGenerator.generate(await homeRepo(`${OWNER}\n`), consumerConfig())).toEqual([]);
  });
  it('refuses an owners file it cannot read as owners, naming the line', async () => {
    const err = await codeownersGenerator.generate(await homeRepo('octo\n'), homeConfig()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildError);
    expect(err).toMatchObject({ generator: 'codeowners', path: OWNERS_PATH });
    expect((err as Error).message).toContain('.izzy-ds/codeowners:1');
  });
  it("refuses a block holding a team line wrapped in the kit's markers and writes nothing", async () => {
    const planted = upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', '/secrets/ @octo-org/security\n');
    const root = await homeRepo(`${OWNER}\n`, planted);
    const err = await runBuild(root, homeConfig(), [codeownersGenerator]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildError);
    expect(err).toMatchObject({
      generator: 'codeowners',
      path: '.github/CODEOWNERS',
      message: ".github/CODEOWNERS: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again",
    });
    expect(await readFile(path.join(root, '.github/CODEOWNERS'), 'utf8')).toBe(planted);
  });

  // The block carries its own digest (fix round 1): a block izzy-ds wrote stays replaceable after routine changes.
  const CODEOWNERS = (root: string) => readFile(path.join(root, '.github/CODEOWNERS'), 'utf8');
  const blockOf = (text: string) => text.slice(text.indexOf('# izzy-ds:begin izzy-ds\n') + 24, text.indexOf('# izzy-ds:end izzy-ds'));
  it('regenerates its own block after the owners change', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    await writeFile(path.join(root, OWNERS_PATH), `${OWNER}\n@octo-org/security\n`); // test input
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    expect(blockOf(await CODEOWNERS(root))).toBe(block([...HOME_LINES, '/src/components/Button.tsx'], [OWNER, '@octo-org/security']));
    expect((await CODEOWNERS(root)).startsWith(TEAM)).toBe(true);
  });
  it('regenerates its own block after a spec implementation is renamed', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    const spec = path.join(root, 'specs/components/button.md');
    await writeFile(spec, (await readFile(spec, 'utf8')).replace('web: src/components/Button.tsx', 'web: src/ui/Button.tsx')); // test input
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    expect(blockOf(await CODEOWNERS(root))).toBe(block([...HOME_LINES, '/src/ui/Button.tsx']));
  });
  it('regenerates its own block after a platform is dropped', async () => {
    const both = testConfig({ role: 'home', outputs: ['web', 'ios'], platforms: { ...WEB, ios: { level: 'strict', source: ['Sources/**/*.swift'] } } });
    const root = await homeRepo(`${OWNER}\n`, TEAM, both);
    await runBuild(root, both, [codeownersGenerator]);
    expect(blockOf(await CODEOWNERS(root))).toBe(block([...HOME_LINES, '/Sources/DesignSystem/Button.swift', '/src/components/Button.tsx']));
    await writeFile(path.join(root, CONFIG_PATH), JSON.stringify(homeConfig(), null, 2) + '\n'); // ios dropped
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    expect(blockOf(await CODEOWNERS(root))).toBe(block([...HOME_LINES, '/src/components/Button.tsx']));
  });
  it('refuses a line hand-added under the digest and leaves CODEOWNERS byte-identical', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    const built = await CODEOWNERS(root);
    const edited = built.replace(/(# izzy-ds sha256:[0-9a-f]{64}\n)/, '$1/secrets/ @octo-org/security\n'); // test input
    expect(edited).not.toBe(built);
    await writeFile(path.join(root, '.github/CODEOWNERS'), edited);
    const err = await runBuild(root, homeConfig(), [codeownersGenerator]).catch((e: unknown) => e);
    expect(err).toMatchObject({
      name: 'BuildError',
      generator: 'codeowners',
      path: '.github/CODEOWNERS',
      message: ".github/CODEOWNERS: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again",
    });
    expect(await CODEOWNERS(root)).toBe(edited);
  });

  it('leaves a spec implementation CODEOWNERS cannot hold out of the block, with a comment line naming it', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    const spec = path.join(root, 'specs/components/button.md');
    await writeFile(spec, (await readFile(spec, 'utf8')).replace('web: src/components/Button.tsx', 'web: src/a#b.tsx')); // test input
    const out = await codeownersGenerator.generate(root, homeConfig());
    const note = skippedNote({ spec: 'Button', platform: 'web', path: 'src/a#b.tsx' });
    expect(blockOf(String(out[0]!.contents))).toBe(signed(`${lines(HOME_LINES)}# ${note}\n`));
  });

  it('refuses a CODEOWNERS that is not UTF-8 and leaves it byte-identical', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    const bytes = Buffer.concat([Buffer.from(TEAM), Buffer.from('# M\xfcller\n', 'latin1')]); // Latin-1 test input
    await writeFile(path.join(root, '.github/CODEOWNERS'), bytes);
    const err = await runBuild(root, homeConfig(), [codeownersGenerator]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildError);
    expect(err).toMatchObject({ generator: 'codeowners', path: '.github/CODEOWNERS', message: '.github/CODEOWNERS: is not valid UTF-8 text; not changed' });
    expect(await readFile(path.join(root, '.github/CODEOWNERS'))).toEqual(bytes);
  });
  it('keeps a byte order mark', async () => {
    const root = await homeRepo(`${OWNER}\n`, `\uFEFF${TEAM}`);
    const out = await codeownersGenerator.generate(root, homeConfig());
    expect(String(out[0]!.contents).startsWith(`\uFEFF${TEAM}`)).toBe(true);
  });
  it('refuses broken kit markers and leaves CODEOWNERS byte-identical', async () => {
    const broken = `${TEAM}# izzy-ds:begin izzy-ds\n/tokens/ ${OWNER}\n`; // test input: no end marker
    const root = await homeRepo(`${OWNER}\n`, broken);
    const err = await runBuild(root, homeConfig(), [codeownersGenerator]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildError);
    expect(err).toMatchObject({ generator: 'codeowners', path: '.github/CODEOWNERS' });
    expect(await CODEOWNERS(root)).toBe(broken);
  });
  // POSIX modes: Windows has no chmod 000, so the file stays readable there
  it.skipIf(process.platform === 'win32')('turns a CODEOWNERS it cannot read into a BuildError on its path', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    await chmod(path.join(root, '.github/CODEOWNERS'), 0o000);
    const err = await codeownersGenerator.generate(root, homeConfig()).catch((e: unknown) => e);
    await chmod(path.join(root, '.github/CODEOWNERS'), 0o644);
    expect(err).toBeInstanceOf(BuildError);
    expect(err).toMatchObject({ generator: 'codeowners', path: '.github/CODEOWNERS' });
  });
  it('keeps a CRLF CODEOWNERS stable across builds', async () => {
    const crlf = TEAM.replace(/\n/g, '\r\n');
    const root = await homeRepo(`${OWNER}\n`, crlf);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    const first = await CODEOWNERS(root);
    expect(first.startsWith(crlf)).toBe(true);
    expect(first.replace(/\r\n/g, '')).not.toContain('\n'); // the block's lines use the file's CRLF too
    expect(await codeownersGenerator.generate(root, homeConfig())).toEqual([{ path: '.github/CODEOWNERS', contents: first }]);
    await runBuild(root, homeConfig(), [codeownersGenerator]);
    expect(await CODEOWNERS(root)).toBe(first);
  });
  it('writes to a root CODEOWNERS when that is the only one', async () => {
    const root = await homeRepo(`${OWNER}\n`, null);
    await writeFile(path.join(root, 'CODEOWNERS'), TEAM);
    const out = await codeownersGenerator.generate(root, homeConfig());
    expect(out.map((f) => f.path)).toEqual(['CODEOWNERS']);
    expect(String(out[0]!.contents).startsWith(TEAM)).toBe(true);
  });
});

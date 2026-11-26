// Every owner, config, CODEOWNERS file and spec text below is a test input; the Button spec is Plan 2's labelled
// fixture (test/fixtures/specs/components/button.md, design §6.2's example).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildError, runBuild } from '../../src/build/run-build.js';
import { generators } from '../../src/build/generators.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import {
  CODEOWNERS_CANDIDATES,
  CODEOWNERS_MARKER,
  NO_OWNERS_NOTE,
  OWNERS_PATH,
  OwnersError,
  codeownersGenerator,
  codeownersPath,
  codeownersSteps,
  isKitCodeownersBlock,
  parseOwners,
  renderCodeownersBlock,
} from '../../src/lifecycle/codeowners.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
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
});

describe('renderCodeownersBlock', () => {
  it('renders the home patterns, then the sorted implementations', () => {
    expect(renderCodeownersBlock({ owners: [OWNER, 'design@example.com'], implementations: ['src/b.tsx', 'src/a.tsx', 'src/a.tsx'], consumer: false })).toBe(
      lines([...HOME_LINES, '/src/a.tsx', '/src/b.tsx'], [OWNER, 'design@example.com']),
    );
  });
  it('adds the root copies in a consumer', () => {
    expect(renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true })).toBe(lines([...HOME_LINES, ...CONSUMER_EXTRA]));
  });
  it('escapes a space and a leading #, and refuses a newline', () => {
    const out = renderCodeownersBlock({ owners: [OWNER], implementations: ['Sources/My View.swift', '#x/a.kt'], consumer: false });
    expect(out).toContain(`/Sources/My\\ View.swift ${OWNER}\n`);
    expect(out).toContain(`/\\#x/a.kt ${OWNER}\n`);
    expect(() => renderCodeownersBlock({ owners: [OWNER], implementations: ['a\nb.tsx'], consumer: false })).toThrow();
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
});

describe('codeownersSteps', () => {
  it('plans one consumer block with the spec implementations and skips a spec parseSpec rejects', async () => {
    const root = await repo({});
    const specFiles = [
      { path: '.izzy-ds/home/specs/components/button.md', text: await readFile(BUTTON, 'utf8') },
      { path: '.izzy-ds/home/specs/components/broken.md', text: REJECTED },
    ];
    const out = await codeownersSteps(root, consumerConfig(), specFiles, [OWNER]);
    const block = lines([...HOME_LINES, ...CONSUMER_EXTRA, '/src/components/Button.tsx']);
    expect(out.steps).toEqual([{ kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block }]);
    expect(out.notes).toEqual([]);
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: block });
  });
  it('writes no block with no owners, and notes how to enable it', async () => {
    const root = await repo({});
    expect(await codeownersSteps(root, consumerConfig(), [], [])).toEqual({ steps: [], notes: [NO_OWNERS_NOTE], kitBlocks: {} });
    expect(NO_OWNERS_NOTE).toBe('set owners in .izzy-ds/codeowners to enable CODEOWNERS');
  });
  it("keeps an existing kit block as the expected text, and a block holding a team line makes finalizePlan ask", async () => {
    const config = consumerConfig();
    const fresh = renderCodeownersBlock({ owners: [OWNER], implementations: [], consumer: true });
    const older = lines(['/tokens/', '/specs/']); // the kit's own lines, from an older block
    const kitRoot = await repo({ '.github/CODEOWNERS': upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', older) });
    const kit = await codeownersSteps(kitRoot, config, [], [OWNER]);
    expect(kit.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: older.replace(/\n$/, '') }); // as findBlock reads it

    const planted = upsertBlock(TEAM, '.github/CODEOWNERS', 'izzy-ds', `/secrets/ @octo-org/security\n${older}`);
    const root = await repo({ '.github/CODEOWNERS': planted, [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    const out = await codeownersSteps(root, config, [], [OWNER]);
    expect(out.kitBlocks).toEqual({ [blockKey('.github/CODEOWNERS', 'izzy-ds')]: fresh });
    const plan = await finalizePlan(root, { command: 'sync', phase: 'test', createdAt: '2026-11-26', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.steps).toEqual([{ ...out.steps[0], confirm: 'needs-confirmation', expect: fresh }]);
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
    expect(isKitCodeownersBlock(asFound(own([OWNER, '@octo-org/security'])), config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`${asFound(own())}\n# a team note`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/tokens/ ${OWNER}\n/secrets/ @octo-org/security`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/PRODUCT.md ${OWNER}`, config, s, [OWNER])).toBe(false);
    expect(isKitCodeownersBlock(`/tokens/`, config, s, [OWNER])).toBe(false);
  });
});

describe('codeownersGenerator', () => {
  async function homeRepo(owners: string | null, codeowners = TEAM): Promise<string> {
    const config = homeConfig();
    return repo({
      [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n',
      'specs/components/button.md': await readFile(BUTTON, 'utf8'),
      '.github/CODEOWNERS': codeowners,
      ...(owners === null ? {} : { [OWNERS_PATH]: owners }),
    });
  }
  it('keeps the team lines, appends a block listing the implementation, and is stable', async () => {
    const root = await homeRepo(`${OWNER}\n`);
    const out = await codeownersGenerator.generate(root, homeConfig());
    const block = lines([...HOME_LINES, '/src/components/Button.tsx']);
    expect(out).toEqual([{ path: '.github/CODEOWNERS', contents: `${TEAM}\n# izzy-ds:begin izzy-ds\n${block}# izzy-ds:end izzy-ds\n` }]);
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
});

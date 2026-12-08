// Codex whole-branch review, group c: CODEOWNERS (A3-7, A3-8, A3-12). Every owner, config and file text below is a
// test input.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildError } from '../../src/build/run-build.js';
import { CODEOWNERS_MAX_BYTES, OWNERS_PATH, codeownersGenerator, codeownersPath, codeownersSteps } from '../../src/lifecycle/codeowners.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const OWNER = '@octo-org/design-system';
const WEB = { web: { level: 'strict', source: ['src/**/*.tsx'] } };
const homeConfig = () => testConfig({ role: 'home', outputs: ['web'], platforms: WEB });
const consumerConfig = () =>
  testConfig({ role: 'consumer', outputs: [], platforms: WEB, home: { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) } });

const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});
const thrown = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

// a valid team CODEOWNERS of exactly `bytes` bytes: comment lines, then one rule
function teamFile(bytes: number): string {
  const rule = '* @octo-org/everyone\n';
  const line = `# ${'x'.repeat(97)}\n`; // 100 bytes
  let text = line.repeat(Math.floor((bytes - rule.length) / line.length));
  text += '#'.repeat(bytes - rule.length - text.length - 1) + '\n';
  return text + rule;
}

describe('A3-7: the whole CODEOWNERS file stays under GitHub’s 3 MB limit', () => {
  it('the limit is 3,000,000 bytes, and the team file below is just under it', () => {
    expect(CODEOWNERS_MAX_BYTES).toBe(3_000_000);
    expect(Buffer.byteLength(teamFile(CODEOWNERS_MAX_BYTES - 10))).toBe(CODEOWNERS_MAX_BYTES - 10);
  });

  it('build refuses a block that pushes the file over it, writing nothing', async () => {
    const root = await repo({ [OWNERS_PATH]: `${OWNER}\n`, '.github/CODEOWNERS': teamFile(CODEOWNERS_MAX_BYTES - 10) });
    const err = await thrown(codeownersGenerator.generate(root, homeConfig()));
    expect(err).toBeInstanceOf(BuildError);
    expect(err!.message).toMatch(/^\.github\/CODEOWNERS: with the izzy-ds block it would be \d+ bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then build again$/);
  });

  it('sync and init plan a conflict, not the step', async () => {
    const root = await repo({ '.github/CODEOWNERS': teamFile(CODEOWNERS_MAX_BYTES - 10) });
    const out = await codeownersSteps(root, consumerConfig(), [], [OWNER]);
    expect(out.steps).toEqual([]);
    expect(out.conflicts).toEqual([
      { path: '.github/CODEOWNERS', reason: expect.stringMatching(/^with the izzy-ds block it would be \d+ bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then run the command again$/) },
    ]);
  });

  it('a file that stays under it gets its block', async () => {
    const root = await repo({ '.github/CODEOWNERS': teamFile(1000) });
    const out = await codeownersSteps(root, consumerConfig(), [], [OWNER]);
    expect(out.steps).toHaveLength(1);
    expect(out.conflicts).toEqual([]);
  });
});

describe('A3-8: every path component is matched by its spelling on disk', () => {
  it('a mixed-case .GitHub folder is passed over for the root CODEOWNERS GitHub reads', async () => {
    const root = await repo({ '.GitHub/CODEOWNERS': '* @octo-org/a\n', CODEOWNERS: '* @octo-org/b\n' });
    expect(await codeownersPath(root)).toBe('CODEOWNERS');
  });

  it('with no candidate, a case variant of .github or of CODEOWNERS in the way of the fallback is refused', async () => {
    const mixed = await repo({ '.GitHub/README.md': 'x' });
    const err = await thrown(codeownersPath(mixed));
    expect(err).toBeInstanceOf(PlanError);
    expect(err!.message).toBe(
      ".GitHub is spelled differently from .github, so izzy-ds can't create .github/CODEOWNERS (GitHub would not read it there); rename .GitHub to .github, or add a CODEOWNERS file GitHub reads, then run the command again",
    );
    const lower = await repo({ '.github/codeowners': '* @octo-org/a\n' });
    expect((await thrown(codeownersPath(lower)))!.message).toBe(
      ".github/codeowners is spelled differently from .github/CODEOWNERS, so izzy-ds can't create .github/CODEOWNERS (GitHub would not read it there); rename .github/codeowners to .github/CODEOWNERS, or add a CODEOWNERS file GitHub reads, then run the command again",
    );
  });

  it('build turns that refusal into a BuildError on the path', async () => {
    const root = await repo({ [OWNERS_PATH]: `${OWNER}\n`, '.GitHub/README.md': 'x' });
    const err = await thrown(codeownersGenerator.generate(root, homeConfig()));
    expect(err).toBeInstanceOf(BuildError);
    expect((err as BuildError).path).toBe('.github/CODEOWNERS');
  });

  it('a plain repository still gets the .github/CODEOWNERS fallback', async () => {
    const root = await repo({ 'README.md': 'x' });
    expect(await codeownersPath(root)).toBe('.github/CODEOWNERS');
    await mkdir(path.join(root, '.github'));
    expect(await codeownersPath(root)).toBe('.github/CODEOWNERS');
    expect(await readdir(root)).toContain('.github');
  });
});

describe('A3-12: a CODEOWNERS whose text is `invalid` is text, not the decode-failure mark', () => {
  it('build adds the block to it', async () => {
    const root = await repo({ [OWNERS_PATH]: `${OWNER}\n` });
    await mkdir(path.join(root, '.github'));
    await writeFile(path.join(root, '.github/CODEOWNERS'), 'invalid');
    const [file] = await codeownersGenerator.generate(root, homeConfig());
    expect(String(file!.contents).startsWith('invalid')).toBe(true);
    expect(String(file!.contents)).toContain('izzy-ds');
  });

  it('bytes that are not UTF-8 are still refused', async () => {
    const root = await repo({ [OWNERS_PATH]: `${OWNER}\n` });
    await mkdir(path.join(root, '.github'));
    await writeFile(path.join(root, '.github/CODEOWNERS'), Buffer.from([0xff, 0xfe, 0x41]));
    expect((await thrown(codeownersGenerator.generate(root, homeConfig())))!.message).toBe('.github/CODEOWNERS: is not valid UTF-8 text; not changed');
  });
});

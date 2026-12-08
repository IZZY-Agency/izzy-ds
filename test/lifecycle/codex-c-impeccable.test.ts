// Codex whole-branch review, group c: impeccable.ts and the manifest's bundle record (IMP-3, IMP-4, IMP-5, IMP-6).
// The SKILL.md shapes are what `npx impeccable@4.7.0 install` wrote on 2026-11-26 (ledger t4/impeccable-install.log):
// Claude Code and Cursor hold `version:`, Codex `metadata.version`. Every file, version and path below is a test input.
import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkImpeccableRecord, readBundleVersion } from '../../src/lifecycle/impeccable.js';
import { parseManifest, type KitManifest } from '../../src/lifecycle/plan/manifest.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const CLAUDE_SKILL = (v: string) => `---\nname: impeccable\nversion: ${v}\n---\n# impeccable\n`;
const CLAUDE_FILE = '.claude/skills/impeccable/SKILL.md';
const CODEX_FILE = '.agents/skills/impeccable/SKILL.md';
const CLI = 'npx izzy-ds@0.0.0';
const manifest = (bundles: KitManifest['impeccable'] extends infer R ? (R extends { bundles: infer B } ? B : never) : never): KitManifest => ({
  version: 1,
  kit: '',
  files: {},
  blocks: {},
  impeccable: { installer: '4.7.0', bundles },
});
const noRecord = (): KitManifest => ({ version: 1, kit: '', files: {}, blocks: {} });

const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('IMP-5: one strict SemVer validator for the manifest and the skill reader', () => {
  for (const bad of ['01.2.3', '1.02.3', '1.2.03', '1.2.3-01', '1.2.3-rc.01', `1.2.3-${'a'.repeat(64)}`]) {
    it(`refuses ${bad.length > 20 ? 'a version past 64 characters' : bad} in the manifest and in SKILL.md`, async () => {
      const text = JSON.stringify({ ...noRecord(), impeccable: { installer: '4.7.0', bundles: { 'claude-code': bad } } });
      expect(() => parseManifest(text)).toThrow(PlanError);
      const root = await repo({ [CLAUDE_FILE]: CLAUDE_SKILL(bad) });
      expect(await readBundleVersion(root, 'claude-code')).toBeNull();
    });
  }
  for (const good of ['0.0.0', '4.11.1', '1.2.3-rc.1', '1.2.3-0a', '1.2.3-alpha-01', '1.2.3+build.01']) {
    it(`accepts ${good} in both`, async () => {
      const text = JSON.stringify({ ...noRecord(), impeccable: { installer: '4.7.0', bundles: { 'claude-code': good } } });
      expect(parseManifest(text).impeccable?.bundles['claude-code']).toBe(good);
      const root = await repo({ [CLAUDE_FILE]: CLAUDE_SKILL(good) });
      expect(await readBundleVersion(root, 'claude-code')).toBe(good);
    });
  }
});

describe('IMP-6: the frontmatter is read only when its closing line is whole', () => {
  const MAX = 16 * 1024;
  it('a closing `---` the 16 KiB read cuts off right after (the file goes on with `---x`) is no frontmatter', async () => {
    // the read ends exactly after the third dash of a `---x` line
    const filler = 'a'.repeat(MAX - Buffer.byteLength(`---\nname: impeccable\nversion: 4.11.1\nnote: \n---`));
    const text = `---\nname: impeccable\nversion: 4.11.1\nnote: ${filler}\n---x: not the end\nmore: yes\n---\n`;
    expect(Buffer.byteLength(text.slice(0, text.indexOf('---x') + 3))).toBe(MAX);
    const root = await repo({ [CLAUDE_FILE]: text });
    expect(await readBundleVersion(root, 'claude-code')).toBeNull();
  });

  it('a short file whose closing `---` is its last bytes still reads, with LF and with CRLF', async () => {
    const lf = await repo({ [CLAUDE_FILE]: '---\nname: impeccable\nversion: 4.11.1\n---' });
    expect(await readBundleVersion(lf, 'claude-code')).toBe('4.11.1');
    const crlf = await repo({ [CLAUDE_FILE]: '---\r\nname: impeccable\r\nversion: 4.11.1\r\n---\r\n# impeccable\r\n' });
    expect(await readBundleVersion(crlf, 'claude-code')).toBe('4.11.1');
  });

  it('a SKILL.md symlinked inside the repository reads its target; one leading out of it is not read', async () => {
    const outside = await repo({ 'SKILL.md': CLAUDE_SKILL('4.11.1') });
    const root = await repo({ 'real/SKILL.md': CLAUDE_SKILL('4.11.1') });
    await mkdir(path.join(root, '.claude/skills/impeccable'), { recursive: true });
    await symlink('../../../real/SKILL.md', path.join(root, CLAUDE_FILE));
    expect(await readBundleVersion(root, 'claude-code')).toBe('4.11.1');
    await mkdir(path.join(root, '.agents/skills/impeccable'), { recursive: true });
    await symlink(path.join(outside, 'SKILL.md'), path.join(root, CODEX_FILE));
    expect(await readBundleVersion(root, 'codex')).toBeNull();
  });
});

describe('IMP-4: a present skill with no readable version is reported, never taken for an absent one', () => {
  it('no record and a SKILL.md without a version: unrecorded, naming the file and the repair', async () => {
    const root = await repo({ [CODEX_FILE]: '---\nname: impeccable\n---\n# impeccable\n' });
    const findings = await checkImpeccableRecord(root, noRecord(), CLI);
    expect(findings).toEqual([
      {
        agent: 'codex',
        state: 'unrecorded',
        recorded: null,
        onDisk: null,
        message: `impeccable in ${CODEX_FILE} holds no readable version and is not recorded in the manifest (an older manifest, or installed by hand); run ${CLI} init --agents codex to install it again and record it`,
      },
    ]);
  });

  it('a SKILL.md linked out of the repository counts as present without a readable version', async () => {
    const outside = await repo({ 'SKILL.md': CLAUDE_SKILL('4.11.1') });
    const root = await repo({ 'README.md': 'x' });
    await mkdir(path.join(root, '.claude/skills/impeccable'), { recursive: true });
    await symlink(path.join(outside, 'SKILL.md'), path.join(root, CLAUDE_FILE));
    const [finding] = await checkImpeccableRecord(root, noRecord(), CLI);
    expect(finding?.state).toBe('unrecorded');
  });

  it('a recorded bundle: a missing file and a file with no version are told apart', async () => {
    const gone = await repo({ 'README.md': 'x' });
    expect((await checkImpeccableRecord(gone, manifest({ 'claude-code': '4.11.1' }), CLI))[0]?.message).toBe(
      `impeccable changed since izzy-ds installed it: the manifest recorded 4.11.1, ${CLAUDE_FILE} is missing; run ${CLI} init --agents claude-code to install it again and record it`,
    );
    const blank = await repo({ [CLAUDE_FILE]: '# no frontmatter\n' });
    expect((await checkImpeccableRecord(blank, manifest({ 'claude-code': '4.11.1' }), CLI))[0]?.message).toBe(
      `impeccable changed since izzy-ds installed it: the manifest recorded 4.11.1, ${CLAUDE_FILE} holds no readable version; run ${CLI} init --agents claude-code to install it again and record it`,
    );
  });
});

describe('IMP-3: the repair command names a non-root packageDir', () => {
  it('adds --package-dir for apps/web, and nothing for the root', async () => {
    const root = await repo({ [CLAUDE_FILE]: CLAUDE_SKILL('4.12.0') });
    const web = await checkImpeccableRecord(root, manifest({ 'claude-code': '4.11.1' }), CLI, 'apps/web');
    expect(web[0]?.message).toBe(
      `impeccable changed since izzy-ds installed it: the manifest recorded 4.11.1, ${CLAUDE_FILE} holds 4.12.0; run ${CLI} init --package-dir apps/web --agents claude-code to install it again and record it`,
    );
    const top = await checkImpeccableRecord(root, manifest({ 'claude-code': '4.11.1' }), CLI, '.');
    expect(top[0]?.message).toContain(`run ${CLI} init --agents claude-code to`);
  });
});

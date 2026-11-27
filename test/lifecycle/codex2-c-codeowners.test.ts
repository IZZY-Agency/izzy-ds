// Codex re-check, round 2, group c: CODEOWNERS (R3-7). Every owner, config, spec and file text below is a test input.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildError } from '../../src/build/run-build.js';
import {
  CODEOWNERS_MAX_BYTES,
  CodeownersTooLargeError,
  OWNERS_PATH,
  codeownersFileFor,
  codeownersSteps,
  isKitCodeownersBlock,
  renderCodeownersBlock,
} from '../../src/lifecycle/codeowners.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const WEB = { web: { level: 'strict', source: ['src/**/*.tsx'] } };
const homeConfig = () => testConfig({ role: 'home', outputs: ['web'], platforms: WEB });
const consumerConfig = () =>
  testConfig({ role: 'consumer', outputs: [], platforms: WEB, home: { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) } });
const BUTTON = path.join(import.meta.dirname, '../fixtures/specs/components/button.md');

// 50 owners of about 1,200 characters each: about 60 KiB, under MAX_OWNERS_CHARS (test inputs)
const BIG_OWNERS = Array.from({ length: 50 }, (_, i) => `@octo-org/${String(i).padStart(2, '0')}${'t'.repeat(1200)}`);
const ownersBytes = Buffer.byteLength(BIG_OWNERS.join(' '));
const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/components/C${i}.tsx`);

// `n` copies of the Button fixture, each with its own name and web implementation path
async function specFiles(n: number): Promise<{ path: string; text: string }[]> {
  const text = await readFile(BUTTON, 'utf8');
  return Array.from({ length: n }, (_, i) => ({
    path: `.izzy-ds/home/specs/components/c${i}.md`,
    text: text.replace('name: Button', `name: C${i}`).replace('web: src/components/Button.tsx', `web: src/components/C${i}.tsx`),
  }));
}

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('R3-7: the block is sized before it is built', () => {
  it('stops rendering at the limit, with a typed error, before the text is joined', () => {
    const join = vi.spyOn(Array.prototype, 'join');
    let err: unknown;
    try {
      renderCodeownersBlock({ owners: BIG_OWNERS, implementations: paths(9000), consumer: false });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CodeownersTooLargeError);
    const bytes = (err as CodeownersTooLargeError).bytes;
    // it stopped at the first line that reached the limit: at most one line past it
    expect(bytes).toBeGreaterThanOrEqual(CODEOWNERS_MAX_BYTES);
    expect(bytes).toBeLessThan(CODEOWNERS_MAX_BYTES + ownersBytes + 100);
    // the owners are joined once (ownersPart); no rule text is ever joined
    expect(join.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('a block just past the limit (60 paths) is refused too, not returned', () => {
    expect(() => renderCodeownersBlock({ owners: BIG_OWNERS, implementations: paths(60), consumer: false })).toThrow(CodeownersTooLargeError);
  });

  it('a block under the limit renders as before', () => {
    const out = renderCodeownersBlock({ owners: BIG_OWNERS, implementations: paths(5), consumer: false });
    expect(Buffer.byteLength(out)).toBeLessThan(CODEOWNERS_MAX_BYTES);
  });

  it('sync and init plan a conflict naming what to shrink', async () => {
    const root = await makeRepo({});
    roots.push(root);
    const out = await codeownersSteps(root, consumerConfig(), await specFiles(60), BIG_OWNERS);
    expect(out.steps).toEqual([]);
    expect(out.conflicts).toEqual([
      {
        path: '.github/CODEOWNERS',
        reason: expect.stringMatching(
          new RegExp(
            `^the izzy-ds block alone would be at least \\d+ bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; list fewer owners in ${OWNERS_PATH.replace(/\./g, '\\.')} or give fewer specs an implementation path, then run the command again$`,
          ),
        ),
      },
    ]);
  });

  it('build refuses it with a BuildError', async () => {
    const files: Record<string, string> = {};
    for (const s of await specFiles(60)) files[s.path.replace('.izzy-ds/home/', '')] = s.text;
    const root = await makeRepo(files);
    roots.push(root);
    const err = await codeownersFileFor(root, homeConfig(), BIG_OWNERS).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(BuildError);
    expect(err!.message).toMatch(/^\.github\/CODEOWNERS: the izzy-ds block alone would be at least \d+ bytes, .* then build again$/);
  });

  it('the check of a block without a digest line never builds a line per pattern', async () => {
    const owner = '@octo-org/design-system';
    const config = homeConfig();
    const specs = await specFiles(3);
    const lines = ['/specs/', '/tokens/', '/src/components/C1.tsx'].map((p) => `${p} ${owner}`).join('\n');
    expect(isKitCodeownersBlock(lines, config, specs, [owner])).toBe(true);
    expect(isKitCodeownersBlock(`${lines}\n/secrets/ ${owner}`, config, specs, [owner])).toBe(false);
    expect(isKitCodeownersBlock(`/specs/ ${owner} @someone-else`, config, specs, [owner])).toBe(false);
    expect(isKitCodeownersBlock(`/specs/  ${owner}`, config, specs, [owner])).toBe(false);
  });

  it('a CODEOWNERS already at the limit is reported from its size, never read', async () => {
    const root = await makeRepo({ '.github/CODEOWNERS': '#'.repeat(CODEOWNERS_MAX_BYTES - 1) + '\n' });
    roots.push(root);
    const out = await codeownersSteps(root, consumerConfig(), [], ['@octo-org/design-system']);
    expect(out.conflicts).toEqual([
      { path: '.github/CODEOWNERS', reason: 'it is already 3000000 bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then run the command again' },
    ]);
    const err = await codeownersFileFor(root, homeConfig(), ['@octo-org/design-system']).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toBe('.github/CODEOWNERS: it is already 3000000 bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then build again');
  });
});

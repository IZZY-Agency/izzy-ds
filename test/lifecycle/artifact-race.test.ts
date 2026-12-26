// Review 2 of #260: a release's list of specs is taken after the check for links. A spec that check saw and the list lacks
// (a checkout that moves it away and back) refuses the build. The specs and token files are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';

const during = vi.hoisted(() => ({ walks: 0, second: null as null | { before: () => void; after: () => void } }));
vi.mock('../../src/core/glob.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/glob.js')>();
  return {
    ...actual,
    walkRepoWhole: async (...args: Parameters<typeof actual.walkRepoWhole>) => {
      const hook = ++during.walks === 2 ? during.second : null; // the first walk is the preflight, the second the list
      hook?.before();
      try {
        return await actual.walkRepoWhole(...args);
      } finally {
        hook?.after();
      }
    },
  };
});
const { buildCommand } = await import('../../src/cli/commands/build.js');

let root: string;
beforeEach(async () => {
  isolateGit();
  root = await copyFixture('basic');
  fs.cpSync(path.resolve('test/fixtures/specs'), path.join(root, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product (test input)\n');
  // neither a file that is no Markdown nor one in a folder the walk never enters is a spec, so the list may lack them
  fs.writeFileSync(path.join(root, 'specs/notes.txt'), 'test input\n');
  fs.mkdirSync(path.join(root, 'specs/node_modules'));
  fs.writeFileSync(path.join(root, 'specs/node_modules/readme.md'), '# test input\n');
  during.walks = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const build = async (): Promise<{ code: number; err: string[] }> => {
  const err: string[] = [];
  return { code: await buildCommand({ root, out: () => {}, err: (s) => void err.push(s) }), err };
};
const listed = () => Object.keys((JSON.parse(fs.readFileSync(path.join(root, 'tokens-dist/artifact.json'), 'utf8')) as { files: Record<string, string> }).files);

it('refuses a build when a spec it checked is away while it lists them', async () => {
  const spec = path.join(root, 'specs/components/button.md');
  during.second = { before: () => fs.renameSync(spec, `${root}/button.away`), after: () => fs.renameSync(`${root}/button.away`, spec) };
  expect(await build()).toEqual({
    code: 2,
    err: ['izzy-ds build: specs/components/button.md went away while the build read the specs, and a home artifact carries every spec; build again when nothing else changes the files\n'],
  });
  expect(during.walks).toBe(2);
});

it('lists a spec that comes in after the check', async () => {
  const late = path.join(root, 'specs/archive/late.md');
  during.second = { before: () => (fs.mkdirSync(path.dirname(late)), fs.writeFileSync(late, '# spec (test input)\n')), after: () => {} };
  expect(await build()).toEqual({ code: 0, err: [] });
  expect(listed()).toContain('specs/archive/late.md');
  expect(listed()).not.toContain('specs/node_modules/readme.md');
});

// Issue #252, on `izzy-ds check` with the registered web adapter and core checks: a source file that is a symbolic link, or
// lies below a linked folder, is an error that names the link; before, the check passed on a file nobody looked at. The token
// documents are the test/fixtures/tokens/basic test inputs (prefix fx); the web files below are test inputs too.
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { RunCheckOptions } from '../../../src/core/seams.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

const canLink = process.platform !== 'win32'; // Windows makes a link only with a right a test can't count on
const GENERATED = ['tokens-dist/**'];
const SOURCE = ['src/**/*.css'];
let root: string;
const at = (rel: string) => path.join(root, rel);
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), text);
};
const configure = (web: Record<string, unknown>) => {
  const config = JSON.parse(readFileSync(at('.izzy-ds/config.json'), 'utf8')) as { platforms: { web: Record<string, unknown> } };
  Object.assign(config.platforms.web, web);
  writeFileSync(at('.izzy-ds/config.json'), JSON.stringify(config, null, 2));
};
const check = (over: Partial<RunCheckOptions> = {}): Promise<CheckReport> =>
  runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'], platforms: ['web'], ...over }, { readOnly: true, env: {} });
const edit = (...files: string[]) => check({ tier: 'edit', scope: { all: false, files, components: [] } });
const errors = (r: CheckReport) => r.results.filter((x) => x.outcome === 'error').map((x) => [x.unit, x.detail]);
const FILE = ['web:source:link:src/linked.css', 'src/linked.css is a symbolic link: izzy-ds does not follow links, so it is not checked; leave the link out (add src/linked.css to platforms.web.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.web.source, then check again'];
const FOLDER = ['web:source:link:src/linkeddir', 'src/linkeddir is a symbolic link: izzy-ds does not follow links, so what is below it is not checked; leave the link out (add src/linkeddir/** to platforms.web.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.web.source, then check again'];

describe.skipIf(!canLink)('a web source that is a symbolic link', () => {
  beforeAll(async () => {
    root = await copyFixture('basic');
    write('package.json', JSON.stringify({ name: 'izzy-ds-test-links', private: true, type: 'module' }));
    symlinkSync(path.join(packageRoot(), 'node_modules'), at('node_modules'), 'dir');
    configure({ source: SOURCE, generated: GENERATED, components: [] });
    write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
    write('shared/bad.css', '/* Test input */\n.b {\n  color: #ff0000;\n}\n');
    symlinkSync('../shared/bad.css', at('src/linked.css'));
    symlinkSync('../shared', at('src/linkeddir'));
    await runBuild(root, await loadConfig(root));
  }, 120_000);
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('a linked file and a linked folder are errors that name them, beside the checked files, and exit 2', async () => {
    const r = await check();
    expect(errors(r)).toEqual([FILE, FOLDER]);
    expect(r.results.map((x) => x.unit)).toContain('web:source:stylelint:src/a.css');
    expect(r.evaluation.exitCode).toBe(2);
  }, 120_000);

  it('are errors also when the file is checked at its real place in the same run', async () => {
    configure({ source: [...SOURCE, 'shared/*.css'] });
    try {
      const r = await check();
      expect(errors(r)).toEqual([FILE, FOLDER]);
      expect(r.results.find((x) => x.unit === 'web:source:stylelint:shared/bad.css')?.outcome).toBe('fail');
    } finally {
      configure({ source: SOURCE });
    }
  }, 120_000);

  it('left out as the message says, they are no error', async () => {
    configure({ generated: [...GENERATED, 'src/linked.css', 'src/linkeddir/**'] });
    try {
      const r = await check();
      expect(errors(r)).toEqual([]);
      expect(r.evaluation.exitCode).toBe(0);
    } finally {
      configure({ generated: GENERATED });
    }
  }, 120_000);

  // review 1 of #283, finding 7: a link named like a file that leads to a folder needed a second round
  it.each([
    ['a file', 'src/one.css', '../shared/bad.css'],
    ['a folder', 'src/one', '../shared'],
    ['a folder, by the name of a file', 'src/one.css', '../shared'],
    ['nothing', 'src/one.css', '../gone.css'],
  ])('a link to %s is one unit, and what its message says to add to generated ends it', async (_what, link, target) => {
    const named = async () => errors(await check()).filter(([unit]) => unit!.includes('src/one'));
    symlinkSync(target, at(link));
    try {
      const [first, ...rest] = await named();
      expect([first?.[0], rest]).toEqual([`web:source:link:${link}`, []]);
      const entries = /add (.*?) to platforms\.web\.generated/.exec(first![1]!)![1]!.split(' and ');
      configure({ generated: [...GENERATED, ...entries] });
      expect(await named()).toEqual([]);
    } finally {
      configure({ generated: GENERATED });
      rmSync(at(link));
    }
  }, 120_000);

  // review 1 of #283, finding 3: whether a glob could match below is the walker's one rule, which counts where it can't tell
  it.each([
    ['a brace that holds a slash', { source: ['src/{feature/one,feature/two}/**/*.css', 'src/a.css'] }, GENERATED],
    ['a subtree every match of which is generated', { source: SOURCE }, [...GENERATED, 'src/linkeddir/**/*.css', 'src/linked.css']],
  ])('%s: the link counts, and its message ends it', async (_what, web, generated) => {
    configure({ ...web, generated });
    try {
      expect(errors(await check())).toEqual([FOLDER]);
      configure({ generated: [...generated, 'src/linkeddir/**'] }); // as FOLDER says
      const r = await check();
      expect(errors(r)).toEqual([]);
      expect(r.evaluation.exitCode).toBe(0);
    } finally {
      configure({ source: SOURCE, generated: GENERATED });
    }
  }, 120_000);

  it('at the edit tier, an edit of the link, or of a file below it, is the same error; another edit is not', async () => {
    expect(errors(await edit('src/a.css'))).toEqual([]);
    expect(errors(await edit('src/linked.css'))).toEqual([FILE]);
    expect(errors(await edit('src/linkeddir'))).toEqual([FOLDER]);
    expect(errors(await edit('src/linkeddir/bad.css'))).toEqual([FOLDER]);
    expect(errors(await edit('src/linkeddir/notes.md'))).toEqual([]); // no file the source globs take
    // a changed name no repo path can hold, below the link
    const odd = await check({ tier: 'edit', scope: { all: false, files: [], components: [] }, rejected: ['src/linkeddir/o\\dd.css'] });
    expect(errors(odd)).toEqual([FOLDER]);
  }, 120_000);

  it('the start folder of the globs as a link is an error', async () => {
    renameSync(at('src'), at('real-src'));
    symlinkSync('real-src', at('src'));
    try {
      const names = (r: CheckReport) => errors(r).map(([unit]) => unit);
      expect(names(await check())).toEqual(['web:source:link:src']);
      expect(names(await edit('src/a.css'))).toEqual(['web:source:link:src']);
    } finally {
      rmSync(at('src'));
      renameSync(at('real-src'), at('src'));
    }
  }, 120_000);

  // `<component>`: review 1 of #283, finding 9
  it.each(['src/[slug]', 'src/<component>'])('a path the config takes no glob for (%s) gets the remedy that works for it', async (link) => {
    symlinkSync('../shared', at(link));
    try {
      const found = errors(await check()).find(([unit]) => unit === `web:source:link:${link}`);
      expect(found?.[1]).toContain('leave the link out (narrow platforms.web.source)');
    } finally {
      rmSync(at(link));
    }
  }, 120_000);
});

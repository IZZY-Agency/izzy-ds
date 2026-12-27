// Issue #252, on `izzy-ds check` with the registered web adapter and core checks: a source file that is a symbolic link, or
// lies below a linked folder, is an error that names the link; before, the check passed on a file nobody looked at. The token
// documents are the test/fixtures/tokens/basic test inputs (prefix fx); the web files below are test inputs too.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { RunCheckOptions } from '../../../src/core/seams.js';
import { keptToScope } from '../../helpers/scoped-run.js';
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
const FILE = ['web:source:link:src/linked.css', 'src/linked.css is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (add src/linked.css to platforms.web.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.web.source, then check again'];
const FOLDER = ['web:source:link:src/linkeddir', 'src/linkeddir is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (add src/linkeddir/** to platforms.web.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.web.source, then check again'];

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

  // issue #294: whether a glob could find a file below that the stage reads is the walker's one rule, told for sure or counted
  it.each([
    ['a brace that holds a slash', { source: ['src/{feature/one,feature/two}/**/*.css', 'src/a.css'] }, GENERATED],
    ['a subtree every match of which is generated', { source: SOURCE }, [...GENERATED, 'src/linkeddir/**/*.css', 'src/linked.css']],
    ['a glob for a kind the stage does not read', { source: ['src/a.css', 'src/**/*.md'] }, GENERATED],
  ])('%s: the link is no error', async (_what, web, generated) => {
    configure({ ...web, generated });
    try {
      const r = await check();
      expect(errors(r)).toEqual([]);
      expect(r.evaluation.exitCode).toBe(0);
    } finally {
      configure({ source: SOURCE, generated: GENERATED });
    }
  }, 120_000);

  it.each([
    ['a brace that holds a slash, and the folder', { source: ['src/{feature/one,linkeddir}/**/*.css', 'src/a.css'] }, GENERATED],
    ['a subtree of which a part is generated', { source: SOURCE }, [...GENERATED, 'src/linkeddir/gen/**/*.css', 'src/linked.css']],
    ['a subtree of which one kind is generated', { source: ['src/**/*.{css,scss}'] }, [...GENERATED, 'src/linkeddir/**/*.css', 'src/linked.css']],
    ['a glob for a kind the stage does not read and one it reads', { source: ['src/a.css', 'src/**/*.{md,mdx}'] }, GENERATED],
  ])('%s: the link counts, and its message ends it', async (_what, web, generated) => {
    configure({ ...web, generated });
    try {
      const counted = await check();
      expect(errors(counted)).toEqual([FOLDER]);
      expect(counted.evaluation.exitCode).toBe(2);
      configure({ generated: [...generated, 'src/linkeddir/**'] }); // as FOLDER says
      const r = await check();
      expect(errors(r)).toEqual([]);
      expect(r.evaluation.exitCode).toBe(0);
    } finally {
      configure({ source: SOURCE, generated: GENERATED });
    }
  }, 120_000);

  // issue #292: before, nothing was said of either
  it('a link whose name no repository path can hold is an error, named as a file of that name is', async () => {
    const said = (name: string, what: string) => [`web:source:unread:"${name}"`, `"${name}" has a backslash in its name, so izzy-ds can't check ${what}; rename it, then check again`];
    const [FILE_GAP, FOLDER_GAP] = [said('src/o\\\\dd.css', 'it'), said('src/o\\\\ddfolder', 'what it holds')];
    configure({ generated: [...GENERATED, 'src/linked.css', 'src/linkeddir/**'] });
    symlinkSync('../shared/bad.css', at('src/o\\dd.css'));
    symlinkSync('../shared', at('src/o\\ddfolder'));
    try {
      const r = await check();
      expect(errors(r)).toEqual([FILE_GAP, FOLDER_GAP]);
      expect(r.evaluation.exitCode).toBe(2);
      // a scoped run, which gets such a changed name as `rejected`
      const scoped = (...rejected: string[]) => check({ tier: 'edit', scope: { all: false, files: ['src/a.css'], components: [] }, rejected });
      expect(errors(await scoped())).toEqual([]);
      expect(errors(await scoped('src/o\\dd.css'))).toEqual([FILE_GAP]);
      expect(errors(await scoped('src/o\\ddfolder'))).toEqual([FOLDER_GAP]);
      rmSync(at('src/o\\dd.css'));
      write('src/o\\dd.css', '.b { color: #ff0000; }\n');
      expect(errors(await check())).toEqual([FILE_GAP, FOLDER_GAP]); // the file itself: the same unit and words
    } finally {
      for (const odd of ['src/o\\dd.css', 'src/o\\ddfolder']) rmSync(at(odd), { force: true });
      configure({ generated: GENERATED });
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

  // Review 2 of #283: the edit tier decided for itself what the walk decides, and differed. `named` are the ids both give.
  describe('a scoped run gives the whole run\'s answer, kept to the scope', () => {
    const PSEUDO = 'web:source:pseudo-locale:'; // about the pseudo file, which an edit of its source starts as well
    const sameBut = async (other: string | null, files: string[], named: string[]) => {
      const kept = keptToScope((await check()).results, files);
      expect(kept.map((u) => u.unit)).toEqual(named);
      const r = await edit(...files);
      expect(r.results.filter((u) => other === null || !u.unit.startsWith(other))).toEqual(kept);
      expect(r.evaluation.exitCode).toBe(kept.some((u) => u.outcome === 'error') ? 2 : kept.some((u) => u.outcome === 'fail') ? 1 : 0);
    };
    const same = (files: string[], named: string[]) => sameBut(null, files, named);
    const made: string[] = [];
    const link = (target: string, rel: string) => {
      symlinkSync(target, at(rel));
      made.push(rel);
    };
    afterEach(() => {
      for (const rel of made.splice(0)) rmSync(at(rel), { recursive: true, force: true });
      configure({ source: SOURCE, generated: GENERATED, options: {} });
    });

    it('finding 1: `generated` takes out what is below a link named like a file, not the link', async () => {
      link('../shared', 'src/theme.css');
      configure({ generated: [...GENERATED, 'src/theme.css/**'] });
      await same(['src/theme.css'], ['web:source:link:src/theme.css']);
      configure({ generated: [...GENERATED, 'src/theme.css/**', 'src/theme.css'] });
      await same(['src/theme.css'], []);
    }, 120_000);

    // turned around by #277: the walk knew one form of a name only, so `generated` in the other left nothing out
    it('finding 2: `generated` leaves out the name the folder lists in either Unicode form, whichever form git gives', async () => {
      const [listed, named] = ['src/cafe\u0301.css', 'src/caf\u00e9.css'];
      link('../shared/bad.css', listed);
      if (!existsSync(at(named))) return; // this volume keeps the two forms apart
      await same([named], [`web:source:link:${listed}`]);
      for (const generated of [named, listed]) {
        configure({ generated: [...GENERATED, generated] });
        await same([named], []);
      }
    }, 120_000);

    it('finding 3: a catalog the config names is checked wherever it is, a linked one too', async () => {
      const dir = 'packages/a/node_modules/vendor';
      write(`${dir}/en.json`, '{ "loud": "Saved!" }\n'); // test input
      made.push('packages');
      const options = { i18n: { catalogs: [{ path: `${dir}/{locale}.json` }] } };
      configure({ source: [...SOURCE, `${dir}/*.json`], options });
      const copy = `web:source:copy:${dir}/en.json`;
      await sameBut(PSEUDO, [`${dir}/en.json`], [copy]);
      renameSync(at(`${dir}/en.json`), at(`${dir}/shared.json`));
      symlinkSync('shared.json', at(`${dir}/en.json`));
      await sameBut(PSEUDO, [`${dir}/en.json`], [copy]);
      configure({ source: SOURCE, options }); // no source glob has to match it, for a link as for a file (issue #285)
      await sameBut(PSEUDO, [`${dir}/en.json`], [copy]);
    }, 120_000);

    it('finding 5: a file below a link and below a folder the walk leaves out is the link, alone or beside another file', async () => {
      const below = 'src/linkeddir/node_modules/dep.css';
      write('shared/node_modules/dep.css', '/* Test input */\n'); // the link's target
      made.push('shared/node_modules');
      await same([below], ['web:source:link:src/linkeddir']);
      const kept = keptToScope((await check()).results, [below]);
      expect((await edit(below, 'src/a.css')).results.filter((u) => u.unit.includes(':link:'))).toEqual(kept);
    }, 120_000);
  });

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

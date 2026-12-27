// Issues #277 and #296, on `izzy-ds check` with the registered web adapter: a name has two Unicode forms, precomposed (NFC,
// \u00e9) and decomposed (NFD, e\u0301). macOS finds a name by either, and a check whose glob or changed path held the other form
// than the folder lists read nothing there and passed. The token documents are the test/fixtures/tokens/basic test inputs
// (prefix fx); the web files below are test inputs too.
import realFs, { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { checkCommand } from '../../../src/cli/commands/check.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';
import { fakeIO } from '../../support/repo.js';
import { formsAreOne } from '../../support/unicode.js';

// The real lstatSync; what sameEntry (src/core/glob.ts) asks of the file system is counted, by the bigint it alone asks for.
const asked = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const lstatSync = (...a: Parameters<typeof fs.lstatSync>) => {
    if (a[1]?.bigint === true) asked.push(String(a[0]));
    return fs.lstatSync(...a);
  };
  return { ...fs, lstatSync };
});

const FOLDER = { NFC: 'src/Caf\u00e9', NFD: 'src/Cafe\u0301' } as const;
const FILE = { NFC: 'src/plain/d\u00e9j\u00e0', NFD: 'src/plain/de\u0301ja\u0300' } as const;
type Form = keyof typeof FOLDER;
const FORMS: Form[] = ['NFC', 'NFD'];
const PLAIN = 'src/plain/*.css';
const BAD = '/* Test input */\n.a {\n  color: #ff0000;\n}\n';
const locks = process.platform !== 'win32' && process.getuid?.() !== 0;
let root: string;
const at = (rel: string) => path.join(root, rel);
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), text);
};
const configure = (web: Record<string, unknown>) => {
  const config = JSON.parse(readFileSync(at('.izzy-ds/config.json'), 'utf8')) as { platforms: { web: Record<string, unknown> } };
  Object.assign(config.platforms.web, { source: [PLAIN], generated: ['tokens-dist/**'], components: [], options: {} }, web);
  writeFileSync(at('.izzy-ds/config.json'), JSON.stringify(config, null, 2));
};
/** The run's exit code, its number of findings, and the units that did not pass. */
const check = async (files?: string[]): Promise<[number, number, string[]]> => {
  const scope = files ? { all: false as const, files, components: [] } : { all: true as const };
  const r = await runCheck({ root, tier: files ? 'edit' : 'pr', scope, stages: ['source'], platforms: ['web'] }, { readOnly: true, env: {} });
  return [r.evaluation.exitCode, r.results.flatMap((x) => x.findings).length, r.results.filter((x) => x.outcome !== 'pass').map((x) => x.unit)];
};
const failed = (file: string): [number, number, string[]] => [1, 4, [`web:source:impeccable:${file}`, `web:source:stylelint:${file}`]];

beforeAll(async () => {
  root = await copyFixture('basic');
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-forms', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), at('node_modules'), 'dir');
  configure({});
  write('src/plain/ok.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await runBuild(root, await loadConfig(root));
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

// condition of the go: nothing for an ASCII repository, and a bounded number of questions for an accented name
describe('what a check asks the file system of a name', () => {
  beforeEach(() => void asked.splice(0));
  it('nothing where every name is ASCII, whatever the globs hold', async () => {
    configure({ source: [PLAIN, `${FOLDER.NFC}/**/*.css`, `**/${path.posix.basename(FOLDER.NFD)}/*.css`], generated: ['tokens-dist/**', `${FOLDER.NFD}/**`] });
    expect(await check()).toEqual([0, 0, []]);
    expect(await check(['src/plain/ok.css'])).toEqual([0, 0, []]);
    expect(asked).toEqual([]);
  });
  it.runIf(formsAreOne())('once for a folder, however many of its files the check meets', async () => {
    for (let i = 0; i < 30; i++) write(`${FOLDER.NFD}/f${i}.css`, '/* Test input */\n');
    configure({ source: [PLAIN, `${FOLDER.NFC}/**/*.css`] });
    expect(await check()).toEqual([0, 0, []]);
    // two spellings, for the run, and before it for the walk that tells which tools the project needs, which knows no run
    const once = [FOLDER.NFD, FOLDER.NFC];
    expect(asked.splice(0).map((p) => path.relative(root, p))).toEqual([...once, ...once]);
    expect(await check(Array.from({ length: 30 }, (_, i) => `${FOLDER.NFC}/f${i}.css`))).toEqual([0, 0, []]);
    expect(asked.map((p) => path.relative(root, p))).toEqual([...once, ...once]);
    rmSync(at(FOLDER.NFD), { recursive: true });
  });

  // The Stylelint plugin runs in the project's own Stylelint, from dist, where a mock of this file does not reach: so node:fs
  // itself is counted, and answers as a volume that keeps the forms apart (the folder in the other form is not there).
  it('as often for many stylesheets as for one, in the Stylelint rules too', async () => {
    const other = at(FOLDER.NFC);
    const real = realFs.lstatSync;
    const calls: string[] = [];
    const count = async (files: number) => {
      for (let i = 0; i < files; i++) write(`${FOLDER.NFD}/f${i}.css`, '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
      calls.splice(0);
      expect(await check()).toEqual([0, 0, []]);
      return calls.length;
    };
    configure({ source: [PLAIN, `${FOLDER.NFD}/*.css`], generated: ['tokens-dist/**', `${FOLDER.NFC}/**`] });
    realFs.lstatSync = ((p: string, o?: { bigint: true }): BigIntStats => {
      if (o?.bigint === true) calls.push(p);
      if (p === other) throw Object.assign(new Error('ENOENT: test input'), { code: 'ENOENT' });
      return real(p, o!);
    }) as typeof real;
    syncBuiltinESMExports();
    try {
      const one = await count(1);
      expect(one).toBeGreaterThan(0);
      expect(await count(6)).toBe(one);
    } finally {
      realFs.lstatSync = real;
      syncBuiltinESMExports();
      rmSync(at(FOLDER.NFD), { recursive: true });
    }
  });
});

describe.runIf(formsAreOne()).each(FORMS)('a folder listed in %s', (disk) => {
  const dir = FOLDER[disk];
  const bad = `${dir}/bad.css`;
  beforeEach(() => write(bad, BAD));
  afterEach(() => {
    chmodSync(at(dir), 0o755);
    rmSync(at(dir), { recursive: true });
  });

  // the table of #277: the forms of the glob and of the changed path, each as on disk and not
  describe.each(FORMS)('a source glob in %s', (glob) => {
    beforeEach(() => configure({ source: [PLAIN, `${FOLDER[glob]}/**/*.css`] }));
    it('the whole run checks it', async () => expect(await check()).toEqual(failed(bad)));
    it.each(FORMS)('an edit named in %s checks it, under the name the disk lists', async (named) => expect(await check([`${FOLDER[named]}/bad.css`])).toEqual(failed(bad)));
    it.runIf(locks)('locked: the whole run and an edit in either form name the folder', async () => {
      chmodSync(at(dir), 0);
      for (const files of [undefined, ...FORMS.map((f) => [`${FOLDER[f]}/bad.css`])]) expect(await check(files)).toEqual([2, 0, [`web:source:unread:${dir}`]]);
    });
  });

  it.each(FORMS)('a wildcard before the name in %s checks it', async (glob) => {
    configure({ source: [PLAIN, `**/${path.posix.basename(FOLDER[glob])}/*.css`] });
    expect(await check()).toEqual(failed(bad));
    expect(await check([bad])).toEqual(failed(bad));
  });

  // `??` counts the letter and its accent of the decomposed name: the stage is started for the file under either name
  it.each(FORMS)('a wildcard that fits the decomposed name only: `izzy-ds check --tier edit --files` in %s checks it', async (named) => {
    configure({ source: ['src/Caf??/*.css', PLAIN] });
    const io = fakeIO(root);
    expect(await checkCommand({ tier: 'edit', stage: ['source'], platform: ['web'], files: [`${FOLDER[named]}/bad.css`] }, io)).toBe(1);
    expect(io.stdout.join('\n')).toContain(bad);
    expect(await check()).toEqual(failed(bad));
  });

  it.runIf(locks)('locked: named by the run where only what an exclude keeps could be below it', async () => {
    configure({ source: ['src/Caf??/.hidden/*.css', PLAIN], generated: ['tokens-dist/**', `**/${path.posix.basename(FOLDER.NFC)}/**`] });
    chmodSync(at(dir), 0);
    expect(await check()).toEqual([2, 0, [`web:source:unread:${dir}`]]);
  });

  it.runIf(locks && disk === 'NFC')('locked: named also where `generated` holds the same wildcard, which does not take the composed name out', async () => {
    configure({ source: ['src/Caf??/*.css', PLAIN], generated: ['tokens-dist/**', 'src/Caf??/*.css'] });
    expect(await check()).toEqual(failed(bad));
    chmodSync(at(dir), 0);
    expect(await check()).toEqual([2, 0, [`web:source:unread:${dir}`]]);
  });

  it.each(FORMS)('`generated` in %s leaves it out', async (glob) => {
    configure({ source: ['src/**/*.css'], generated: ['tokens-dist/**', `${FOLDER[glob]}/**`] });
    expect(await check()).toEqual([0, 0, []]);
    configure({ source: ['src/**/*.css'], generated: ['tokens-dist/**', `${FOLDER[glob]}/*.css`] });
    expect(await check()).toEqual([0, 0, []]);
  });
});

// #296: the changed file's own name
describe.runIf(formsAreOne()).each(FORMS)('a file listed in %s', (disk) => {
  const made: string[] = [];
  const make = (rel: string, text: string) => {
    write(rel, text);
    made.push(rel);
  };
  afterEach(() => {
    for (const f of made.splice(0)) rmSync(at(f));
  });

  it.each(FORMS)('an edit that names it in %s checks it, alone and beside another file', async (named) => {
    configure({});
    make(`${FILE[disk]}.css`, BAD);
    expect(await check([`${FILE[named]}.css`])).toEqual(failed(`${FILE[disk]}.css`));
    expect(await check([`${FILE[named]}.css`, 'src/plain/ok.css'])).toEqual(failed(`${FILE[disk]}.css`));
  });

  // what the stage reads by a path of the config, not of a walk: the unit keeps the config's name
  it.each(FORMS)('a catalog the config names in %s is checked by an edit that names it in either form', async (typed) => {
    const catalog = (form: Form) => `${FILE[form]}/en.json`;
    configure({ source: ['src/**/*.{css,json}'], options: { i18n: { catalogs: [{ path: `${FILE[typed]}/{locale}.json` }] } } });
    make(catalog(disk), '{ "loud": "Saved!" }\n');
    for (const named of FORMS) {
      const [, , units] = await check([catalog(named)]);
      expect(units).toContain(`web:source:copy:${catalog(typed)}`);
      expect(units.some((u) => u.startsWith('web:source:pseudo-locale'))).toBe(true);
    }
    rmSync(at(FILE[disk]), { recursive: true });
    made.length = 0;
  });

  // the property is known only once the stylesheet that imports the partial is compiled, and the finding is at the partial's line
  it.each(FORMS)('a changed Sass partial named in %s is judged as the stylesheet that imports it compiles it', async (named) => {
    configure({ source: ['src/plain/*.{css,scss}'] });
    const partial = (form: Form) => `src/plain/_${path.posix.basename(FILE[form])}.scss`;
    make(partial(disk), '/* Test input */\n@mixin ink($p) {\n  #{$p}: #ff0000;\n}\n');
    make('src/plain/entry.scss', `/* Test input */\n@use './${path.posix.basename(FILE[disk])}' as p;\n.a {\n  @include p.ink(color);\n}\n`);
    expect(await check([partial(named)])).toEqual([1, 3, [`web:source:stylelint:${partial(disk)}`]]);
  });
});

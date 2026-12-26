// Every catalog string, path and config value below is a test input: copy written for these tests, not taken from any
// project. Each test builds its own temp repo (test/support/repo.ts).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../../src/core/adapter.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import type { CheckUnitResult } from '../../../../src/core/types.js';
import { webOptionsSchema, type WebOptions } from '../../../../src/adapters/web/options.js';
import { catalogFindings, copyUnits } from '../../../../src/adapters/web/source/copy.js';
import { runSource } from '../../../../src/adapters/web/source/run-source.js';
import { fingerprintAll } from '../../../../src/check/baseline.js';
import { testConfig, testRegistry } from '../../../support/fixtures.js';
import { makeRepo, removeRepo, writeRepoFile } from '../../../support/repo.js';

const EN = 'src/i18n/en.json';
const FR = 'src/i18n/fr.json';
const ALL: CheckScope = { all: true };
const json = (x: unknown) => JSON.stringify(x, null, 2);

const repos: string[] = [];
afterEach(async () => {
  for (const root of repos.splice(0)) await removeRepo(root);
});
async function repo(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  repos.push(root);
  return root;
}

interface Setup {
  scope?: CheckScope;
  locales?: string[];
  packageDir?: string;
  catalogs?: { path: string; keep?: string[] }[];
  pseudoLocale?: string;
}
// sourceLocale 'en' (testConfig's); locales must include it, so 'fr' is listed with it
function ctxOf(root: string, s: Setup = {}): AdapterContext<WebOptions> {
  const options = {
    i18n: {
      catalogs: s.catalogs ?? [{ path: 'src/i18n/{locale}.json', keep: ['href'] }],
      ...(s.pseudoLocale ? { pseudoLocale: s.pseudoLocale } : {}),
    },
  };
  const config = testConfig({
    locales: s.locales ?? ['en', 'fr'],
    platforms: { web: { level: 'strict', source: ['src/**/*.css'], options } },
    outputs: ['web'],
    packageDir: s.packageDir ?? '.',
  });
  return { root, config, options: webOptionsSchema.parse(options), registry: testRegistry([]), specs: [], tier: 'pr', scope: s.scope ?? ALL };
}

const ids = (units: CheckUnitResult[]) => units.map((u) => u.unit);
const unitOf = (units: CheckUnitResult[], id: string) => {
  const found = units.find((u) => u.unit === id);
  if (found === undefined) throw new Error(`no unit ${id}; units: ${ids(units).join(', ')}`);
  return found;
};

describe('copyUnits', () => {
  it('fails a catalog string with an emoji, at its line and JSON Pointer, and skips keep keys', async () => {
    const root = await repo({ [EN]: json({ nav: { home: '🏠 Home', href: 'https://x.test/#!/a' } }) });
    const units = await copyUnits(ctxOf(root));
    expect(units).toEqual([{
      unit: `web:source:copy:${EN}`,
      scope: 'web',
      stage: 'source',
      outcome: 'fail',
      findings: [{
        rule: 'web/copy-emoji',
        scope: 'web',
        stage: 'source',
        file: EN,
        line: 3,
        symbol: '/nav/home',
        snippet: '🏠 Home',
        message: `"/nav/home" (en) has an emoji ("🏠"): say it in words, or use an icon from the project's icon set`,
      }],
    }]);
  });

  it("reads every locale's catalog and names its locale", async () => {
    const root = await repo({ [EN]: json({ cta: 'Get started' }), [FR]: json({ cta: 'Lancez-vous !' }) });
    const units = await copyUnits(ctxOf(root));
    expect(ids(units)).toEqual([`web:source:copy:${EN}`, `web:source:copy:${FR}`]);
    expect(unitOf(units, `web:source:copy:${EN}`)).toMatchObject({ outcome: 'pass', findings: [] });
    expect(unitOf(units, `web:source:copy:${FR}`).findings).toEqual([{
      rule: 'web/copy-exclamation',
      scope: 'web',
      stage: 'source',
      file: FR,
      line: 2,
      symbol: '/cta',
      snippet: 'Lancez-vous !',
      message: '"/cta" (fr) has an exclamation mark ("!"): state it plainly',
    }]);
  });

  it('gives one finding per string and kind, at its line, ordered by the first tell, and words every tell', async () => {
    const root = await repo({ [EN]: json({ hero: '🚀 Launch now!!', thanks: 'Done! Thanks!', cheer: 'Go! 🎉 🎈' }) });
    const [unit] = await copyUnits(ctxOf(root));
    expect(unit!.findings.map((f) => [f.rule, f.line, f.symbol, f.snippet, f.message])).toEqual([
      ['web/copy-emoji', 2, '/hero', '🚀 Launch now!!', `"/hero" (en) has an emoji ("🚀"): say it in words, or use an icon from the project's icon set`],
      ['web/copy-exclamation', 2, '/hero', '🚀 Launch now!!', '"/hero" (en) has an exclamation mark ("!!"): state it plainly'],
      ['web/copy-exclamation', 3, '/thanks', 'Done! Thanks!', '"/thanks" (en) has 2 exclamation marks ("!", "!"): state them plainly'],
      ['web/copy-exclamation', 4, '/cheer', 'Go! 🎉 🎈', '"/cheer" (en) has an exclamation mark ("!"): state it plainly'],
      ['web/copy-emoji', 4, '/cheer', 'Go! 🎉 🎈', `"/cheer" (en) has 2 emoji ("🎉", "🎈"): say them in words, or use icons from the project's icon set`],
    ]);
  });

  it('reports findings in text order, by line and then column, also under integer-like keys', async () => {
    // JSON.parse lists the keys "1" and "2" before "b"; the catalog text has them after it
    const root = await repo({ [EN]: '{\n  "b": "x!",\n  "2": "y!",\n  "1": "z!"\n}\n', [FR]: '{"b":"x!","a":["y!"],"1":"z!"}' });
    const units = await copyUnits(ctxOf(root));
    expect(unitOf(units, `web:source:copy:${EN}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/b', 2], ['/2', 3], ['/1', 4]]);
    expect(unitOf(units, `web:source:copy:${FR}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/b', 1], ['/a/0', 1], ['/1', 1]]);
  });

  it('points into arrays by index and escapes ~ and / in keys', async () => {
    const root = await repo({ [EN]: json({ steps: ['Go!'], 'a/b': 'Yes!', 'c~d': 'No!' }) });
    const [unit] = await copyUnits(ctxOf(root));
    expect(unit!.findings.map((f) => [f.symbol, f.line])).toEqual([['/steps/0', 3], ['/a~1b', 5], ['/c~0d', 6]]);
  });

  it('reads catalogs however they are formatted', async () => {
    const root = await repo({
      [EN]: JSON.stringify({ a: 'Fine', b: ['Wow!'] }), // one line
      [FR]: JSON.stringify({ nav: { home: 'Oui', go: 'Allez !' } }, null, '\t'),
    });
    const units = await copyUnits(ctxOf(root));
    expect(unitOf(units, `web:source:copy:${EN}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/b/0', 1]]);
    expect(unitOf(units, `web:source:copy:${FR}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/nav/go', 4]]);
  });

  it('counts CRLF, CR and LF each as one line break', async () => {
    const lf = json({ a: 'Fine', b: 'Hi!', c: ['Yo!'] });
    const breaks = ['\r', '\r\n', '\n'];
    const mixed = lf.split('\n').map((l, i, all) => l + (i < all.length - 1 ? breaks[i % 3] : '')).join('');
    for (const [name, text] of [['LF', lf], ['CR', lf.replaceAll('\n', '\r')], ['CRLF', lf.replaceAll('\n', '\r\n')], ['mixed', mixed]] as const) {
      const root = await repo({ [EN]: text });
      const [unit] = await copyUnits(ctxOf(root));
      expect(unit!.findings.map((f) => [f.symbol, f.line]), name).toEqual([['/b', 3], ['/c/0', 5]]);
    }
  });

  it('finds the line of a string under a key holding a line or paragraph separator, or written with escapes', async () => {
    const root = await repo({ [EN]: json({ 'a\u2028b': 'Hi!', 'c\u0085': 'Yo!' }), [FR]: '{\n  "\\u0061": "Oui !"\n}' });
    const units = await copyUnits(ctxOf(root));
    expect(unitOf(units, `web:source:copy:${EN}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/a\u2028b', 2], ['/c\u0085', 3]]);
    expect(unitOf(units, `web:source:copy:${FR}`).findings.map((f) => [f.symbol, f.line])).toEqual([['/a', 2]]);
  });

  it('reads only strings: numbers, booleans and null pass', async () => {
    const root = await repo({ [EN]: json({ save: 'Save', count: 3, on: true, none: null, list: [1, 'Done'] }) });
    expect(await copyUnits(ctxOf(root))).toEqual([{
      unit: `web:source:copy:${EN}`, scope: 'web', stage: 'source', outcome: 'pass', findings: [],
    }]);
  });

  it('skips a keep key at any depth, with everything under it', async () => {
    const root = await repo({ [EN]: json({ items: [{ href: '/#!/a', title: 'Fine' }], href: { deep: 'Wow!' } }) });
    expect((await copyUnits(ctxOf(root)))[0]).toMatchObject({ outcome: 'pass', findings: [] });
  });

  it('never makes a unit of the pseudo-locale catalog, even when it exists', async () => {
    const pseudo = { nav: { home: '⟦🏠 Ĥöɱé⟧!' } };
    const root = await repo({ [EN]: json({ save: 'Save' }), 'src/i18n/en-XA.json': json(pseudo), 'src/i18n/qps.json': json(pseudo) });
    expect(ids(await copyUnits(ctxOf(root)))).toEqual([`web:source:copy:${EN}`]);
    // the pseudo-locale also listed among the locales (the pseudo-locale unit reports that conflict): the default one,
    // and one set in i18n.pseudoLocale
    expect(ids(await copyUnits(ctxOf(root, { locales: ['en', 'en-XA'] })))).toEqual([`web:source:copy:${EN}`]);
    expect(ids(await copyUnits(ctxOf(root, { locales: ['en', 'qps'], pseudoLocale: 'qps' })))).toEqual([`web:source:copy:${EN}`]);
  });

  it("skips a locale whose catalog doesn't exist, without an error", async () => {
    const root = await repo({ [EN]: json({ save: 'Save' }) });
    expect(await copyUnits(ctxOf(root))).toEqual([{
      unit: `web:source:copy:${EN}`, scope: 'web', stage: 'source', outcome: 'pass', findings: [],
    }]);
    // the locale's whole folder missing
    const byFolder = await repo({ 'src/locales/en/messages.json': json({ save: 'Save' }) });
    const catalogs = [{ path: 'src/locales/{locale}/messages.json' }];
    expect(ids(await copyUnits(ctxOf(byFolder, { catalogs })))).toEqual(['web:source:copy:src/locales/en/messages.json']);
  });

  it("gives a catalog that isn't valid JSON one error unit", async () => {
    const root = await repo({ [EN]: '{ "a": ', [FR]: json({ a: 'Bien' }) });
    const units = await copyUnits(ctxOf(root));
    expect(ids(units)).toEqual([`web:source:copy:${EN}`, `web:source:copy:${FR}`]);
    const en = unitOf(units, `web:source:copy:${EN}`);
    expect(en).toMatchObject({ outcome: 'error', findings: [] });
    expect(en.detail).toMatch(/^src\/i18n\/en\.json is not valid JSON/);
  });

  it('reads only the catalogs in scope', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }), [FR]: json({ a: 'Salut !' }) });
    const scope: CheckScope = { all: false, files: [FR], components: [] };
    expect(ids(await copyUnits(ctxOf(root, { scope })))).toEqual([`web:source:copy:${FR}`]);
    const none: CheckScope = { all: false, files: ['src/a.css'], components: [] };
    expect(await copyUnits(ctxOf(root, { scope: none }))).toEqual([]);
  });

  it('finds the catalogs under packageDir, and reports them at repo-relative paths', async () => {
    const root = await repo({ 'app/src/i18n/en.json': json({ a: 'Hi!' }) });
    const units = await copyUnits(ctxOf(root, { packageDir: 'app' }));
    expect(ids(units)).toEqual(['web:source:copy:app/src/i18n/en.json']);
    expect(units[0]!.findings.map((f) => f.file)).toEqual(['app/src/i18n/en.json']);
  });

  it('reads each catalog once, when two catalog paths or two locales name the same file', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    const catalogs = [{ path: 'src/i18n/{locale}.json' }, { path: 'src/i18n/{locale}.json' }];
    const units = await copyUnits(ctxOf(root, { catalogs }));
    expect(ids(units)).toEqual([`web:source:copy:${EN}`]);
    expect(units[0]!.findings).toHaveLength(1);
  });

  it('reads a key given twice as JSON.parse does: its last value, at that line', async () => {
    const root = await repo({ [EN]: '{\n  "a": "Hi!",\n  "a": "Bye!"\n}\n' });
    const [unit] = await copyUnits(ctxOf(root));
    expect(unit!.findings.map((f) => [f.symbol, f.snippet, f.line])).toEqual([['/a', 'Bye!', 3]]);
  });

  it('names a catalog by its normalised repo path, and gives one that is no repo path an error unit', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    const units = await copyUnits(ctxOf(root, { catalogs: [{ path: 'src/./i18n//{locale}.json' }], scope: { all: false, files: [EN], components: [] } }));
    expect(units.map((u) => [u.unit, u.outcome, u.findings[0]?.file])).toEqual([[`web:source:copy:${EN}`, 'fail', EN]]);
    const bad = await copyUnits(ctxOf(root, { catalogs: [{ path: 'src/i18n/\u0001{locale}.json' }] }));
    expect(bad).toEqual([{
      unit: 'web:source:copy',
      scope: 'web',
      stage: 'source',
      outcome: 'error',
      findings: [],
      detail: 'these catalog paths (platforms.web.options.i18n.catalogs) aren\'t repo-relative POSIX paths, so izzy-ds doesn\'t read them: '
        + '"src/i18n/\\u0001en.json", "src/i18n/\\u0001fr.json"',
    }]);
  });

  // review 2 of #255, finding 1: a scope can't hold such a path, so the run hands a changed one over beside it
  it('at edit, a changed catalog that is no repo path is that error, and one that did not change is not', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi' }) });
    const ctx = ctxOf(root, { catalogs: [{ path: 'src/i18n/\u0001{locale}.json' }], scope: { all: false, files: [], components: [] } });
    expect(await copyUnits(ctx)).toEqual([]);
    const [unit, ...more] = await copyUnits({ ...ctx, rejected: ['src/i18n/\u0001fr.json'] });
    expect([unit!.unit, unit!.outcome, more]).toEqual(['web:source:copy', 'error', []]);
    expect(unit!.detail).toMatch(/: "src\/i18n\/\\u0001fr\.json"$/);
  });

  // PR #16 row 1: catalogs are told apart by the file each spelling reaches (its device and inode), never by the
  // spelling: a case-insensitive disk (macOS, Windows) opens src/I18N/en.json as src/i18n/en.json, Linux opens nothing.
  const UPPER = 'src/I18N/en.json';
  const foldsCase = (root: string) => existsSync(path.join(root, UPPER)); // with only EN written

  it('reads one file reached by two spellings once, under the first spelling that exists', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    symlinkSync('i18n', path.join(root, 'src/lang'), 'dir'); // test input: a second spelling of the same folder
    const linked = [{ path: 'src/i18n/{locale}.json' }, { path: 'src/lang/{locale}.json' }];
    expect(ids(await copyUnits(ctxOf(root, { catalogs: linked })))).toEqual([`web:source:copy:${EN}`]);
    expect(ids(await copyUnits(ctxOf(root, { catalogs: [...linked].reverse() })))).toEqual(['web:source:copy:src/lang/en.json']);
    // PR #16 round 2, row 11 (R1e): a scoped run may name the file by any of its spellings; the unit keeps the first
    const byLink: CheckScope = { all: false, files: ['src/lang/en.json'], components: [] };
    expect(ids(await copyUnits(ctxOf(root, { catalogs: linked, scope: byLink })))).toEqual([`web:source:copy:${EN}`]);
    // a spelling in another case reaches the same file only where the disk folds case
    const cased = [{ path: 'src/I18N/{locale}.json' }, { path: 'src/i18n/{locale}.json' }];
    expect(ids(await copyUnits(ctxOf(root, { catalogs: cased })))).toEqual([`web:source:copy:${foldsCase(root) ? UPPER : EN}`]);
  });

  it('reads two files whose paths differ only in case as two units, where the disk keeps them apart', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    const apart = !foldsCase(root);
    if (apart) await writeRepoFile(root, UPPER, json({ b: 'Hello!' })); // test input: a second, distinct catalog
    const catalogs = [{ path: 'src/i18n/{locale}.json' }, { path: 'src/I18N/{locale}.json' }];
    const units = await copyUnits(ctxOf(root, { catalogs }));
    expect(units.map((u) => [u.unit, u.findings.map((f) => f.symbol)])).toEqual(
      apart ? [[`web:source:copy:${UPPER}`, ['/b']], [`web:source:copy:${EN}`, ['/a']]] : [[`web:source:copy:${EN}`, ['/a']]],
    );
  });

  // PR #16 round 2, row 11 (R1f): the pseudo-locale's catalog is the pseudo-locale unit's, under any spelling
  it("reads no real-locale catalog path that reaches the pseudo-locale's catalog", async () => {
    const root = await repo({ [EN]: json({ a: 'Hi' }), 'src/i18n/en-XA.json': json({ a: '[Ĥí] 🏠' }) });
    mkdirSync(path.join(root, 'src/alias'));
    symlinkSync('../i18n/en-XA.json', path.join(root, 'src/alias/fr.json')); // test input: a real-locale path linked to it
    const catalogs = [{ path: 'src/i18n/{locale}.json' }, { path: 'src/alias/{locale}.json' }];
    expect(ids(await copyUnits(ctxOf(root, { catalogs })))).toEqual([`web:source:copy:${EN}`]);
  });

  // PR #16 round 2, row 11 (CU3): BCP 47 tags compare case-insensitively, so a locale listed as `en-xa` is the
  // pseudo-locale en-XA, and its catalog is never read, whether or not the disk keeps en-xa.json apart from en-XA.json
  it('reads no catalog of the pseudo-locale listed among the locales in another case', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi' }), 'src/i18n/en-xa.json': json({ a: '[Ĥí] 🏠' }) });
    expect(ids(await copyUnits(ctxOf(root, { locales: ['en', 'en-xa'] })))).toEqual([`web:source:copy:${EN}`]);
  });

  it('never lets a spelling that reaches no file hide one that does', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    const missingFirst = [{ path: 'src/missing/{locale}.json' }, { path: 'src/I18N/{locale}.json' }, { path: 'src/i18n/{locale}.json' }];
    expect(ids(await copyUnits(ctxOf(root, { catalogs: missingFirst })))).toEqual([`web:source:copy:${foldsCase(root) ? UPPER : EN}`]);
  });

  it('reports a catalog path that is no repo path under a scoped run only when that path is in scope', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    const unsafe = 'src/x/\u0001fr.json';
    const catalogs = [{ path: 'src/i18n/{locale}.json' }, { path: 'src/x/\u0001{locale}.json' }];
    const scoped = (files: string[]): CheckScope => ({ all: false, files, components: [] });
    expect(ids(await copyUnits(ctxOf(root, { catalogs, scope: scoped([EN]) })))).toEqual([`web:source:copy:${EN}`]);
    expect(await copyUnits(ctxOf(root, { catalogs, scope: scoped([unsafe]) }))).toEqual([{
      unit: 'web:source:copy',
      scope: 'web',
      stage: 'source',
      outcome: 'error',
      findings: [],
      detail: `these catalog paths (platforms.web.options.i18n.catalogs) aren't repo-relative POSIX paths, so izzy-ds doesn't read them: ${JSON.stringify(unsafe)}`,
    }]);
  });

  // PR #16 row 8: only a catalog that isn't there is skipped; one that can't be read is an error unit
  it('gives an error unit for a catalog path that is a folder, or that the disk refuses to read', async () => {
    const root = await repo({ 'src/i18n/en.json/keep.txt': 'test input: a folder where the catalog should be' });
    expect((await copyUnits(ctxOf(root))).map((u) => [u.unit, u.outcome, u.detail])).toEqual([
      [`web:source:copy:${EN}`, 'error', `"${EN}" is a directory, not a regular file`],
    ]);
    if (process.platform === 'win32' || process.getuid?.() === 0) return; // no permission bits to refuse with
    const locked = await repo({ [EN]: json({ a: 'Hi!' }) });
    chmodSync(path.join(locked, 'src/i18n'), 0o000);
    try {
      expect((await copyUnits(ctxOf(locked, { locales: ['en'] }))).map((u) => [u.unit, u.outcome, u.detail?.includes('EACCES')])).toEqual([[`web:source:copy:${EN}`, 'error', true]]);
    } finally {
      chmodSync(path.join(locked, 'src/i18n'), 0o755);
    }
  });

  it('gives no unit when no catalog is configured', async () => {
    const root = await repo({ [EN]: json({ a: 'Hi!' }) });
    expect(await copyUnits(ctxOf(root, { catalogs: [] }))).toEqual([]);
  });
});

describe('runSource', () => {
  it('includes the copy units', async () => {
    const root = await repo({ [EN]: json({ nav: { home: '🏠 Home' } }), [FR]: json({ nav: { home: 'Accueil' } }) });
    const units = await runSource(ctxOf(root));
    expect(unitOf(units, `web:source:copy:${EN}`).findings.map((f) => f.rule)).toEqual(['web/copy-emoji']);
    expect(unitOf(units, `web:source:copy:${FR}`).outcome).toBe('pass');
  }, 60_000);
});

// PR #16 round 13, row 1 (Codex xhigh on 72275a5..2f8c163): a valid catalog is located in one linear pass, every string
// at its own offset. Test inputs throughout.
describe('copyUnits, round 13: locating a catalog', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../..');
  const deep = (n: number, newline = '') =>
    `{${newline}"m":"Hello!",${newline}"n":"Hello!",${newline}"${'a'.repeat(57)}":`.repeat(n) + '"Hello!"' + '}'.repeat(n);

  it('row 1: 2,000 and 2,272 nested objects with long keys (176 and 200 KB) finish in a 256 MB child, each string at its line', () => {
    const script = `
      const { registerHooks } = await import('node:module');
      const { existsSync } = await import('node:fs');
      registerHooks({ resolve(s, c, next) {
        if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
          const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
          if (existsSync(u)) return { url: u.href, shortCircuit: true };
        }
        return next(s, c);
      } });
      const { catalogFindings } = await import(${JSON.stringify(repoRoot)} + '/src/adapters/web/source/copy.ts');
      const deep = ${deep.toString()};
      const out = [];
      for (const [n, newline] of [[2000, ''], [2272, ''], [2000, '\\n']]) {
        const text = deep(n, newline);
        const findings = catalogFindings({ file: 'en.json', locale: 'en', keep: [] }, text, JSON.parse(text));
        // each "Hello!" value's line, in text order
        const lines = [];
        let line = 1;
        for (let i = 0; i < text.length; i++) {
          if (text[i] === '\\n') line++;
          else if (text.startsWith('"Hello!"', i) && text[i - 1] === ':') lines.push(line);
        }
        out.push({ bytes: text.length, findings: findings.length, atTheirLines: JSON.stringify(findings.map((f) => f.line)) === JSON.stringify(lines) });
      }
      console.log(JSON.stringify(out));
    `;
    const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
    // it ran out of heap at 176 KB: each lookup sliced and hashed a JSON Pointer as long as the path
    expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
    expect(child.status, child.stderr.slice(0, 400)).toBe(0);
    expect(JSON.parse(child.stdout.trim().split('\n').pop()!)).toEqual([
      { bytes: 176_008, findings: 4001, atTheirLines: true },
      { bytes: 199_944, findings: 4545, atTheirLines: true },
      { bytes: 182_008, findings: 4001, atTheirLines: true },
    ]);
  }, 90_000);

  it('row 1: a key given twice keeps its last value at its own line, whatever either value holds', async () => {
    // the reader keeps an object's members by key, the last value winning, as JSON.parse does: so the right offsets, never
    // an error unit, for a duplicate key
    const root = await repo({
      [EN]: '{\n  "a": { "b": "Hi!" },\n  "a": "Bye!",\n  "c": "Yo!",\n  "c": { "d": "Hey!" },\n  "0": "One!",\n  "__proto__": "Proto!"\n}\n',
    });
    const [unit] = await copyUnits(ctxOf(root));
    expect(unit!.findings.map((f) => [f.symbol, f.snippet, f.line])).toEqual([
      ['/a', 'Bye!', 3], ['/c/d', 'Hey!', 5], ['/0', 'One!', 6], ['/__proto__', 'Proto!', 7],
    ]);
  });

  it('row 1: a string holding escaped quotes and backslashes is read whole, each value at its line', async () => {
    const root = await repo({ [EN]: '{\n  "a": "say \\"hi\\"!",\n  "b\\"": "c:\\\\!",\n  "c": "Yo!"\n}\n' });
    const [unit] = await copyUnits(ctxOf(root));
    expect(unit!.findings.map((f) => [f.symbol, f.snippet, f.line])).toEqual([['/a', 'say "hi"!', 2], ['/b"', 'c:\\!', 3], ['/c', 'Yo!', 4]]);
  });

  it("row 1: a text and a parse that disagree give an error, never a wrong line", () => {
    const catalog = { file: 'en.json', locale: 'en', keep: [] };
    expect(() => catalogFindings(catalog, '{"a": "Hi!"}', { a: ['Hi!'] })).toThrow(/disagree at "\/a"/);
    expect(() => catalogFindings(catalog, '{"a": "Hi!"}', { b: 'Hi!' })).toThrow(/disagree at "\/b"/);
    expect(() => catalogFindings(catalog, '{"a": "Hi!"}', { a: { b: 'Hi!' } })).toThrow(/disagree at "\/a"/);
    expect(() => catalogFindings(catalog, '["Hi!"]', ['Hi!', 'Yo!'])).toThrow(/disagree at "\/1"/);
    expect(catalogFindings(catalog, '{"a": "Hi!"}', { a: 'Hi!' }).map((f) => f.line)).toEqual([1]);
  });
});

// PR #16 round 14, row 6 (Codex xhigh on 2f8c163..980ada3): a finding's size is bounded whatever the nesting. A pointer
// up to 200 characters is its symbol as it is; a longer one is shown by its ends and named with a hash of the whole,
// built level by level. Test inputs throughout.
describe('copyUnits, round 14: bounded pointers', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../..');
  const catalog = { file: 'en.json', locale: 'en', keep: [] };

  it('row 6: the 200 KB nested catalog is read and fingerprinted in a 256 MB child, with 4,545 identities', () => {
    const script = `
      const { registerHooks } = await import('node:module');
      const { existsSync } = await import('node:fs');
      registerHooks({ resolve(s, c, next) {
        if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
          const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
          if (existsSync(u)) return { url: u.href, shortCircuit: true };
        }
        return next(s, c);
      } });
      const { catalogFindings } = await import(${JSON.stringify(repoRoot)} + '/src/adapters/web/source/copy.ts');
      const { fingerprintAll } = await import(${JSON.stringify(repoRoot)} + '/src/check/baseline.ts');
      const text = ('{"m":"Hello!","n":"Hello!","' + 'a'.repeat(57) + '":').repeat(2272) + '"Hello!"' + '}'.repeat(2272);
      const findings = catalogFindings({ file: 'en.json', locale: 'en', keep: [] }, text, JSON.parse(text));
      const ids = fingerprintAll(findings);
      const longest = Math.max(...findings.map((f) => f.symbol.length + f.message.length));
      console.log(JSON.stringify({ bytes: text.length, findings: findings.length, identities: new Set([...ids.values()].map((v) => v.id)).size, longest }));
    `;
    const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
    // it aborted fingerprinting once the 4,545 findings were read: each carried its whole path
    expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
    expect(child.status, child.stderr.slice(0, 400)).toBe(0);
    const out = JSON.parse(child.stdout.trim().split('\n').pop()!) as { bytes: number; findings: number; identities: number; longest: number };
    expect(out).toMatchObject({ bytes: 199_944, findings: 4545, identities: 4545 });
    expect(out.longest).toBeLessThan(500);
  }, 90_000);

  it("row 6: a short pointer's fingerprint is the one 980ada3 gave it", () => {
    const text = JSON.stringify({ nav: { home: '🏠 Home', 'a/b~c': 'Go!' }, list: ['Yes!', { 'ключ': 'Да!' }], ['k'.repeat(190)]: 'Wow!', top: 'Hi!' }, null, 2);
    const findings = catalogFindings({ file: 'src/i18n/en.json', locale: 'en', keep: [] }, text, JSON.parse(text));
    const ids = fingerprintAll(findings);
    expect(findings.map((f) => [f.symbol, ids.get(f)!.id])).toEqual([
      ['/nav/home', 'sha256:10b2fd13bdb043ecc32654d562fec86eaff7792652941155e9430ac530a9e060'],
      ['/nav/a~1b~0c', 'sha256:c7497d40042a1996c017ad28313dcbe4abe12958ae1caaf2851e45c529cfded9'],
      ['/list/0', 'sha256:6e555e5d27a821c69e75fd33c9ab8d3413b6bf07fef9fb0ccd006821f662f04f'],
      ['/list/1/ключ', 'sha256:ebd293227b1d39573fc5e3c4f97d2630af6bf0a743bb885f6f879e9105b8feb7'],
      [`/${'k'.repeat(190)}`, 'sha256:061be7652a31cbd05fc2b278c78cbd7214a8eb8a964a4d13016e809977f22f2f'], // 191 characters: whole
      ['/top', 'sha256:46e37220bd8778c7b32f85143283f1bb307d1f55fe2913a8983d5da291970876'],
    ]);
  });

  it('row 6: a long pointer is shown by its ends; two that share a long prefix and their ends are two identities', () => {
    const L = 'x'.repeat(100);
    const text = JSON.stringify({ a: { [L]: { p: { [L]: { m: 'Hi!' } }, q: { [L]: { m: 'Hi!' } } } } });
    const findings = catalogFindings(catalog, text, JSON.parse(text));
    const ids = fingerprintAll(findings);
    // /a/<L>/p/<L>/m is 208 characters: its first segments within 80, `/…`, its last ones within 80, and its hash
    expect(findings.map((f) => f.symbol!.replace(/sha256:[0-9a-f]{64}/, 'H'))).toEqual(['/a/…/m (H)', '/a/…/m (H)']);
    expect(findings.map((f) => f.message)).toEqual(['"/a/…/m" (en) has an exclamation mark ("!"): state it plainly', '"/a/…/m" (en) has an exclamation mark ("!"): state it plainly']);
    expect(new Set(findings.map((f) => f.symbol)).size).toBe(2);
    expect(findings.map((f) => ids.get(f)!.identity)).toMatchObject([{ occurrence: 0 }, { occurrence: 0 }]);
    expect(new Set(findings.map((f) => ids.get(f)!.id)).size).toBe(2);
    // 200 characters is still whole, 201 is not
    const edge = (n: number) => JSON.stringify({ [`${'k'.repeat(n - 3)}`]: { z: 'Hi!' } });
    expect(catalogFindings(catalog, edge(200), JSON.parse(edge(200)))[0]!.symbol).toBe(`/${'k'.repeat(197)}/z`);
    expect(catalogFindings(catalog, edge(201), JSON.parse(edge(201)))[0]!.symbol!.replace(/sha256:[0-9a-f]{64}/, 'H')).toBe(`/${'k'.repeat(78)}…/…/z (H)`);
    // a segment longer than either bound is cut, and the cut marked
    const big = 'b'.repeat(300);
    const cut = JSON.stringify({ [big]: { x: 'Hi!' }, y: { [`${big}z`]: 'Yo!' } });
    expect(catalogFindings(catalog, cut, JSON.parse(cut)).map((f) => f.symbol!.replace(/sha256:[0-9a-f]{64}/, 'H'))).toEqual([
      `/${'b'.repeat(78)}…/…/x (H)`,
      `/y/…/…${'b'.repeat(77)}z (H)`,
    ]);
  });
});

// PR #16 round 15 (Codex xhigh on 980ada3..52b2690, its 4; the round-14 confirm, its F3): a long pointer's identity is a
// hash of a lossless encoding of each token, and its shown ends never split a surrogate pair. Test inputs throughout.
describe('copyUnits, round 15: long pointers, losslessly', () => {
  // the row 11 repro's pointer hash, as row 4's lossless encoding gives it (computed before row 11's fix moved the cut)
  const HASH_R11 = 'sha256:92f1a883014723a4b85c9eb1e92ce2e39a4c7047a2cb3f03ce032907c4550e80';
  const catalog = { file: 'en.json', locale: 'en', keep: [] };
  const read = (x: unknown) => {
    const text = JSON.stringify(x);
    const findings = catalogFindings(catalog, text, JSON.parse(text));
    return { findings, ids: fingerprintAll(findings) };
  };

  it('row 4: two long pointers that differ only in a lone surrogate are two identities', () => {
    // Codex's repro: through UTF-8, `\ud800` and `\ud801` both became U+FFFD, so the two shared a symbol and fingerprint
    const L = 'x'.repeat(100);
    const catalogOf = (k: string) => ({ a: { [L]: { [k]: { [L]: { m: 'Hi!' } } } } });
    const [a, b] = [read(catalogOf('\ud800')), read(catalogOf('\ud801'))];
    expect(a.findings[0]!.symbol).not.toBe(b.findings[0]!.symbol);
    expect(a.ids.get(a.findings[0]!)!.id).not.toBe(b.ids.get(b.findings[0]!)!.id);
    // the same where the lone surrogate is a level after the first one past the bound, whose hash chains from its parent's,
    // and is no longer in the shown tail
    const deep = (k: string) => read({ x: { [L]: { [L]: { [k]: { [L]: { m: 'Hi!' } } } } } });
    const [c, d] = [deep('\ud800'), deep('\ud801')];
    expect(c.findings[0]!.symbol).not.toBe(d.findings[0]!.symbol);
    expect(c.ids.get(c.findings[0]!)!.id).not.toBe(d.ids.get(d.findings[0]!)!.id);
    // and at the first level past the bound, whose hash is of the whole pointer, in one catalog
    const one = read({ [`${'k'.repeat(198)}\ud800`]: 'Hi!', [`${'k'.repeat(198)}\ud801`]: 'Yo!' });
    expect(new Set(one.findings.map((f) => f.symbol)).size).toBe(2);
    expect(new Set(one.findings.map((f) => one.ids.get(f)!.id)).size).toBe(2);
  });

  it("row 11: a shortened pointer's ends never split a surrogate pair; its identity is the hash of the whole", () => {
    // the confirm's repro: the tail kept the last 78 code units, which began with the low half of the emoji
    const { findings, ids } = read({ y: { [`${'c'.repeat(150)}😀${'d'.repeat(77)}`]: 'Yo!' } });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.symbol!.isWellFormed(), findings[0]!.symbol).toBe(true);
    expect(findings[0]!.message.isWellFormed(), findings[0]!.message).toBe(true);
    expect(findings[0]!.symbol!.replace(/sha256:[0-9a-f]{64}/, 'H')).toBe(`/y/…/…😀${'d'.repeat(77)} (H)`);
    // its identity is the hash of the whole pointer, which moving the cut leaves as it was: the same hash as with the
    // round-15 row 4 encoding and the cut where it was (only the shown text, and so the fingerprint, moves by one code unit)
    expect(/\((sha256:[0-9a-f]{64})\)$/.exec(findings[0]!.symbol!)?.[1]).toBe(HASH_R11);
    expect(ids.get(findings[0]!)!.identity).toMatchObject({ symbol: findings[0]!.symbol, occurrence: 0 });
    // a head cut the same way: one long first segment, the emoji astride its 79th code unit
    const head = read({ [`${'c'.repeat(77)}😀${'d'.repeat(150)}`]: { z: 'Hi!' } });
    expect(head.findings[0]!.symbol!.isWellFormed(), head.findings[0]!.symbol).toBe(true);
    expect(head.findings[0]!.message.isWellFormed()).toBe(true);
    // a well-formed pointer is never cut into an ill-formed one, at every cut position
    for (let n = 70; n < 85; n++) {
      const at = read({ [`${'c'.repeat(n)}😀${'d'.repeat(250 - n)}`]: { z: 'Hi!' }, y: { [`${'c'.repeat(250 - n)}😀${'d'.repeat(n)}`]: 'Yo!' } });
      for (const f of at.findings) expect(f.symbol!.isWellFormed() && f.message.isWellFormed(), `${n}: ${f.symbol}`).toBe(true);
    }
  });
});

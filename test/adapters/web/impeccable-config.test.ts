// The mirror of impeccable's detector config (src/adapters/web/source/impeccable-config.ts) against the engine's own
// test vectors: impeccable engine-v0.1.16, crates/detect/src/config.rs `mod tests` (globs, colors, normalize,
// detection_extensions). Configs and findings here are test inputs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  canHide, findingValue, GLOB_MAX, globTooLong, hiddenBy, readEffectiveConfig, usesHtmlEngine, type RawFinding,
} from '../../../src/adapters/web/source/impeccable-config.js';
import { engineBinary } from '../../../src/adapters/web/source/impeccable-run.js';
import { tempDir } from '../../helpers/temp.js';
import { limit } from '../../helpers/limits.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
async function configOf(files: Record<string, object>) {
  const root = realpathSync(tempDir('izzy-ds-impeccable-config-'));
  dirs.push(root);
  mkdirSync(path.join(root, '.impeccable'));
  for (const [f, c] of Object.entries(files)) writeFileSync(path.join(root, '.impeccable', f), JSON.stringify(c, null, 2));
  return { root, config: await readEffectiveConfig(root) };
}
const finding = (over: Partial<RawFinding>): RawFinding => ({ antipattern: 'overused-font', file: '/r/src/a.css', snippet: '', ...over });

describe('globs (config.rs tests::globs)', () => {
  it.each([
    ['src/legacy/a.css', 'src/legacy/**', true],
    ['/abs/src/demo.css', 'demo.css', true],
    ['src/a.css', 'src/*.scss', false],
    ['a.scss', '*.{css,scss}', true],
  ])('%s against %s', async (file, glob, hidden) => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreFiles: [glob] } } });
    expect(hiddenBy(config, finding({ file: path.isAbsolute(file) ? file : path.join(root, file) }), root)?.kind).toBe(hidden ? 'ignoreFiles' : undefined);
  });

  it('skips a glob the regex engine rejects, as the engine does', async () => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreFiles: ['{*.css}', 'src/**/x.css'] } } });
    expect(canHide(config.ignoreFiles[0]!)).toBe(false);
    expect(hiddenBy(config, finding({ file: path.join(root, 'a.css') }), root)).toBeUndefined();
    expect(hiddenBy(config, finding({ file: path.join(root, 'src/a/b/x.css') }), root)?.kind).toBe('ignoreFiles');
  });
});

describe('ignore globs match in linear time, where a backtracking regex would stall the run', () => {
  // test inputs: a glob whose regex translation backtracks exponentially on a long run of `a`
  const pathological = '*a'.repeat(32) + 'b';
  const timed = <T>(f: () => T): { value: T; ms: number } => {
    const t0 = performance.now();
    const value = f();
    return { value, ms: performance.now() - t0 };
  };

  it('an ignoreFiles glob against a 42-`a` file name', async () => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreFiles: [pathological] } } });
    const miss = timed(() => hiddenBy(config, finding({ file: path.join(root, 'src', 'a'.repeat(42)) }), root));
    expect(miss.value).toBeUndefined();
    expect(miss.ms).toBeLessThan(50);
    const hit = timed(() => hiddenBy(config, finding({ file: path.join(root, 'src', `${'a'.repeat(42)}b`) }), root));
    expect(hit.value?.kind).toBe('ignoreFiles');
    expect(hit.ms).toBeLessThan(50);
  });

  // the matcher's cost is the text times the pattern, so a huge glob stalls each finding it is tried against
  it('a glob longer than 4096 code points matches nothing, and costs nothing', async () => {
    const huge = '**/'.repeat(100000) + 'x';
    const { root, config } = await configOf({
      'config.json': { detector: { ignoreFiles: [huge], ignoreValues: [{ rule: 'overused-font', value: '*', files: [huge] }] } },
    });
    const run = timed(() => hiddenBy(config, finding({ file: path.join(root, 'src/x') }), root));
    expect(run.value).toBeUndefined();
    expect(run.ms).toBeLessThan(50);
    // the cap counts code points: 4096 astral characters (8192 UTF-16 units) are within it, one more is not
    expect(GLOB_MAX).toBe(4096);
    expect(globTooLong('\u{1F600}'.repeat(4096))).toBe(false);
    expect(globTooLong('\u{1F600}'.repeat(4097))).toBe(true);
    // at the cap a glob still matches; past it, the same match is never tried
    const at = `{a.css,${'z'.repeat(4096 - 8)}}`;
    const past = `{a.css,${'z'.repeat(4096 - 7)}}`;
    expect([[...at].length, [...past].length]).toEqual([4096, 4097]);
    const both = await configOf({ 'config.json': { detector: { ignoreFiles: [at, past] } } });
    expect(hiddenBy(both.config, finding({ file: path.join(both.root, 'a.css') }), both.root)).toMatchObject({ kind: 'ignoreFiles', glob: at });
    const only = await configOf({ 'config.json': { detector: { ignoreFiles: [past] } } });
    expect(hiddenBy(only.config, finding({ file: path.join(only.root, 'a.css') }), only.root)).toBeUndefined();
  });

  it("an ignoreValues entry's files glob, tried against every trailing run of segments", async () => {
    const { root, config } = await configOf({
      'config.json': { detector: { ignoreValues: [{ rule: 'overused-font', value: '*', files: [pathological] }] } },
    });
    const deep = path.join(root, ...Array.from({ length: 8 }, () => 'a'.repeat(42)));
    const miss = timed(() => hiddenBy(config, finding({ file: deep }), root));
    expect(miss.value).toBeUndefined();
    expect(miss.ms).toBeLessThan(50);
  });
});

describe("ignoreFiles globs agree with the engine's own matcher (impeccable 0.1.16)", () => {
  // Each glob is a test input. The engine translates it to a regex for Rust's regex crate (config.rs glob_to_regex):
  // nested repetition inside {…} compiles there, a lone quantifier or `{` doesn't. Every file holds `font-family: Inter`.
  it.each<[string, string[]]>([
    ['src/legacy/**', ['src/legacy/a.css', 'src/a.css']],
    ['demo.css', ['src/demo.css', 'demo2.css']],
    ['src/*.scss', ['src/a.css', 'src/a.scss']],
    ['*.{css,scss}', ['a.scss', 'a.less']],
    ['{a**.css,zzz}', ['aa.css', 'b.css']],
    ['{a?*.css,zzz}', ['aa.css', 'b.css']],
    ['{a*?.css,zzz}', ['aa.css', 'b.css']],
    ['{a??.css,zzz}', ['a.css', 'aa.css', 'b.css']],
    ['{x???.css,zzz}', ['x.css', 'xx.css']],
    ['{*a.css,zzz}', ['a.css', 'b.css']],
    ['{a{.css,zzz}', ['a.css', 'b.css']],
    ['{a.css,b.css', ['a.css', 'b.css']],
    ['*a*.css', ['xay.css', 'b.css']],
    ['src/**/x.css', ['src/a/b/x.css', 'src/x.css', 'x.css']],
    ['**x.css', ['src/a/x.css', 'ax.css', 'a.css']],
    ['{,a}b.css', ['b.css', 'ab.css', 'cb.css']],
    ['a?c.css', ['abc.css', 'a/c.css']],
    ['}a.css', ['}a.css', 'a.css']],
    ['{a}*.css', ['ab.css', 'b.css']],
    ['src/*', ['src/a.css', 'src/b/c.css']],
    ['**', ['a.css']],
    ['{b/c,d}.css', ['b/c.css', 'd.css', 'e.css']],
    ['{é?,zzz}.css', ['é.css', 'éé.css', 'e.css']],
    ['?.css', ['é.css', 'ab.css']],
    ['a.c+ss', ['a.c+ss', 'abcss']],
    [`${'*a'.repeat(32)}b.css`, [`${'a'.repeat(42)}.css`, `${'a'.repeat(42)}b.css`]],
  ])('%s', async (glob, files) => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreFiles: [glob] } } });
    mkdirSync(path.join(root, '.git'));
    for (const f of files) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), '.a { font-family: Inter; }\n');
    }
    const bin = await engineBinary(repoRoot);
    const detect = (extra: string[]) => {
      const out = spawnSync(bin, ['detect', '--json', '--no-inline-ignores', ...extra, ...files], { cwd: root, encoding: 'utf8' });
      return new Set((JSON.parse(out.stdout) as RawFinding[]).filter((f) => f.antipattern === 'overused-font').map((f) => f.file));
    };
    const all = [...detect(['--no-config'])];
    expect(all.length).toBe(files.length); // the engine scans every file without the config
    const kept = detect([]);
    const engine = all.map((f) => [path.relative(root, f), !kept.has(f)]);
    const mirror = all.map((f) => [path.relative(root, f), hiddenBy(config, finding({ file: f }), root)?.kind === 'ignoreFiles']);
    expect(mirror).toEqual(engine);
  }, limit(30_000));
});

describe('colors (config.rs tests::colors)', () => {
  it.each([
    ['#fff', 'rgb(255,255,255)'],
    ['rgb(255 255 255 / 50%)', 'rgba(255, 255, 255, 0.5)'],
    ['hsl(0, 0%, 100%)', '#ffffff'],
    ['#ffffff', 'rgb(255,255,255)'],
  ])('an ignoreValues entry %s hides design-system-color %s', async (value, found) => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreValues: [{ rule: 'design-system-color', value }] } } });
    expect(hiddenBy(config, finding({ antipattern: 'design-system-color', ignoreValue: found }), root)?.kind).toBe('ignoreValues');
  });

  it('compares colours only for design-system-color', async () => {
    const { root, config } = await configOf({ 'config.json': { detector: { ignoreValues: [{ rule: 'design-system-font', value: '#fff' }] } } });
    expect(hiddenBy(config, finding({ antipattern: 'design-system-font', ignoreValue: '#ffffff' }), root)).toBeUndefined();
  });
});

describe('values (config.rs tests::normalize)', () => {
  it("normalises an entry's value and a finding's", () => {
    expect(findingValue(finding({ ignoreValue: " 'Open+Sans' " }))).toBe('open sans');
    expect(findingValue(finding({ snippet: 'https://fonts.googleapis.com/css2?family=Open%20Sans' }))).toBe('open sans');
    expect(findingValue(finding({ snippet: '?family=bad%zz' }))).toBe('bad%zz');
    expect(findingValue(finding({ snippet: 'font-family: "Inter", sans-serif' }))).toBe('inter');
    expect(findingValue(finding({ antipattern: 'side-tab', ignoreValue: 'x' }))).toBe(''); // no value to name
  });

  it('needs files for a `*` value, and scopes an entry to the files it names', async () => {
    const { root, config } = await configOf({
      'config.json': { detector: { ignoreValues: [{ rule: 'side-tab', value: '*' }, { rule: 'overused-font', value: '*', files: ['legacy/**'] }] } },
    });
    expect(hiddenBy(config, finding({ antipattern: 'side-tab' }), root)).toBeUndefined();
    expect(hiddenBy(config, finding({ file: path.join(root, 'src/legacy/a.css') }), root)?.kind).toBe('ignoreValues'); // a trailing run of segments
    expect(hiddenBy(config, finding({ file: path.join(root, 'src/a.css') }), root)).toBeUndefined();
  });
});

describe('extensions (config.rs tests::detection_extensions)', () => {
  it('merges config.local.json over config.json, in place', async () => {
    const { config } = await configOf({
      'config.json': { detector: { extensions: [{ ext: '.html.erb', engine: 'html' }, 'blade.php'] } },
      'config.local.json': { detector: { extensions: [{ ext: '.html.erb', engine: 'text' }] } },
    });
    expect(config.extensions.map(({ ext, engine, at }) => [ext, engine, at?.file])).toEqual([
      ['.html.erb', 'text', '.impeccable/config.local.json'], ['.blade.php', 'html', '.impeccable/config.json'],
    ]);
    expect(usesHtmlEngine('/r/a.html.erb', config.extensions)).toBe(false);
    expect(usesHtmlEngine('/r/a.blade.php', config.extensions)).toBe(true);
    expect(usesHtmlEngine('/r/a.htm', [])).toBe(true);
  });
});

describe('the merge', () => {
  it('appends ignoreRules across sections and files, deduplicated by text, each at its first entry', async () => {
    const { config } = await configOf({
      'config.json': { hook: { ignoreRules: ['Side-Tab'] }, detector: { ignoreRules: ['Side-Tab', 'overused-font'] } },
      'config.local.json': { detector: { ignoreRules: ['overused-font', 5] } },
    });
    expect(config.ignoreRules.map((e) => [e.rule, e.at.file, e.at.selector, e.at.line])).toEqual([
      ['side-tab', '.impeccable/config.json', 'hook.ignoreRules[0]', 4],
      ['overused-font', '.impeccable/config.json', 'detector.ignoreRules[1]', 10],
      ['5', '.impeccable/config.local.json', 'detector.ignoreRules[1]', 5],
    ]);
  });

  it('replaces an ignoreValues entry with the same rule, value and files in place, reason included', async () => {
    const { config } = await configOf({
      'config.json': { detector: { ignoreValues: [{ rule: 'overused-font', value: 'Inter', files: ['b', 'a'] }, { rule: 'bounce-easing', value: 'x' }] } },
      'config.local.json': { detector: { ignoreValues: [{ rule: 'OVERUSED-FONT', value: ' inter ', files: ['a', 'b'], reason: 'brand font' }] } },
    });
    expect(config.ignoreValues.map((e) => [e.rule, e.value, e.reason, e.at.file])).toEqual([
      ['overused-font', 'inter', 'brand font', '.impeccable/config.local.json'],
      ['bounce-easing', 'x', undefined, '.impeccable/config.json'],
    ]);
  });

  it('ignores a config file that is not a JSON object, and every key outside hook and detector', async () => {
    const root = realpathSync(tempDir('izzy-ds-impeccable-config-'));
    dirs.push(root);
    mkdirSync(path.join(root, '.impeccable'));
    writeFileSync(path.join(root, '.impeccable/config.json'), '["not", "an object"]');
    writeFileSync(path.join(root, '.impeccable/config.local.json'), JSON.stringify({ ignoreRules: ['side-tab'], other: { ignoreRules: ['x'] } }));
    expect(await readEffectiveConfig(root)).toEqual({ ignoreRules: [], ignoreFiles: [], ignoreValues: [], designSystemOff: null, extensions: [] });
  });
});

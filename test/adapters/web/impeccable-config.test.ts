// The mirror of impeccable's detector config (src/adapters/web/source/impeccable-config.ts) against the engine's own
// test vectors: impeccable engine-v0.1.16, crates/detect/src/config.rs `mod tests` (globs, colors, normalize,
// detection_extensions). Configs and findings here are test inputs.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  findingValue, globToRegex, hiddenBy, readEffectiveConfig, usesHtmlEngine, type RawFinding,
} from '../../../src/adapters/web/source/impeccable-config.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
async function configOf(files: Record<string, object>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-config-')));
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

  it('skips a glob the regex engine rejects, as the engine does', () => {
    expect(globToRegex('{*.css}')).toBeNull();
    expect(globToRegex('src/**/x.css')!.test('src/a/b/x.css')).toBe(true);
  });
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
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-config-')));
    dirs.push(root);
    mkdirSync(path.join(root, '.impeccable'));
    writeFileSync(path.join(root, '.impeccable/config.json'), '["not", "an object"]');
    writeFileSync(path.join(root, '.impeccable/config.local.json'), JSON.stringify({ ignoreRules: ['side-tab'], other: { ignoreRules: ['x'] } }));
    expect(await readEffectiveConfig(root)).toEqual({ ignoreRules: [], ignoreFiles: [], ignoreValues: [], designSystemOff: null, extensions: [] });
  });
});

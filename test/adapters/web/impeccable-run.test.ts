import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import {
  promote, runImpeccable, sourceFindings, toFinding, type ImpeccableFinding,
} from '../../../src/adapters/web/source/impeccable-run.js';
import type { RenderConfig } from '../../../src/core/types.js';

// test/fixtures/web-impeccable is a test input (see its README.md). The tests below that need another config copy the
// fixture to a temporary directory and write the config as an inline test input.
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-impeccable'));
const repoRoot = path.resolve(import.meta.dirname, '../../..');
const project = (root: string): WebProject => ({ ...classifyProject({}, {}), root, dir: repoRoot });

const item = (over: Partial<ImpeccableFinding>): ImpeccableFinding => ({
  antipattern: 'overused-font', name: 'Overused font', description: 'd', severity: 'warning', category: 'slop',
  file: '/x/a.css', line: 1, snippet: 'font-family: Inter', ...over,
});

describe('promote', () => {
  it('keeps warnings and advisory design-system-* findings, drops other advisories', () => {
    const raw = [
      item({}),
      item({ antipattern: 'design-system-color', severity: 'advisory', advisory: true, ignoreValue: '#777' }),
      item({ antipattern: 'em-dash-overuse', severity: 'advisory', advisory: true }),
    ];
    expect(promote(raw).map((f) => f.antipattern)).toEqual(['overused-font', 'design-system-color']);
  });

  it('keeps a suppression it is given', () => {
    const s = { marker: 'impeccable-config:ignoreRules', reason: 'r' };
    expect(promote([item({ suppression: s })])[0]!.suppression).toEqual(s);
  });
});

describe('toFinding', () => {
  it('maps to web/impeccable/<antipattern>, repo-relative, symbol (file) without a selector', () => {
    const f = toFinding(item({ file: '/r/src/a.css', line: 3 }), '/r');
    expect(f).toMatchObject({
      rule: 'web/impeccable/overused-font', scope: 'web', stage: 'source', file: 'src/a.css', line: 3,
      symbol: '(file)', snippet: 'font-family: Inter',
    });
    expect(toFinding(item({ selector: '.a' }), '/x').symbol).toBe('.a');
  });

  it('sets render and copies suppression', () => {
    const config = { brand: 'izzy' } as unknown as RenderConfig;
    const render = { component: 'Button', state: 'default', config, element: '.a' };
    const s = { marker: 'impeccable-config:ignoreValues', reason: 'r' };
    const f = toFinding(item({ suppression: s }), '/x', render);
    expect(f.render).toEqual(render);
    expect(f.suppression).toEqual(s);
  });
});

describe('runImpeccable on test/fixtures/web-impeccable', () => {
  let raw: ImpeccableFinding[];
  beforeAll(async () => {
    const run = await runImpeccable(project(fixture), [path.join(fixture, 'src/a.css')]);
    expect(run.error).toBeUndefined();
    raw = run.raw;
  }, 60_000);

  it('reports the design-system drift and the overused font', () => {
    const rules = sourceFindings(raw, fixture).map((f) => f.rule).sort();
    expect(rules).toEqual([
      'web/impeccable/design-system-color',
      'web/impeccable/design-system-font',
      'web/impeccable/design-system-radius',
      'web/impeccable/overused-font',
    ]);
  });

  it('reports an inline impeccable-disable-line, never honouring it', () => {
    const f = sourceFindings(raw, fixture).find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(f).toMatchObject({ file: 'src/a.css', line: 1 });
    expect(f.suppression).toEqual({ marker: 'impeccable-disable-line', reason: 'test input' });
  });

  it('reports the config ignoreValues entry as the suppressed finding', () => {
    const f = sourceFindings(raw, fixture).find((x) => x.rule === 'web/impeccable/design-system-color')!;
    expect(f).toMatchObject({
      file: '.impeccable/config.json', line: 4, symbol: 'detector.ignoreValues[0]',
      snippet: '{"rule":"design-system-color","value":"#777","reason":"test input"}',
      message: 'impeccable config hides design-system-color #777; izzy-ds reports the ignore as a suppression',
      suppression: { marker: 'impeccable-config:ignoreValues', reason: 'test input' },
    });
  });

  it('leaves the other design-system findings unsuppressed', () => {
    const f = sourceFindings(raw, fixture).filter((x) => /design-system-(font|radius)$/.test(x.rule));
    expect(f).toHaveLength(2);
    for (const x of f) expect(x.suppression).toBeUndefined();
  });
});

describe('config ignores in a copy of the fixture', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  async function withConfig(detector: object, file = 'config.json') {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-')));
    dirs.push(root);
    cpSync(fixture, root, { recursive: true });
    writeFileSync(path.join(root, '.impeccable', file), JSON.stringify({ detector }, null, 2) + '\n');
    if (file !== 'config.json') rmSync(path.join(root, '.impeccable/config.json'));
    const run = await runImpeccable(project(root), [path.join(root, 'src/a.css')]);
    expect(run.error).toBeUndefined();
    return sourceFindings(run.raw, root);
  }

  it('recovers an ignoreRules finding through the --no-config pass, with its source line', async () => {
    const found = await withConfig({ ignoreRules: ['overused-font'] });
    const f = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(f).toMatchObject({ file: 'src/a.css', line: 1, snippet: 'font-family: Inter' });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:ignoreRules' });
  });

  it('recovers an ignoreValues finding on a rule that is not design-system-*, with its reason', async () => {
    const found = await withConfig({ ignoreValues: [{ rule: 'overused-font', value: 'inter', reason: 'brand font' }] });
    const f = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(f).toMatchObject({ file: 'src/a.css', line: 1 });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:ignoreValues', reason: 'brand font' });
  });

  it('reports an ignoreFiles glob as a finding, and recovers the findings it hides', async () => {
    const found = await withConfig({ ignoreFiles: ['src/*.css'] });
    const entry = found.find((x) => x.rule === 'web/impeccable/ignore-files')!;
    expect(entry).toMatchObject({
      file: '.impeccable/config.json', line: 4, symbol: 'detector.ignoreFiles[0]', snippet: '"src/*.css"',
      message: 'impeccable config hides ignore-files src/*.css; izzy-ds reports the ignore as a suppression',
    });
    expect(entry.suppression).toEqual({ marker: 'impeccable-config:ignoreFiles' });
    const font = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(font).toMatchObject({ file: 'src/a.css', line: 1 });
    expect(font.suppression).toEqual({ marker: 'impeccable-config:ignoreFiles' });
  });

  it('reports an ignoreRules entry naming a design-system rule, and a wildcard, as findings in config.local.json', async () => {
    const found = await withConfig({ ignoreRules: ['design-system-radius', '*'] }, 'config.local.json');
    const entries = found.filter((x) => x.file === '.impeccable/config.local.json');
    expect(entries.map((x) => [x.rule, x.symbol])).toEqual([
      ['web/impeccable/design-system-radius', 'detector.ignoreRules[0]'],
      ['web/impeccable/*', 'detector.ignoreRules[1]'],
    ]);
    for (const e of entries) expect(e.suppression).toEqual({ marker: 'impeccable-config:ignoreRules' });
  });

  it('gives an entry without a reason a suppression without a reason', async () => {
    const found = await withConfig({ ignoreValues: [{ rule: 'design-system-color', value: '#777' }] });
    const f = found.find((x) => x.rule === 'web/impeccable/design-system-color')!;
    expect(f.suppression).toEqual({ marker: 'impeccable-config:ignoreValues' });
    expect(Object.hasOwn(f.suppression!, 'reason')).toBe(false);
  });
});

describe('runImpeccable errors', () => {
  it('a non-existent target gives an error and no findings', async () => {
    const run = await runImpeccable(project(fixture), [path.join(fixture, 'src/missing.css')]);
    expect(run.error).toMatch(/missing\.css/);
    expect(run.raw).toEqual([]);
  }, 60_000);
});

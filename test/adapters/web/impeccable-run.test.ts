import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import {
  IMPECCABLE_BATCH, promote, runImpeccable, sourceFindings, targetBatches, toFinding, type ImpeccableFinding,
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
      message: 'impeccable config hides ignore-files src/*.css; izzy-ds reports the ignore as a suppression; impeccable cannot store a reason here; remove the ignore and use an izzy-ds inline marker with a reason, or izzy-ds check --accept <id> --reason "<who: why>"',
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

  it.each(['config.json', 'config.local.json'])('reports detector.designSystem.enabled: false in %s', async (file) => {
    const found = await withConfig({ designSystem: { enabled: false } }, file);
    const f = found.find((x) => x.rule === 'web/impeccable/design-system-disabled')!;
    expect(f).toMatchObject({
      file: `.impeccable/${file}`, line: 4, symbol: 'detector.designSystem.enabled',
      message: 'impeccable config turns off design-system checks; remove detector.designSystem.enabled: false — izzy-ds checks DESIGN.md drift on every run',
    });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:designSystem' });
    expect(Object.hasOwn(f.suppression!, 'reason')).toBe(false);
  });

  it('does not report designSystem.enabled: true', async () => {
    const found = await withConfig({ designSystem: { enabled: true } });
    expect(found.some((x) => x.rule === 'web/impeccable/design-system-disabled')).toBe(false);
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

describe('runImpeccable timeout', () => {
  const dirs: string[] = [];
  let pids: number[] = [];
  afterEach(() => {
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    pids = [];
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  // A killed process whose parent is gone is reparented to PID 1; in a container whose PID 1 doesn't reap (CI's
  // Playwright image), it stays a zombie, which `kill(pid, 0)` still finds. A zombie runs nothing, so it counts as gone.
  const zombie = (pid: number) => {
    if (process.platform !== 'linux') return false;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z';
    } catch {
      return false;
    }
  };
  const gone = (pid: number) => {
    try { process.kill(pid, 0); return zombie(pid); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
  };

  it('kills the engine and its grandchild and names the timeout', async () => {
    // Test input: a stub impeccable whose bin spawns a grandchild `sleep 300`, records both pids and sleeps.
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-stub-')));
    dirs.push(root);
    const pkg = path.join(root, 'node_modules/impeccable');
    mkdirSync(path.join(pkg, 'cli/bin'), { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'impeccable', version: '0.0.0', bin: { impeccable: 'cli/bin/cli.js' } }));
    writeFileSync(path.join(pkg, 'cli/bin/cli.js'), `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const g = spawn('sleep', ['300'], { stdio: 'ignore' });
writeFileSync('pids.json', JSON.stringify([process.pid, g.pid]));
setInterval(() => {}, 1000);
`);
    const run = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')], { timeoutMs: 1500 });
    expect(existsSync(path.join(root, 'pids.json'))).toBe(true);
    pids = JSON.parse(readFileSync(path.join(root, 'pids.json'), 'utf8')) as number[];
    expect(run.error).toBe('impeccable timed out after 1.5 s');
    expect(run.raw).toEqual([]);
    for (let i = 0; i < 40 && !pids.every(gone); i++) await new Promise((r) => setTimeout(r, 50)); // init reaps the killed processes
    expect(pids.map(gone)).toEqual([true, true]);
  }, 20_000);
});

describe('impeccable targets in batches', () => {
  it('splits targets by count and by argv length, an oversized target alone', () => {
    expect(targetBatches(['a', 'bb', 'ccc', 'd', 'e'], { files: 2, chars: 1000 })).toEqual([['a', 'bb'], ['ccc', 'd'], ['e']]);
    // each target costs its length plus one separator
    expect(targetBatches(['aaa', 'bbb', 'c', 'dddddddddd'], { files: 100, chars: 8 })).toEqual([['aaa', 'bbb'], ['c'], ['dddddddddd']]);
    expect(targetBatches([], IMPECCABLE_BATCH)).toEqual([]);
    expect(IMPECCABLE_BATCH.files).toBeGreaterThan(0);
    expect(IMPECCABLE_BATCH.chars).toBeLessThanOrEqual(128 * 1024); // well under ARG_MAX on macOS and Linux
  });

  it('runs one impeccable per batch and merges what they find', async () => {
    // Test input: a stub impeccable that logs the targets of each run and reports one finding per target.
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-batch-')));
    try {
      const pkg = path.join(root, 'node_modules/impeccable');
      mkdirSync(path.join(pkg, 'cli/bin'), { recursive: true });
      writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'impeccable', version: '0.0.0', bin: { impeccable: 'cli/bin/cli.js' } }));
      writeFileSync(path.join(pkg, 'cli/bin/cli.js'), `
const { appendFileSync } = require('node:fs');
const targets = process.argv.slice(2).filter((a) => !a.startsWith('-') && a !== 'detect');
appendFileSync('runs.log', JSON.stringify(targets) + '\\n');
process.stdout.write(JSON.stringify(targets.map((file) => ({ antipattern: 'stub', name: 'Stub', description: 'd', severity: 'warning', category: 'slop', file, line: 1, snippet: 's' }))));
process.exit(2);
`);
      const targets = ['a.css', 'b.css', 'c.css', 'd.css', 'e.css'].map((f) => path.join(root, f));
      for (const t of targets) writeFileSync(t, '/* test input */\n');
      const run = await runImpeccable({ ...project(root), dir: root }, targets, { batch: { files: 2, chars: IMPECCABLE_BATCH.chars } });
      expect(run.error).toBeUndefined();
      const runs = readFileSync(path.join(root, 'runs.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
      expect(runs.map((r) => r.length)).toEqual([2, 2, 1]);
      expect(run.raw.map((f) => f.file)).toEqual(targets);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});

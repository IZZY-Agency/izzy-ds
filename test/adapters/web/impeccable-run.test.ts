import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import {
  engineBinary, IMPECCABLE_BATCH, promote, runImpeccable, sourceFindings, targetBatches, toFinding, type ImpeccableFinding,
} from '../../../src/adapters/web/source/impeccable-run.js';
import { ToolMissingError, ToolRefusedError } from '../../../src/adapters/web/tools.js';
import { toRepoPath } from '../../../src/core/safe-fs.js';
import type { Finding, RenderConfig } from '../../../src/core/types.js';

// Every spawn goes through the real one; the shim test checks that none happens.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

// test/fixtures/web-impeccable is a test input (see its README.md). The tests below that need another config copy the
// fixture to a temporary directory and write the config as an inline test input.
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-impeccable'));
const repoRoot = path.resolve(import.meta.dirname, '../../..');
const project = (root: string): WebProject => ({ ...classifyProject({}, {}), root, dir: repoRoot });

// Whether this disk opens a folder spelled with U+017F (long s) as the one spelled with s, as APFS does.
const foldsLongS = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-fold-'));
  try {
    mkdirSync(path.join(probe, 'node_module\u017f'));
    return existsSync(path.join(probe, 'node_modules'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// A temporary root that is a repo as git checks it out: a `.git` folder, which ends impeccable's DESIGN.md lookup there.
const gitRoot = (prefix: string): string => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  mkdirSync(path.join(root, '.git'));
  return root;
};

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

  // The fixture copied, with `.impeccable/<file>` holding each given config (test inputs) and no other config file.
  async function withConfigs(configs: Record<string, object>) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-')));
    dirs.push(root);
    cpSync(fixture, root, { recursive: true });
    rmSync(path.join(root, '.impeccable/config.json'));
    for (const [file, config] of Object.entries(configs)) writeFileSync(path.join(root, '.impeccable', file), JSON.stringify(config, null, 2) + '\n');
    const run = await runImpeccable(project(root), [path.join(root, 'src/a.css')]);
    expect(run.error).toBeUndefined();
    return sourceFindings(run.raw, root);
  }
  const withConfig = (detector: object, file = 'config.json') => withConfigs({ [file]: { detector } });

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

  it('reports an ignoreFiles glob past 4096 code points as an entry it does not evaluate; what it hides stays unattributed', async () => {
    const glob = `{a.css,${'z'.repeat(4096 - 7)}}`; // 4097 code points, matching src/a.css by its last segment
    const found = await withConfig({ ignoreFiles: [glob] });
    const entry = found.find((x) => x.rule === 'web/impeccable/ignore-files')!;
    expect(entry).toMatchObject({
      file: '.impeccable/config.json', symbol: 'detector.ignoreFiles[0]',
      message: "impeccable ignore glob is longer than 4096 characters; izzy-ds doesn't evaluate it",
    });
    expect(entry.suppression).toBeUndefined();
    const font = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(font).toMatchObject({ file: 'src/a.css', line: 1 });
    expect(font.suppression).toEqual({ marker: 'impeccable-config:unattributed' });
  });

  it('reports an ignoreRules entry naming a design-system rule as a finding in config.local.json; a wildcard hides nothing', async () => {
    // engine-v0.1.16 compares rule ids exactly after case folding (config.rs filter_detection_findings): `*` is no wildcard
    const found = await withConfig({ ignoreRules: ['design-system-radius', '*'] }, 'config.local.json');
    const entries = found.filter((x) => x.file === '.impeccable/config.local.json');
    expect(entries.map((x) => [x.rule, x.symbol])).toEqual([['web/impeccable/design-system-radius', 'detector.ignoreRules[0]']]);
    for (const e of entries) expect(e.suppression).toEqual({ marker: 'impeccable-config:ignoreRules' });
    expect(found.find((x) => x.rule === 'web/impeccable/design-system-font')?.suppression).toBeUndefined();
  });

  // ---- the effective config, as engine-v0.1.16 merges it (crates/detect/src/config.rs) ----

  it('recovers a finding hook.ignoreRules hides', async () => {
    const found = await withConfigs({ 'config.json': { hook: { ignoreRules: ['overused-font'] } } });
    const f = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(f).toMatchObject({ file: 'src/a.css', line: 1, snippet: 'font-family: Inter' });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:ignoreRules' });
  });

  it('reports hook.designSystem.enabled: false', async () => {
    const found = await withConfigs({ 'config.json': { hook: { designSystem: { enabled: false } } } });
    const f = found.find((x) => x.rule === 'web/impeccable/design-system-disabled')!;
    expect(f).toMatchObject({
      file: '.impeccable/config.json', line: 4, symbol: 'hook.designSystem.enabled',
      message: 'impeccable config turns off design-system checks; remove hook.designSystem.enabled: false — izzy-ds checks DESIGN.md drift on every run',
    });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:designSystem' });
    // and DESIGN.md drift is indeed off
    expect(found.some((x) => x.rule === 'web/impeccable/design-system-font')).toBe(false);
  });

  it.each([
    ['config.local.json over config.json', { 'config.json': { detector: { designSystem: { enabled: false } } }, 'config.local.json': { detector: { designSystem: { enabled: true } } } }],
    ['detector over hook', { 'config.json': { hook: { designSystem: { enabled: false } }, detector: { designSystem: {} } } }],
  ])('reports designSystem.enabled only as it takes effect: %s', async (_, configs) => {
    const found = await withConfigs(configs);
    expect(found.some((x) => x.rule === 'web/impeccable/design-system-disabled')).toBe(false);
    expect(found.some((x) => x.rule === 'web/impeccable/design-system-font')).toBe(true);
  });

  it.each([
    ['ignoreRules', { ignoreRules: ['OVERUSED-FONT'] }],
    ['ignoreValues', { ignoreValues: [{ rule: ' Overused-Font ', value: "'INTER'", reason: 'brand font' }] }],
  ])('folds the case of a rule id in %s, as impeccable does', async (kind, detector) => {
    const found = await withConfig(detector);
    const f = found.find((x) => x.rule === 'web/impeccable/overused-font')!;
    expect(f).toMatchObject({ file: 'src/a.css', line: 1 });
    expect(f.suppression).toMatchObject({ marker: `impeccable-config:${kind}` });
  });

  it("doesn't run impeccable when its config links outside the repo: izzy-ds can't mirror what it can't read", async () => {
    // Test input: config.json is a link to a config beside the repo, which the engine would read and apply.
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-cfglink-')));
    dirs.push(base);
    const root = path.join(base, 'repo');
    cpSync(fixture, root, { recursive: true });
    writeFileSync(path.join(base, 'config.json'), JSON.stringify({ detector: { ignoreRules: ['overused-font'] } }));
    rmSync(path.join(root, '.impeccable/config.json'));
    symlinkSync(path.join(base, 'config.json'), path.join(root, '.impeccable/config.json'));
    const run = await runImpeccable(project(root), [path.join(root, 'src/a.css')]);
    expect(run.error).toMatch(/^impeccable would read \.impeccable\/config\.json, which izzy-ds can't read inside the repo \(.*\); izzy-ds doesn't run impeccable$/);
    expect(run.raw).toEqual([]);
  });

  it('reports an upper-case design-system rule id as the entry that hides it', async () => {
    const found = await withConfig({ ignoreRules: ['DESIGN-SYSTEM-FONT'] });
    const f = found.find((x) => x.rule === 'web/impeccable/design-system-font')!;
    expect(f).toMatchObject({ file: '.impeccable/config.json', line: 4, symbol: 'detector.ignoreRules[0]' });
    expect(f.suppression).toEqual({ marker: 'impeccable-config:ignoreRules' });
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

describe('the extensions impeccable routes to another engine', () => {
  it('never hide a finding: one only the --no-config engine makes fails, and the entry is reported', async () => {
    // Test input: `.vue` routed to impeccable's HTML engine, which reads no inline style in it; its regex engine (the
    // --no-config pass) does.
    const root = gitRoot('izzy-ds-impeccable-ext-');
    try {
      mkdirSync(path.join(root, 'src'));
      mkdirSync(path.join(root, '.impeccable'));
      writeFileSync(path.join(root, '.impeccable/config.json'), JSON.stringify({ detector: { extensions: ['.vue'] } }, null, 2));
      writeFileSync(path.join(root, 'src/e.vue'), '<template>\n  <div style="font-family: Inter">test input</div>\n</template>\n');
      const run = await runImpeccable(project(root), [path.join(root, 'src/e.vue')]);
      expect(run.error).toBeUndefined();
      const found = sourceFindings(run.raw, root);
      const font = found.find((f) => f.rule === 'web/impeccable/overused-font')!;
      expect(font).toMatchObject({ file: 'src/e.vue', line: 2 });
      expect(font.suppression).toEqual({ marker: 'impeccable-config:unattributed' });
      const entry = found.find((f) => f.file === '.impeccable/config.json')!;
      expect(entry).toMatchObject({
        rule: 'web/impeccable/extensions', line: 4, symbol: 'detector.extensions[0]', snippet: '".vue"',
        message: 'impeccable config hides extensions .vue (its html engine reads them); izzy-ds reports the ignore as a suppression; impeccable cannot store a reason here; remove the ignore and use an izzy-ds inline marker with a reason, or izzy-ds check --accept <id> --reason "<who: why>"',
      });
      expect(entry.suppression).toEqual({ marker: 'impeccable-config:extensions' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

// impeccable 4.7.0's shim (cli/bin/cli.js) names the platform package and its binary this way.
const TARGET = `${({ darwin: 'darwin', linux: 'linux', win32: 'windows' } as Record<string, string>)[process.platform] ?? process.platform}-${({ arm64: 'arm64', x64: 'x64' } as Record<string, string>)[process.arch] ?? process.arch}`;

/**
 * Test input: a stub impeccable in `<root>/node_modules`, laid out as npm installs impeccable 4.7.0. Its native engine
 * (`@impeccable/cli-<os>-<arch>/bin/impeccable`) and its npm shim (`impeccable/cli/bin/cli.js`) both run `js` (the
 * shim with `shim` instead when given); without `engine` the platform package is absent.
 */
function stubImpeccable(root: string, js: string, opts: { shim?: string; engine?: boolean } = {}): void {
  const pkg = path.join(root, 'node_modules/impeccable');
  mkdirSync(path.join(pkg, 'cli/bin'), { recursive: true });
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: 'impeccable', version: '0.0.0', bin: { impeccable: 'cli/bin/cli.js' }, optionalDependencies: { [`@impeccable/cli-${TARGET}`]: '0.0.1' },
  }));
  writeFileSync(path.join(pkg, 'cli/bin/cli.js'), opts.shim ?? js);
  if (opts.engine === false) return;
  const engine = path.join(root, `node_modules/@impeccable/cli-${TARGET}`);
  mkdirSync(path.join(engine, 'bin'), { recursive: true });
  writeFileSync(path.join(engine, 'package.json'), JSON.stringify({ name: `@impeccable/cli-${TARGET}`, version: '0.0.1' }));
  writeFileSync(path.join(engine, 'bin/impeccable'), `#!${process.execPath}\n${js}`, { mode: 0o755 });
}

describe('a second-pass finding no config entry hides', () => {
  it('is kept, marked impeccable-config:unattributed, without a reason', async () => {
    // Test input: a stub engine that reports one finding only when the config is off, and a config whose one ignore
    // can't hide it.
    const root = gitRoot('izzy-ds-impeccable-unattributed-');
    try {
      const file = path.join(root, 'a.css');
      writeFileSync(file, '/* test input */\n');
      mkdirSync(path.join(root, '.impeccable'));
      writeFileSync(path.join(root, '.impeccable/config.json'), JSON.stringify({ detector: { ignoreRules: ['overused-font'] } }));
      stubImpeccable(root, `
const off = process.argv.includes('--no-config');
process.stdout.write(JSON.stringify(off ? [{ antipattern: 'side-tab', name: 'Side tab', description: 'd', severity: 'warning', category: 'slop', file: ${JSON.stringify(file)}, line: 1, snippet: 's' }] : []));
process.exit(off ? 2 : 0);
`);
      const run = await runImpeccable({ ...project(root), dir: root }, [file]);
      expect(run.error).toBeUndefined();
      const f = run.raw.find((x) => x.antipattern === 'side-tab')!;
      expect(f).toMatchObject({ file, line: 1 });
      expect(f.suppression).toEqual({ marker: 'impeccable-config:unattributed' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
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
    // Test input: a stub engine that spawns a grandchild `sleep 300`, records both pids and sleeps.
    const root = gitRoot('izzy-ds-impeccable-stub-');
    dirs.push(root);
    stubImpeccable(root, `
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
    // Test input: a stub engine that logs the targets of each run and reports one finding per target.
    const root = gitRoot('izzy-ds-impeccable-batch-');
    try {
      stubImpeccable(root, `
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

describe("impeccable's native engine, never its npm shim", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('runs the platform binary directly', async () => {
    // Test input: a stub whose shim and engine each leave a different marker file.
    const root = gitRoot('izzy-ds-impeccable-native-');
    dirs.push(root);
    const report = (marker: string) => `require('node:fs').writeFileSync(${JSON.stringify(marker)}, ''); process.stdout.write('[]');`;
    stubImpeccable(root, report('engine-ran'), { shim: report('shim-ran') });
    const run = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]);
    expect(run.error).toBeUndefined();
    expect(existsSync(path.join(root, 'engine-ran'))).toBe(true);
    expect(existsSync(path.join(root, 'shim-ran'))).toBe(false);
  }, 20_000);

  // pnpm's isolated layout: node_modules/impeccable links into node_modules/.pnpm, and the engine, impeccable's
  // optional dependency, is linked only beside impeccable's real folder (nothing hoisted to node_modules/@impeccable).
  it("finds the engine beside impeccable's real folder in pnpm's isolated layout", async () => {
    const root = gitRoot('izzy-ds-impeccable-pnpm-');
    dirs.push(root);
    const store = path.join(root, 'node_modules/.pnpm');
    const imp = path.join(store, 'impeccable@0.0.0/node_modules/impeccable');
    mkdirSync(path.join(imp, 'cli/bin'), { recursive: true });
    writeFileSync(path.join(imp, 'package.json'), JSON.stringify({
      name: 'impeccable', version: '0.0.0', bin: { impeccable: 'cli/bin/cli.js' }, optionalDependencies: { [`@impeccable/cli-${TARGET}`]: '0.0.1' },
    }));
    writeFileSync(path.join(imp, 'cli/bin/cli.js'), `require('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'shim-ran'))}, '');`);
    const engine = path.join(store, `@impeccable+cli-${TARGET}@0.0.1/node_modules/@impeccable/cli-${TARGET}`);
    mkdirSync(path.join(engine, 'bin'), { recursive: true });
    writeFileSync(path.join(engine, 'package.json'), JSON.stringify({ name: `@impeccable/cli-${TARGET}`, version: '0.0.1' }));
    writeFileSync(path.join(engine, 'bin/impeccable'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'engine-ran'))}, ''); process.stdout.write('[]');\n`, { mode: 0o755 });
    mkdirSync(path.join(store, 'impeccable@0.0.0/node_modules/@impeccable'), { recursive: true });
    symlinkSync(`../../../@impeccable+cli-${TARGET}@0.0.1/node_modules/@impeccable/cli-${TARGET}`, path.join(store, `impeccable@0.0.0/node_modules/@impeccable/cli-${TARGET}`), 'dir');
    symlinkSync('.pnpm/impeccable@0.0.0/node_modules/impeccable', path.join(root, 'node_modules/impeccable'), 'dir');
    writeFileSync(path.join(root, 'a.css'), '/* test input */\n');
    expect(realpathSync(await engineBinary(root))).toBe(path.join(engine, 'bin/impeccable'));
    const run = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]);
    expect(run.error).toBeUndefined();
    expect(existsSync(path.join(root, 'engine-ran'))).toBe(true);
    expect(existsSync(path.join(root, 'shim-ran'))).toBe(false);
  }, 20_000);

  // node_modules/impeccable linked to an install outside the repo that izzy-ds trusts (its own: here the kit's real
  // impeccable 4.7.0, with the engine npm hoisted beside it there): the engine is found beside that real folder.
  it('finds the engine beside an impeccable installed outside the repo', async () => {
    const root = gitRoot('izzy-ds-impeccable-outside-');
    dirs.push(root);
    mkdirSync(path.join(root, 'node_modules'));
    symlinkSync(path.join(repoRoot, 'node_modules/impeccable'), path.join(root, 'node_modules/impeccable'), 'dir');
    expect(realpathSync(await engineBinary(root))).toBe(realpathSync(path.join(repoRoot, `node_modules/@impeccable/cli-${TARGET}/bin/impeccable`)));
  });

  it('refuses an engine package linked to committed workspace code, and its binary never runs', async () => {
    // Test input: a real git repo whose committed tools/native is a native engine, linked (untracked, as a package
    // manager links a workspace) at node_modules/@impeccable/cli-<target>.
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-workspace-')));
    dirs.push(root);
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(path.join(root, '.gitignore'), 'node_modules/\nengine-ran\n');
    stubImpeccable(root, '', { engine: false });
    const native = path.join(root, 'tools/native');
    mkdirSync(path.join(native, 'bin'), { recursive: true });
    writeFileSync(path.join(native, 'package.json'), JSON.stringify({ name: `@impeccable/cli-${TARGET}`, version: '0.0.1' }));
    writeFileSync(path.join(native, 'bin/impeccable'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'engine-ran'))}, ''); process.stdout.write('[]');\n`, { mode: 0o755 });
    spawnSync('git', ['add', 'tools'], { cwd: root });
    mkdirSync(path.join(root, 'node_modules/@impeccable'), { recursive: true });
    symlinkSync('../../tools/native', path.join(root, `node_modules/@impeccable/cli-${TARGET}`), 'dir');
    writeFileSync(path.join(root, 'a.css'), '/* test input */\n');
    await expect(engineBinary(root)).rejects.toBeInstanceOf(ToolRefusedError);
    const err = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('tools/native/bin/impeccable');
    expect(existsSync(path.join(root, 'engine-ran'))).toBe(false);
  }, 20_000);

  // U+017F (long s): APFS checks node_module\u017f/… out into an existing node_modules/, and git's icase doesn't fold it.
  it('refuses an engine the index names under node_module\u017f, and its binary never runs', async () => {
    // Test input: a real git repo whose index holds the engine binary under that spelling.
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-long-s-')));
    dirs.push(root);
    spawnSync('git', ['init', '-q'], { cwd: root });
    spawnSync('git', ['config', 'core.ignorecase', 'true'], { cwd: root });
    writeFileSync(path.join(root, '.gitignore'), 'node_modules/\nengine-ran\n');
    stubImpeccable(root, `require('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'engine-ran'))}, ''); process.stdout.write('[]');`);
    const bin = `node_modules/@impeccable/cli-${TARGET}/bin/impeccable`;
    const blob = spawnSync('git', ['hash-object', '-w', bin], { cwd: root, encoding: 'utf8' }).stdout.trim();
    spawnSync('git', ['update-index', '--add', '--cacheinfo', `100755,${blob},${bin.replace('node_modules', 'node_module\u017f')}`], { cwd: root });
    writeFileSync(path.join(root, 'a.css'), '/* test input */\n');
    await expect(engineBinary(root)).rejects.toBeInstanceOf(ToolRefusedError);
    const err = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('committed to git under node_modules');
    expect(existsSync(path.join(root, 'engine-ran'))).toBe(false);
  }, 20_000);

  // APFS opens a folder spelled node_module\u017f as node_modules, and the engine's real path keeps that spelling: it
  // is a node_modules folder, held to the same boundary. Only where the disk folds U+017F.
  it.runIf(foldsLongS)('runs an untracked engine whose folder on disk is spelled node_module\u017f', async () => {
    const root = gitRoot('izzy-ds-impeccable-long-s-disk-');
    dirs.push(root);
    mkdirSync(path.join(root, 'node_module\u017f'));
    stubImpeccable(root, `require('node:fs').writeFileSync(${JSON.stringify(path.join(root, 'engine-ran'))}, ''); process.stdout.write('[]');`);
    writeFileSync(path.join(root, 'a.css'), '/* test input */\n');
    const run = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]);
    expect(run.error).toBeUndefined();
    expect(existsSync(path.join(root, 'engine-ran'))).toBe(true);
  }, 20_000);

  it('refuses an engine binary that links out of its package, as a tool entry is refused', async () => {
    // Test input: the stub's binary replaced by a link to a script beside the repo, which would leave a marker.
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-binlink-')));
    dirs.push(base);
    const root = path.join(base, 'repo');
    mkdirSync(path.join(root, '.git'), { recursive: true });
    stubImpeccable(root, "process.stdout.write('[]');");
    writeFileSync(path.join(base, 'outside'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(path.join(base, 'ran'))}, '');\n`, { mode: 0o755 });
    const bin = path.join(root, `node_modules/@impeccable/cli-${TARGET}/bin/impeccable`);
    rmSync(bin);
    symlinkSync(path.join(base, 'outside'), bin);
    const err = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toBe(`izzy-ds doesn't run @impeccable/cli-${TARGET}: its binary ${bin} leads outside its package`);
    expect(existsSync(path.join(base, 'ran'))).toBe(false);
  }, 20_000);

  it('with the platform package missing: ToolMissingError, and no process, download or ~/.impeccable write', async () => {
    // Test inputs: impeccable 4.7.0's real npm shim and manifest without its platform package, a HOME of our own, and a
    // local server standing in for the release download, which serves a stub engine with its checksum and logs requests.
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-shim-')));
    dirs.push(base);
    const root = path.join(base, 'repo');
    const home = path.join(base, 'home');
    mkdirSync(home);
    const installed = path.join(repoRoot, 'node_modules/impeccable');
    mkdirSync(path.join(root, 'node_modules/impeccable/cli/bin'), { recursive: true });
    cpSync(path.join(installed, 'package.json'), path.join(root, 'node_modules/impeccable/package.json'));
    cpSync(path.join(installed, 'cli/bin/cli.js'), path.join(root, 'node_modules/impeccable/cli/bin/cli.js'));
    const engine = `#!${process.execPath}\nprocess.stdout.write('[]');\n`;
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(req.url ?? '');
      if (req.url?.endsWith('.sha256')) res.end(createHash('sha256').update(engine).digest('hex'));
      else res.end(engine);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const env = { HOME: process.env.HOME, IMPECCABLE_HOME: process.env.IMPECCABLE_HOME, IMPECCABLE_BIN: process.env.IMPECCABLE_BIN, IMPECCABLE_DOWNLOAD_BASE: process.env.IMPECCABLE_DOWNLOAD_BASE };
    process.env.HOME = home;
    delete process.env.IMPECCABLE_HOME;
    delete process.env.IMPECCABLE_BIN;
    process.env.IMPECCABLE_DOWNLOAD_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in this test')));
    vi.stubGlobal('fetch', fetchSpy);
    vi.mocked(spawn).mockClear();
    try {
      writeFileSync(path.join(root, 'a.css'), '/* test input */\n');
      const err = await runImpeccable({ ...project(root), dir: root }, [path.join(root, 'a.css')]).then(
        (run) => run,
        (e: unknown) => e,
      );
      expect({ requests, cache: existsSync(path.join(home, '.impeccable')), spawned: vi.mocked(spawn).mock.calls.length }).toEqual({ requests: [], cache: false, spawned: 0 });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(err).toBeInstanceOf(ToolMissingError);
      expect((err as Error).message).toBe(`impeccable's native engine for ${TARGET} isn't installed; run npm install`);
    } finally {
      vi.unstubAllGlobals();
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await new Promise((r) => server.close(r));
    }
  }, 30_000);
});

describe('stylesheets impeccable would read for a target', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  // A repo (with `.git`, which ends impeccable's root-relative walk) inside a base directory that also holds a
  // stylesheet outside the repo. Every file is a test input.
  function repo(files: Record<string, string>, opts: { git?: boolean } = {}) {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-links-')));
    dirs.push(base);
    const root = path.join(base, 'repo');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    if (opts.git !== false) mkdirSync(path.join(root, '.git'));
    writeFileSync(path.join(base, 'outside.css'), '.x { font-family: Inter; }\n');
    mkdirSync(path.join(base, 'shared'));
    writeFileSync(path.join(base, 'shared/x.css'), '.x { font-family: Inter; }\n');
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), text);
    }
    return { base, root };
  }
  const page = (href: string) => `<!doctype html><html><head><link rel="stylesheet" href="${href}"></head><body><p class="x">test input</p></body></html>\n`;
  const refusal = (href: string) => `impeccable would read ${href} outside the repo; izzy-ds doesn't pass this file`;

  it('refuses an outside link and a symlinked one, and still passes an in-repo link', async () => {
    const { base, root } = repo({
      'src/out.html': page('../../outside.css?v=3#top'),
      'src/linked.html': page('styles.css'),
      'src/in.html': page('in.css'),
      'src/in.css': '.x { font-family: Inter; }\n',
    });
    symlinkSync(path.join(base, 'outside.css'), path.join(root, 'src/styles.css'));
    const targets = ['src/out.html', 'src/linked.html', 'src/in.html'].map((f) => path.join(root, f));
    const run = await runImpeccable(project(root), targets);
    expect(run.error).toBeUndefined();
    expect(run.failed).toEqual([
      { file: 'src/out.html', error: refusal('../../outside.css?v=3#top') },
      { file: 'src/linked.html', error: refusal('styles.css') },
    ]);
    // impeccable read only the in-repo page's stylesheet
    expect(run.raw.map((f) => [toRepoPath(root, f.file), f.antipattern])).toEqual([['src/in.html', 'overused-font']]);
  }, 60_000);

  it.skipIf(process.platform === 'win32')("refuses a page izzy-ds can't read to check its links", async () => {
    // Test input: a FIFO named like a page, which izzy-ds never opens (it would wait for a writer).
    const { root } = repo({});
    expect(spawnSync('mkfifo', [path.join(root, 'src/pipe.html')]).status).toBe(0);
    const run = await runImpeccable(project(root), [path.join(root, 'src/pipe.html')]);
    expect(run.failed).toEqual([{
      file: 'src/pipe.html',
      error: `izzy-ds can't read src/pipe.html ("src/pipe.html" is not a regular file (a FIFO, socket or device)), so it can't tell which stylesheets impeccable would read for it; izzy-ds doesn't pass this file`,
    }]);
  }, 60_000);

  it('refuses a root-relative link whose lookup would leave the repo, and passes one found inside', async () => {
    // no .git or package.json: the link's lookup leaves the repo; DESIGN.md at the root keeps impeccable's own in it
    const outside = repo({ 'src/rr.html': page('/shared/x.css'), 'DESIGN.md': '# Test input\n' }, { git: false });
    const run = await runImpeccable(project(outside.root), [path.join(outside.root, 'src/rr.html')]);
    expect(run.failed).toEqual([{ file: 'src/rr.html', error: refusal('/shared/x.css') }]);
    expect(run.raw).toEqual([]);
    const inside = repo({ 'src/rr.html': page('/shared/x.css'), 'shared/x.css': '.x { font-family: Inter; }\n' });
    const ok = await runImpeccable(project(inside.root), [path.join(inside.root, 'src/rr.html')]);
    expect(ok.failed).toEqual([]);
    expect(ok.raw.map((f) => f.antipattern)).toEqual(['overused-font']);
  }, 60_000);
});

describe('impeccable markers come only from comments a parser recognises', () => {
  let found: Finding[];
  beforeAll(async () => {
    // Test inputs: each file uses Inter, which impeccable reports as overused-font, on the line a marker names.
    const root = gitRoot('izzy-ds-impeccable-markers-');
    try {
      const files: Record<string, string> = {
        'src/string.css': '.a { content: "/* impeccable-disable-line overused-font -- in a string */"; font-family: Inter; }\n',
        'src/string.js': 'const s = "/* impeccable-disable-next-line overused-font -- in a string */";\nconst css = `font-family: Inter`;\n',
        'src/attr.vue': '<template>\n  <div title="<!-- impeccable-disable-line overused-font -- in an attribute -->" style="font-family: Inter">x</div>\n</template>\n',
        'src/comment.js': '// impeccable-disable-next-line overused-font -- a comment\nconst css = `font-family: Inter`;\n',
        'src/comment.vue': '<template>\n  <!-- impeccable-disable-next-line overused-font -- a comment -->\n  <div style="font-family: Inter">x</div>\n</template>\n',
        'src/block.vue': '<template>\n  <div class="a">x</div>\n</template>\n<style>\n.a { font-family: Inter; } /* impeccable-disable-line overused-font -- a comment */\n</style>\n',
        'src/comment.scss': '.a {\n  font-family: Inter; // impeccable-disable-line overused-font -- a comment\n}\n',
        // a `<style>` element or an HTML comment inside a template expression's string is text, not markup
        'src/style-string.svelte': '<p>{"<style>/* impeccable-disable overused-font -- in a string */</style>"}</p>\n<div style="font-family: Inter">x</div>\n',
        'src/style-string.vue': '<template>\n  <p>{{ "<style>/* impeccable-disable overused-font -- in a string */</style>" }}</p>\n  <div style="font-family: Inter">x</div>\n</template>\n',
        'src/style-string.astro': '---\n---\n<p>{"<style>/* impeccable-disable overused-font -- in a string */</style>"}</p>\n<div style="font-family: Inter">x</div>\n',
        'src/comment-string.svelte': '<p>{"<!-- impeccable-disable overused-font -- in a string -->"}</p>\n<div style="font-family: Inter">x</div>\n',
        'src/comment-string.vue': '<template>\n  <p>{{ "<!-- impeccable-disable overused-font -- in a string -->" }}</p>\n  <div style="font-family: Inter">x</div>\n</template>\n',
        'src/comment-string.astro': '---\n---\n<p>{"<!-- impeccable-disable overused-font -- in a string -->"}</p>\n<div style="font-family: Inter">x</div>\n',
        // the same markers where the framework's parser finds a style block or a comment
        'src/block.svelte': '<div class="a">x</div>\n<style>\n.a { font-family: Inter; } /* impeccable-disable-line overused-font -- a comment */\n</style>\n',
        'src/head.svelte': '<svelte:head>\n<style>\n.a { font-family: Inter; } /* impeccable-disable-line overused-font -- a comment */\n</style>\n</svelte:head>\n',
        'src/comment.svelte': '<!-- impeccable-disable-next-line overused-font -- a comment -->\n<div style="font-family: Inter">x</div>\n',
        'src/block.astro': '---\n---\n<div class="a">x</div>\n<style>\n.a { font-family: Inter; } /* impeccable-disable-line overused-font -- a comment */\n</style>\n',
        'src/comment.astro': '---\n---\n<!-- impeccable-disable-next-line overused-font -- a comment -->\n<div style="font-family: Inter">x</div>\n',
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        writeFileSync(path.join(root, f), text);
      }
      const run = await runImpeccable(project(root), Object.keys(files).map((f) => path.join(root, f)));
      expect(run.error).toBeUndefined();
      found = sourceFindings(run.raw, root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
  const at = (file: string) => found.find((f) => f.file === file && f.rule === 'web/impeccable/overused-font');

  it.each([
    'src/string.css', 'src/string.js', 'src/attr.vue',
    'src/style-string.svelte', 'src/style-string.vue', 'src/style-string.astro',
    'src/comment-string.svelte', 'src/comment-string.vue', 'src/comment-string.astro',
  ])('a marker in a string or attribute annotates nothing, so the finding fails: %s', (file) => {
    expect(at(file)).toBeDefined();
    expect(at(file)!.suppression).toBeUndefined();
  });

  it.each([
    ['src/comment.js', 'impeccable-disable-next-line'],
    ['src/comment.vue', 'impeccable-disable-next-line'],
    ['src/block.vue', 'impeccable-disable-line'],
    ['src/comment.scss', 'impeccable-disable-line'],
    ['src/block.svelte', 'impeccable-disable-line'],
    ['src/head.svelte', 'impeccable-disable-line'],
    ['src/comment.svelte', 'impeccable-disable-next-line'],
    ['src/block.astro', 'impeccable-disable-line'],
    ['src/comment.astro', 'impeccable-disable-next-line'],
  ])('a marker in a comment is reported: %s', (file, marker) => {
    expect(at(file)!.suppression).toEqual({ marker, reason: 'a comment' });
  });
});

describe('DESIGN.md impeccable would look for', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const design = readFileSync(path.join(fixture, 'DESIGN.md'), 'utf8'); // test input

  // A repo in a base folder that holds a DESIGN.md and a docs/DESIGN.md outside the repo. Every file is a test input.
  function repo(files: Record<string, string>, markers: string[]) {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-design-')));
    dirs.push(base);
    const root = path.join(base, 'repo');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    for (const m of markers) {
      if (m === '.git') mkdirSync(path.join(root, '.git'));
      else writeFileSync(path.join(root, m), '{ "name": "izzy-ds-test", "private": true }\n');
    }
    writeFileSync(path.join(base, 'DESIGN.md'), design);
    mkdirSync(path.join(base, 'docs'));
    writeFileSync(path.join(base, 'docs/DESIGN.md'), design);
    for (const [f, text] of Object.entries({ 'src/a.css': '.a { font-family: Inter; }\n', ...files })) writeFileSync(path.join(root, f), text);
    return { base, root };
  }
  const refusal = "impeccable would look for DESIGN.md outside the repo from src/a.css; izzy-ds doesn't pass this file";
  const rules = (raw: ImpeccableFinding[]) => raw.map((f) => f.antipattern).sort();

  it('refuses a file whose lookup would leave the repo before a stop marker', async () => {
    const { root } = repo({}, []);
    const run = await runImpeccable(project(root), [path.join(root, 'src/a.css')]);
    expect(run.failed).toEqual([{ file: 'src/a.css', error: refusal }]);
    expect(run.raw).toEqual([]);
  }, 60_000);

  it.each([
    ['DESIGN.md', 'DESIGN.md'],
    ['docs', 'docs'],
  ])('refuses a file whose DESIGN.md is a link out of the repo: %s', async (link, target) => {
    const { base, root } = repo({}, ['.git']);
    symlinkSync(path.join(base, target), path.join(root, link));
    const run = await runImpeccable(project(root), [path.join(root, 'src/a.css')]);
    expect(run.failed).toEqual([{ file: 'src/a.css', error: refusal }]);
    expect(run.raw).toEqual([]);
  }, 60_000);

  it('passes a file whose lookup stays in the repo: a root with .git, or with package.json and DESIGN.md', async () => {
    const git = repo({}, ['.git']);
    const plain = await runImpeccable(project(git.root), [path.join(git.root, 'src/a.css')]);
    expect(plain.failed).toEqual([]);
    expect(rules(plain.raw)).toEqual(['overused-font']);
    const pkg = repo({ 'DESIGN.md': design }, ['package.json']);
    const drift = await runImpeccable(project(pkg.root), [path.join(pkg.root, 'src/a.css')]);
    expect(drift.failed).toEqual([]);
    expect(rules(drift.raw)).toEqual(['design-system-font', 'overused-font']);
  }, 60_000);
});

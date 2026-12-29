// Configs, registries, adapter results, core checks, compat pins, findings, baseline entries, reasons, ids, refs,
// file contents and environments below are test inputs.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import path from 'node:path';
import { androidAdapter } from '../../src/adapters/android/index.js';
import { cliAt } from '../lifecycle/helpers/printed.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASELINE_PATH, fingerprintAll, loadBaseline, saveBaseline, withAccepted, type BaselineEntry,
} from '../../src/check/baseline.js';
import { shortId } from '../../src/check/format.js';
import { parseStoredReport, type CheckReport } from '../../src/check/report.js';
import { checkRun, LAST_REPORT_PATH, type CheckRun, type RunCheckDeps } from '../../src/check/run.js';
import { renderedUnitId } from '../../src/check/units.js';
import { buildProgram } from '../../src/cli/program.js';
import { checkCommand, type CheckCliOptions } from '../../src/cli/commands/check.js';
import { updateBaseline } from '../../src/check/baseline-ops.js';
import type { Compat } from '../../src/core/compat.js';
import { readTextSafe } from '../../src/core/safe-fs.js';
import type { CoreCheck } from '../../src/core/seams.js';
import { specIntegrityCheck } from '../../src/spec/integrity.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig, Scope, Stage } from '../../src/core/types.js';
import { testRegistry } from '../support/fixtures.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { fakeIO, makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter } from '../support/stub-adapter.js';
import { oneName } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { kitVersion } from '../../src/lifecycle/package.js';
const VERSION = kitVersion(); // the kit's own version, named by the missing-config message

// The real checkRun (runCheck's report and the package folder it validated), wrapped so a test can see whether the
// command reached it and what it returned.
vi.mock(import('../../src/check/run.js'), async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, checkRun: vi.fn(mod.checkRun) };
});

const WEB = { level: 'strict', source: ['src/**/*.css'] };
const IOS = { level: 'strict', source: ['Sources/**/*.swift'] };
const WEB_IOS = { platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'] };
const REGISTRY = testRegistry(['color.action.primary', 'space.inline.md']);
const COMPAT: Compat = { izzyDs: '0.0.0', tools: {} };
const REASON_OK = 'Jane Doe: legacy colour, wave 3';
const TODAY = '2026-10-26'; // fakeIO's today()
const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const DARK: RenderConfig = { ...LIGHT, appearance: 'dark' };
const BUTTON = readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8');

// What the temp directory's file system ignores when it looks a name up (APFS by default: letter case and Unicode
// normalisation). Probed once with throwaway test files.
function probe(stored: string, asked: string): boolean {
  const dir = tempDir('izzy-ds-probe-');
  try {
    writeFileSync(path.join(dir, stored), '');
    return existsSync(path.join(dir, asked));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const CASE_INSENSITIVE = probe('apps', 'APPS');
const NORMALISATION_INSENSITIVE = probe('cafe\u0301', 'caf\u00e9');

// core is at observe, so a run without core checks isn't blocked by evaluate's synthetic 'core:none'
function configText(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
    core: { level: 'observe' }, platforms: { web: WEB }, outputs: ['web'], ...over,
  });
}

const cleanup: string[] = [];
async function tracked(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
const repo = (over: Record<string, unknown> = {}, files: Record<string, string> = {}): Promise<string> =>
  tracked({ '.izzy-ds/config.json': configText(over), 'tokens-dist/registry.json': JSON.stringify(REGISTRY), 'src/a.css': 'a {}\n', ...files });

beforeEach(() => {
  isolateGit();
  vi.mocked(checkRun).mockClear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const unit = (u: string, scope: Scope, stage: Stage, over: Partial<CheckUnitResult> = {}): CheckUnitResult => ({
  unit: u, scope, stage, outcome: 'pass', findings: [], ...over,
});
const SOURCE_FILE: Record<Platform, string> = { web: 'src/a.css', ios: 'Sources/A.swift', android: 'src/A.kt' };
const sourceUnit = (p: Platform, over: Partial<CheckUnitResult> = {}) => unit(`${p}:source:${SOURCE_FILE[p]}`, p, 'source', over);
const renderedUnit = (p: Platform, config: RenderConfig = LIGHT, check?: string, over: Partial<CheckUnitResult> = {}) =>
  unit(renderedUnitId(p, 'Button', 'default', config, check), p, 'rendered', over);
const sourceFinding = (over: Partial<Finding> = {}): Finding => ({
  rule: 'web/registry-only', scope: 'web', stage: 'source', message: 'raw value 13px in padding',
  file: 'src/a.css', line: 12, symbol: '.button', snippet: 'padding: 13px', ...over,
});
const renderedFinding = (config: RenderConfig = LIGHT): Finding => ({
  rule: 'web/a11y-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
  render: { component: 'Button', state: 'default', config, element: 'label', check: 'a11y' },
});

// An adapter whose source stage returns `source` and whose rendered stage returns `rendered`.
const adapter = (p: Platform, source: CheckUnitResult[] = [sourceUnit(p)], rendered: CheckUnitResult[] = [renderedUnit(p)]): StubAdapter =>
  stubAdapter(p, { run: (stage) => (stage === 'source' ? source : rendered) });
const failingWeb = (findings: Finding[] = [sourceFinding()]) => adapter('web', [sourceUnit('web', { outcome: 'fail', findings })]);

function coreCheck(name: string, stage: 'freshness' | 'spec', result: CheckUnitResult[]): CoreCheck {
  return { name, stage, run: async () => result };
}

async function check(root: string, opts: Partial<CheckCliOptions> = {}, deps: Partial<RunCheckDeps> = {}, env: NodeJS.ProcessEnv = {}) {
  const io = fakeIO(root, env);
  const code = await checkCommand({ tier: 'pr', ...opts }, io, {
    host: 'darwin',
    deps: { adapters: [], coreChecks: [], compat: COMPAT, ...deps },
  });
  return { code, out: io.stdout.join(''), err: io.stderr.join('') };
}
// The report the last checkRun call produced.
async function lastReport(): Promise<CheckReport> {
  const results = vi.mocked(checkRun).mock.results;
  return ((await results.at(-1)!.value) as CheckRun).report;
}

async function accept(root: string, findings: Finding[]): Promise<void> {
  const ids = fingerprintAll(findings);
  const fps = findings.map((f) => ({ ...f, ...ids.get(f)!, baselined: false }));
  await saveBaseline(root, withAccepted({ version: 1, entries: [] }, fps, REASON_OK, TODAY));
}
// The same baseline as accept(), written as compact JSON (not the canonical form saveBaseline writes); returns the text.
async function acceptCompact(root: string, findings: Finding[]): Promise<string> {
  const ids = fingerprintAll(findings);
  const fps = findings.map((f) => ({ ...f, ...ids.get(f)!, baselined: false }));
  const text = JSON.stringify(withAccepted({ version: 1, entries: [] }, fps, REASON_OK, TODAY));
  await writeRepoFile(root, BASELINE_PATH, text);
  return text;
}
const entries = async (root: string): Promise<BaselineEntry[]> => (await loadBaseline(root)).entries;

// issue #328, with the registered Android adapter: the paths go through the real walk rules on each host CI runs this on
describe('check --tier edit --files, of a file the source stage leaves out or finds clean', () => {
  const RES = 'app/src/main/res';
  const [PSEUDO, LAYOUT] = [`${RES}/values-en-rXA/strings.xml`, `${RES}/layout/main.xml`]; // test inputs
  const android = { level: 'strict', source: ['app/src/main/res/layout*/**/*.xml'], translations: [`${RES}/values*/strings.xml`] };

  it('names it with the reason, passes the clean one, and exits 0', async () => {
    const root = await repo({ platforms: { android }, outputs: ['android'] }, { [PSEUDO]: '<resources />\n', [LAYOUT]: '<LinearLayout />\n' });
    const { code, out } = await check(root, { tier: 'edit', files: [PSEUDO, LAYOUT], json: true }, { adapters: [androidAdapter] });
    const { results } = JSON.parse(out) as CheckReport;
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['android:source:left-out', 'pass'], [`android:source:suppressions:${LAYOUT}`, 'pass']]);
    expect(results[0]!.advice).toContain(`"${PSEUDO}" (it is in a folder named for a pseudo-locale (en-XA, ar-XB), which the copy checks skip)`);
    expect(code).toBe(0);
  });
});

describe('output', () => {
  it('--json: out parses to the report, and the return value equals its exitCode', async () => {
    const root = await repo();
    const r = await check(root, { json: true }, { adapters: [failingWeb()] });
    const report = await lastReport();
    expect(JSON.parse(r.out)).toEqual(JSON.parse(JSON.stringify(report)));
    expect(r.code).toBe(report.evaluation.exitCode);
    expect(r.code).toBe(1);
    expect(r.err).toBe('');
  });

  it("--json carries a passing unit's advice, and a stored report parses with it and without it", async () => {
    const root = await repo();
    const advice = 'test input: record it again';
    const r = await check(root, { json: true }, { adapters: [adapter('web', [sourceUnit('web', { advice })])] });
    const report = JSON.parse(r.out) as CheckReport;
    expect(report.results.filter((u) => u.advice === advice).length).toBeGreaterThan(0);
    expect(parseStoredReport(r.out)?.results.some((u) => u.advice === advice)).toBe(true);
    const without = { ...report, results: report.results.map(({ advice: _a, ...u }) => u) };
    expect(parseStoredReport(JSON.stringify(without))?.results).toEqual(without.results);
  });

  // review 1 of #327, finding 6: a name that reads like the launcher is no command to rewrite
  it('a deleted path is named the same in the human report and in --json', async () => {
    const root = await repo();
    const files = [`src/run npx izzy-ds@${VERSION} check.css`, `src/say " run npx izzy-ds@${VERSION} check.css`];
    const opts: Partial<CheckCliOptions> = { tier: 'edit', files };
    const report = JSON.parse((await check(root, { ...opts, json: true }, { adapters: [adapter('web', [])] })).out) as CheckReport;
    const { advice } = report.results.find((u) => u.unit === 'web:source:deleted')!;
    for (const f of files) expect(advice).toContain(JSON.stringify(f));
    const human = await check(root, opts, { adapters: [adapter('web', [])] });
    expect(human.out.split('\n').filter((l) => l.startsWith('ADVICE'))).toEqual([`ADVICE   web:source:deleted  ${advice}`]);
    expect(human.code).toBe(0);
  });

  // PR #10 C8: JSON.stringify leaves these literal, and a terminal acts on them.
  it('--json escapes C1 and bidi controls, U+2028, U+2029 and DEL as \\uXXXX, and still parses to the same report', async () => {
    const root = await repo();
    const message = 'raw \u202E value\u0085next\u2028line\u2029para \u007F \u200F end'; // test input
    const r = await check(root, { json: true }, { adapters: [failingWeb([sourceFinding({ message })])] });
    for (const c of ['\u202E', '\u0085', '\u2028', '\u2029', '\u007F', '\u200F']) expect(r.out, `U+${c.codePointAt(0)!.toString(16)}`).not.toContain(c);
    expect(r.out).toContain('raw \\u202e value\\u0085next\\u2028line\\u2029para \\u007f \\u200f end');
    expect(JSON.parse(r.out)).toEqual(JSON.parse(JSON.stringify(await lastReport())));
    expect((JSON.parse(r.out) as CheckReport).findings[0]!.message).toBe(message);
  });

  // ruling 2026-12-02: a gap-excused not-run unit is reported with the gap's reason, in the human and the JSON output
  it('a gap-excused not-run unit prints a GAP line and is listed with its reason under evaluation.excused in --json', async () => {
    const gap = { unit: 'web:rendered:setup', reason: 'nothing to render component states with (test input)' };
    const web = adapter('web', [sourceUnit('web')], [unit('web:rendered:setup', 'web', 'rendered', { outcome: 'not-run', detail: 'no rendered options' })]);
    const root = await repo({ platforms: { web: { ...WEB, level: 'baseline', gaps: [gap] } } });
    const human = await check(root, {}, { adapters: [web] });
    expect(human.code).toBe(0);
    expect(human.out).toContain(`GAP      ${gap.unit}  ${gap.reason}\n`);
    expect(human.out).not.toContain('NOT-RUN');
    expect(human.out).toContain('1 not-run (0 blocking)');
    const json = await check(root, { json: true }, { adapters: [web] });
    expect((JSON.parse(json.out) as CheckReport).evaluation.excused).toEqual([gap]);
  });

  it('without --json, out is the human report', async () => {
    const root = await repo();
    const r = await check(root, {}, { adapters: [failingWeb()] });
    const report = await lastReport();
    expect(r.out).toMatch(/^izzy-ds check · tier pr · stages freshness, spec, source, rendered\n/);
    expect(r.out).toContain(`FAIL     web/registry-only  src/a.css:12  raw value 13px in padding  [${shortId(report.findings[0]!.id)}]`);
    expect(r.out).toMatch(/→ exit 1\n$/);
    expect(r.code).toBe(1);
  });
});

describe('scope from git', () => {
  it("--changed with CI='true' → 2 with the message, and runCheck is never called", async () => {
    const root = await repo();
    const r = await check(root, { changed: true }, {}, { CI: 'true' });
    expect(r.code).toBe(2);
    expect(r.err).toBe('--changed is for local runs; use --base <ref> in CI\n');
    expect(checkRun).not.toHaveBeenCalled();
  });

  it("--changed with CI='false' → allowed: the scope is the changed files", async () => {
    const root = await repo();
    initRepo(root);
    await writeRepoFile(root, 'src/a.css', 'a { padding: 0 }\n');
    const r = await check(root, { changed: true }, { adapters: [adapter('web')] }, { CI: 'false' });
    expect(r.code).toBe(0);
    expect(checkRun).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkRun).mock.calls[0]![0].scope).toEqual({ all: false, files: ['src/a.css'], components: [] });
  });

  // Windows has no such name: a backslash there is a path separator, so the file can't be made
  it.skipIf(process.platform === 'win32')("--changed skips a path that isn't repo-relative POSIX with one err line, and runs with the rest", async () => {
    const root = await repo();
    initRepo(root);
    await writeRepoFile(root, 'src/a.css', 'a { padding: 0 }\n');
    writeFileSync(path.join(root, 'src', 'we\\ird.css'), 'b {}\n'); // a legal POSIX file name; writeFileSafe refuses it
    const r = await check(root, { changed: true }, { adapters: [adapter('web')] }, { CI: 'false' });
    expect(r.err).toBe('skipping "src/we\\\\ird.css": not a repo-relative POSIX path\n');
    // skipped as a scope, but not in silence: the file is under the source globs and nothing can check it (issue #121)
    expect(r.code).toBe(2);
    expect((await vi.mocked(checkRun).mock.results[0]!.value).report.results.filter((u: { outcome: string }) => u.outcome === 'error').map((u: { unit: string }) => u.unit)).toEqual(['web:dependencies:unread:"src/we\\\\ird.css"']);
    expect(vi.mocked(checkRun).mock.calls[0]![0].scope).toEqual({ all: false, files: ['src/a.css'], components: [] });
  });

  it('--base main → the scope is the branch changes, and runCheck gets io.env', async () => {
    const root = await repo();
    initRepo(root);
    git(root, 'checkout', '-q', '-b', 'feature');
    await writeRepoFile(root, 'src/b.css', 'b {}\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'add b');
    const env = { CI: 'true' };
    const r = await check(root, { base: 'main' }, { adapters: [adapter('web')] }, env);
    expect(r.code).toBe(0);
    const [opts, extras] = vi.mocked(checkRun).mock.calls[0]!;
    expect(opts.scope).toEqual({ all: false, files: ['src/b.css'], components: [] });
    expect(extras?.env).toBe(env);
  });

  it("--base origin/main where that ref is missing → 2; err contains 'Not a valid object name'; runCheck never called", async () => {
    const root = await repo();
    initRepo(root);
    const r = await check(root, { base: 'origin/main' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('Not a valid object name');
    expect(r.err.split('\n')).toHaveLength(2); // one line
    expect(checkRun).not.toHaveBeenCalled();
  });

  it('--files gives a narrowed scope', async () => {
    const root = await repo();
    const r = await check(root, { files: ['src/a.css', 'src/a.css'] }, { adapters: [adapter('web')] });
    expect(r.code).toBe(0);
    expect(vi.mocked(checkRun).mock.calls[0]![0].scope).toEqual({ all: false, files: ['src/a.css'], components: [] });
  });
});

describe('usage errors exit 2 before the repo is read', () => {
  // An empty directory: no config, no git, no baseline. A usage error never depends on the repo's state.
  it.each<[string, Partial<CheckCliOptions>, string]>([
    ['--tier weekly', { tier: 'weekly' }, 'unknown tier weekly; expected edit, pr or nightly'],
    ['--stage lint', { stage: ['source', 'lint'] }, 'unknown stage lint; expected freshness, spec, source or rendered'],
    ['--platform windows', { platform: ['windows'] }, 'unknown platform windows; expected web, ios or android'],
    ['--files ../x', { files: ['../x'] }, '--files takes repo-relative POSIX paths: ../x'],
    ['--files /etc/x', { files: ['/etc/x'] }, '--files takes repo-relative POSIX paths: /etc/x'],
    ['--platform web --core-only', { platform: ['web'], coreOnly: true }, "--platform and --core-only can't be used together"],
    ['--files a --base main', { files: ['a'], base: 'main' }, 'use only one of --files, --changed and --base'],
    ['--files a --changed', { files: ['a'], changed: true }, 'use only one of --files, --changed and --base'],
    ['--changed --base main', { changed: true, base: 'main' }, 'use only one of --files, --changed and --base'],
    ['--tier edit --update-baseline', { tier: 'edit', updateBaseline: true }, "--update-baseline can't run in the edit tier: it checks too little to prune"],
    ['--tier edit --stage rendered', { tier: 'edit', stage: ['rendered'] }, 'the edit tier runs only the source stage, not rendered'],
    ['--tier edit --stage spec', { tier: 'edit', stage: ['source', 'spec'] }, 'the edit tier runs only the source stage, not spec'],
    ['--tier edit --core-only', { tier: 'edit', coreOnly: true }, "--core-only can't run in the edit tier, which runs only the source stage"],
    ['--accept without --reason', { accept: '9f3a1c2b' }, '--accept needs --reason "<who decided>: <why>"'],
    ['--reason without --accept', { reason: REASON_OK }, '--reason is only used with --accept'],
    ['--accept --json', { accept: '9f3a1c2b', reason: REASON_OK, json: true }, "--accept can't be combined with --json"],
    ['--accept --update-baseline', { accept: '9f3a1c2b', reason: REASON_OK, updateBaseline: true }, "--accept can't be combined with --update-baseline"],
    ['--accept --stage', { accept: '9f3a1c2b', reason: REASON_OK, stage: ['source'] }, "--accept can't be combined with --stage"],
    ['--accept --platform', { accept: '9f3a1c2b', reason: REASON_OK, platform: ['web'] }, "--accept can't be combined with --platform"],
    ['--accept --core-only', { accept: '9f3a1c2b', reason: REASON_OK, coreOnly: true }, "--accept can't be combined with --core-only"],
    ['--accept --files', { accept: '9f3a1c2b', reason: REASON_OK, files: ['a'] }, "--accept can't be combined with --files"],
    ['--accept --changed', { accept: '9f3a1c2b', reason: REASON_OK, changed: true }, "--accept can't be combined with --changed"],
    ['--accept --base', { accept: '9f3a1c2b', reason: REASON_OK, base: 'main' }, "--accept can't be combined with --base"],
    ["--reason 'because'", { accept: '9f3a1c2b', reason: 'because' }, '--reason must be "<who decided>: <why>" on one line'],
    ['--accept 9f3a', { accept: '9f3a', reason: REASON_OK }, '--accept takes a finding id: at least 8 of its hex characters, or the whole sha256:<hex> id'],
  ])('%s', async (_name, opts, message) => {
    const root = await tracked({});
    const r = await check(root, opts);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`${message}\n`);
    expect(r.out).toBe('');
    expect(checkRun).not.toHaveBeenCalled();
  });

  it('the registered command maps the flags onto CheckCliOptions and sets process.exitCode', async () => {
    const written: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const before = process.exitCode;
    const codes: (typeof process.exitCode)[] = [];
    try {
      await buildProgram().parseAsync(['node', 'izzy-ds', 'check', '--tier', 'edit', '--update-baseline']);
      codes.push(process.exitCode);
      process.exitCode = before;
      await buildProgram().parseAsync(['node', 'izzy-ds', 'check', '--platform', 'web', 'ios', '--core-only']);
      codes.push(process.exitCode);
    } finally {
      process.exitCode = before; // the test runner's own process must not exit 2
      write.mockRestore();
    }
    expect(codes).toEqual([2, 2]);
    expect(written).toEqual([
      "--update-baseline can't run in the edit tier: it checks too little to prune\n",
      "--platform and --core-only can't be used together\n",
    ]);
  });

  it('check --help names IZZY_DS_TRUST_CACHE and when to set it', () => {
    const cmd = buildProgram().commands.find((c) => c.name() === 'check')!;
    let help = '';
    cmd.configureOutput({ writeOut: (s) => void (help += s) });
    cmd.outputHelp();
    expect(help).toContain('IZZY_DS_TRUST_CACHE=1');
    expect(help.replace(/\s+/g, ' ')).toContain('set it only when untrusted PRs cannot write the restored cache');
    // the added lines fit 80 columns (commander wraps its own to the terminal)
    const added = help.slice(help.indexOf('Environment:')).split('\n');
    expect(Math.max(...added.map((l) => l.length))).toBeLessThanOrEqual(80);
  });
});

describe('platforms', () => {
  it("--platform ios on a web+ios repo → the web stub records no call, and no report unit or finding has scope 'web'", async () => {
    const root = await repo(WEB_IOS);
    const web = failingWeb();
    const ios = adapter('ios');
    const r = await check(root, { platform: ['ios', 'ios'], json: true }, { adapters: [web, ios] });
    const report = JSON.parse(r.out) as CheckReport;
    expect(web.calls).toEqual([]);
    expect(ios.calls.filter((c) => c.method === 'run').map((c) => c.stage)).toEqual(['source', 'rendered']);
    expect(report.results.some((u) => u.scope === 'web')).toBe(false);
    expect(report.findings.some((f) => f.scope === 'web')).toBe(false);
    expect(vi.mocked(checkRun).mock.calls[0]![0].platforms).toEqual(['ios']);
  });

  it("--core-only → every report unit has scope 'core', and no stub records a call", async () => {
    const root = await repo(WEB_IOS);
    const web = adapter('web');
    const ios = adapter('ios');
    const coreChecks = [
      coreCheck('fresh', 'freshness', [unit('core:freshness:tokens', 'core', 'freshness')]),
      coreCheck('specs', 'spec', [unit('core:spec:Button', 'core', 'spec'), unit('web:spec:Button', 'web', 'spec')]),
    ];
    const r = await check(root, { coreOnly: true, json: true }, { adapters: [web, ios], coreChecks });
    const report = JSON.parse(r.out) as CheckReport;
    expect(report.results.map((u) => u.unit)).toEqual(['core:freshness:tokens', 'core:spec:Button']);
    expect(report.results.every((u) => u.scope === 'core')).toBe(true);
    expect(web.calls).toEqual([]);
    expect(ios.calls).toEqual([]);
    expect(vi.mocked(checkRun).mock.calls[0]![0].platforms).toEqual([]);
  });

  it("--core-only → the human header ends with ' · core only'", async () => {
    const root = await repo(WEB_IOS);
    const r = await check(root, { coreOnly: true }, { adapters: [adapter('web'), adapter('ios')] });
    expect(r.out.split('\n')[0]).toBe('izzy-ds check · tier pr · stages freshness, spec, source, rendered · core only');
  });

  it('neither --platform nor --core-only → web and ios both run', async () => {
    const root = await repo(WEB_IOS);
    const web = adapter('web');
    const ios = adapter('ios');
    const r = await check(root, {}, { adapters: [web, ios] });
    expect(r.code).toBe(0);
    expect(web.calls.some((c) => c.method === 'run')).toBe(true);
    expect(ios.calls.some((c) => c.method === 'run')).toBe(true);
    expect(vi.mocked(checkRun).mock.calls[0]![0]).not.toHaveProperty('platforms');
  });
});

describe('--update-baseline', () => {
  it('--update-baseline --platform ios → a baselined web source entry is kept, since web did not run', async () => {
    const root = await repo(WEB_IOS);
    await accept(root, [sourceFinding()]);
    const r = await check(root, { updateBaseline: true, platform: ['ios'] }, { adapters: [adapter('web'), adapter('ios')] });
    expect(r.out).toMatch(/baseline: removed 0\n$/);
    expect(await entries(root)).toHaveLength(1);
  });

  it("after a pr run where a baselined source finding is gone → entry removed, out contains 'baseline: removed 1'", async () => {
    const root = await repo();
    await accept(root, [sourceFinding()]);
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web')] });
    expect(r.code).toBe(0);
    expect(r.out).toContain('baseline: removed 1');
    expect(r.out).toMatch(/→ exit 0\nbaseline: removed 1\n$/);
    expect(await entries(root)).toEqual([]);
  });

  it('a baselined finding still found is kept, and with nothing removed the file is not rewritten', async () => {
    const root = await repo();
    const text = await acceptCompact(root, [sourceFinding()]);
    const r = await check(root, { updateBaseline: true }, { adapters: [failingWeb()] });
    expect(r.code).toBe(0); // the finding is baselined
    expect(r.out).toContain('baseline: removed 0');
    expect(await readTextSafe(root, BASELINE_PATH)).toBe(text); // byte for byte: still the compact form
  });

  it('keeps a rendered entry no unit id can name (a lone surrogate in its component), and the run goes on', async () => {
    const root = await repo();
    const base = renderedFinding(LIGHT);
    await accept(root, [{ ...base, render: { ...base.render!, component: '\ud800' } }]);
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web')] });
    expect(r.code).toBe(0);
    expect(r.out).toContain('baseline: removed 0');
    expect(await entries(root)).toHaveLength(1);
  });

  it('--json --update-baseline → out is only the report, and the baseline line goes to err', async () => {
    const root = await repo();
    await accept(root, [sourceFinding()]);
    const r = await check(root, { updateBaseline: true, json: true }, { adapters: [adapter('web')] });
    expect(JSON.parse(r.out)).toEqual(JSON.parse(JSON.stringify(await lastReport())));
    expect(r.err).toBe('baseline: removed 1\n');
  });

  it('with a web source error unit → web source entries kept', async () => {
    const root = await repo();
    await accept(root, [sourceFinding()]);
    const broken = adapter('web', [sourceUnit('web', { outcome: 'error', detail: 'stylelint crashed' })]);
    const r = await check(root, { updateBaseline: true }, { adapters: [broken] });
    expect(r.code).toBe(2);
    expect(r.out).toContain('baseline: not updated — the run had errors'); // exit 2 prunes nothing (PR #10 C7)
    expect(await entries(root)).toHaveLength(1);
  });

  it('keeps a rendered entry when no unit ran at its (platform, component, state, configKey)', async () => {
    const root = await repo();
    await accept(root, [renderedFinding(LIGHT)]);
    // only the dark configuration rendered
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web', [sourceUnit('web')], [renderedUnit('web', DARK)])] });
    expect(r.code).toBe(0);
    expect(r.out).toContain('baseline: removed 0');
    expect(await entries(root)).toHaveLength(1);
  });

  it("keeps a rendered entry when its state's component unit passed but its '#screenshot' unit is not-run", async () => {
    const root = await repo();
    await accept(root, [renderedFinding(LIGHT)]);
    const rendered = [renderedUnit('web', LIGHT), renderedUnit('web', LIGHT, 'screenshot', { outcome: 'not-run', detail: 'no golden' })];
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web', [sourceUnit('web')], rendered)] });
    expect(r.out).toContain('baseline: removed 0');
    expect(await entries(root)).toHaveLength(1);
  });

  it('keeps a rendered entry whose finding was withheld, though every unit at its state passed', async () => {
    const root = await repo();
    await accept(root, [renderedFinding(LIGHT)]);
    // The finding is reported twice from a route unit, so evaluation drops both (shared id) and withholds their id;
    // the component unit at the entry's state passed.
    const route = unit('web:rendered:route-home', 'web', 'rendered', { outcome: 'fail', findings: [renderedFinding(LIGHT), renderedFinding(LIGHT)] });
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web', [sourceUnit('web')], [renderedUnit('web', LIGHT), route])] });
    const report = await lastReport();
    expect(report.withheld).toEqual([(await entries(root))[0]!.id]);
    expect(r.code).toBe(2);
    expect(r.out).toContain('baseline: not updated — the run had errors'); // exit 2 prunes nothing (PR #10 C7)
    expect(await entries(root)).toHaveLength(1);
  });

  // issue #358: what the run says it could not judge is not shown to be fixed; the entries kept for that are counted and named
  describe('with entries whose element the run could not judge', () => {
    const at = (element: string, scope: Platform = 'web', rule = `${scope}/test-input`): Finding => {
      const f = renderedFinding(LIGHT);
      return { ...f, scope, rule, render: { ...f.render!, element } };
    };
    const leaves = (p: Platform, ...unjudged: NonNullable<CheckUnitResult['unjudged']>) => adapter(p, [sourceUnit(p)], [renderedUnit(p, LIGHT, undefined, { unjudged })]);
    const left = (rule: string, over: object) => ({ rule, why: 'test input', elements: [] as string[], ...over });
    const WHERE = 'Button/default @izzy,light,ltr,default,en';
    const LATER = '; a later run that can judge them removes those that are fixed\n';
    const idOf = (f: Finding) => shortId(fingerprintAll([f]).get(f)!.id);

    it('says how many it kept beside what it removed, by reason, in one line with the terminal controls escaped; with --json on err', async () => {
      for (const json of [false, true]) {
        const root = await repo();
        const [odd, fixed, unlisted] = [at('a\u001b[31m'), at('b'), at('c', 'web', 'web/other')];
        await accept(root, [odd, fixed, unlisted]);
        const r = await check(root, { updateBaseline: true, json }, { adapters: [leaves('web', left(odd.rule, { elements: ['a\u001b[31m'] }), left(unlisted.rule, { more: true }))] });
        expect(r.code).toBe(0);
        expect((json ? r.err : r.out).split('→ exit 0\n').at(-1)).toBe(
          'baseline: removed 1\nbaseline: kept 2 entries whose finding is gone, but not shown to be fixed: '
          + `1 as the unit could not judge the element (web/test-input web ${WHERE} a\\u{001B}[31m [${idOf(odd)}]); `
          + `1 as the unit could not judge all of the rule there, and what it left can't be told from the entry's element (web/other web ${WHERE} c [${idOf(unlisted)}])${LATER}`,
        );
        expect((await entries(root)).map((e) => e.id).sort()).toEqual([odd, unlisted].map((f) => fingerprintAll([f]).get(f)!.id).sort());
      }
    });

    it('names three of a reason and counts the rest, and removes an Android entry once its unit left nothing of the rule', async () => {
      const root = await repo({ platforms: { android: { level: 'strict', source: ['src/**/*.kt'] } }, outputs: ['android'] });
      const rows = [1, 2, 3, 4, 5].map((n) => at(`row (${n})`, 'android'));
      await accept(root, rows);
      const r = await check(root, { updateBaseline: true }, { adapters: [leaves('android', left('android/test-input', { elements: ['save'] }))] });
      const named = (await entries(root)).slice(0, 3).map((e) => `android/test-input android ${WHERE} ${e.identity.kind === 'rendered' ? e.identity.element : ''} [${shortId(e.id)}]`);
      expect(r.out.split('→ exit 0\n').at(-1)).toBe(
        'baseline: removed 0\nbaseline: kept 5 entries whose finding is gone, but not shown to be fixed: '
        + `5 as the unit could not judge all of the rule there, and what it left can't be told from the entry's element (${named.join(', ')}, and 2 more)${LATER}`,
      );
      const clean = await check(root, { updateBaseline: true }, { adapters: [leaves('android', left('android/other', { elements: ['row (1)'], more: true }))] });
      expect(clean.out).toMatch(/→ exit 0\nbaseline: removed 5\n$/);
    });

    it('says one entry as one', async () => {
      const root = await repo();
      await accept(root, [at('a')]);
      const r = await check(root, { updateBaseline: true }, { adapters: [leaves('web', left('web/test-input', { elements: ['a'] }))] });
      expect(r.out).toContain('\nbaseline: kept 1 entry whose finding is gone, but not shown to be fixed: 1 as the unit could not judge the element (');
      expect(r.out.endsWith(`; a later run that can judge it removes it if it is fixed\n`)).toBe(true);
    });
  });

  it("removes a rendered entry when its component unit and its '#screenshot' unit both pass", async () => {
    const root = await repo();
    await accept(root, [renderedFinding(LIGHT)]);
    const rendered = [renderedUnit('web', LIGHT), renderedUnit('web', LIGHT, 'screenshot')];
    const r = await check(root, { updateBaseline: true }, { adapters: [adapter('web', [sourceUnit('web')], rendered)] });
    expect(r.code).toBe(0);
    expect(r.out).toContain('baseline: removed 1');
    expect(await entries(root)).toEqual([]);
  });
});

// PR #10 C7: a rendered entry is judged by the units at its state, and those prove nothing while the platform-wide
// rendered work (non-component units, spec-less gallery entries) didn't run; nor does any run that had errors.
describe('--update-baseline beside platform-wide rendered gaps', () => {
  const a11y = (outcome: CheckUnitResult['outcome']) =>
    unit('web:rendered:storybook-a11y', 'web', 'rendered', { outcome, ...(outcome === 'pass' ? {} : { detail: 'the a11y run did not finish' }) });
  const screen = (outcome: CheckUnitResult['outcome']) => unit(renderedUnitId('web', 'Screen', 'default', LIGHT), 'web', 'rendered', { outcome });
  const run = (root: string, rendered: CheckUnitResult[], opts: Partial<CheckCliOptions> = {}) =>
    check(root, { updateBaseline: true, ...opts }, { adapters: [adapter('web', [sourceUnit('web')], [renderedUnit('web', LIGHT), ...rendered])] });

  it("a run that exits 2 (Codex's repro: an a11y error beside a passing Button) → nothing pruned, the baseline bytes unchanged", async () => {
    for (const json of [false, true]) {
      const root = await repo();
      const text = await acceptCompact(root, [renderedFinding(LIGHT), sourceFinding()]); // both gone from this run
      const r = await run(root, [a11y('error')], { json });
      expect(r.code).toBe(2);
      expect(json ? r.err : r.out).toMatch(/(^|\n)baseline: not updated — the run had errors\n$/);
      expect(await readTextSafe(root, BASELINE_PATH)).toBe(text);
    }
  });

  it('updateBaseline itself prunes nothing from a report that exits 2', async () => {
    const root = await repo();
    const text = await acceptCompact(root, [sourceFinding()]);
    await check(root, {}, { adapters: [adapter('web', [sourceUnit('web')], [renderedUnit('web', LIGHT), a11y('error')])] });
    const report = await lastReport();
    expect(report.evaluation.exitCode).toBe(2);
    expect(report.complete).toContain('web:source');
    expect(await updateBaseline(root, report)).toEqual([]);
    expect(await readTextSafe(root, BASELINE_PATH)).toBe(text);
  });

  it('a platform-wide not-run unit beside a passing Button unit → the rendered entry is kept; all passing → removed', async () => {
    const root = await repo();
    await accept(root, [renderedFinding(LIGHT)]);
    const gap = await run(root, [a11y('not-run')]);
    expect(gap.code).toBe(1);
    expect(gap.out).toContain('baseline: removed 0');
    expect(await entries(root)).toHaveLength(1);
    const clean = await run(root, [a11y('pass')]);
    expect(clean.out).toContain('baseline: removed 1');
  });

  it("a spec-less screen not-run beside a spec'd Button's passing unit → kept; the screen passing → removed (coverage gaps don't block)", async () => {
    // Button has a spec, so its other states get not-run coverage units (exit 1); those name Button's states, not the platform
    const root = await repo({}, { 'specs/components/button.md': BUTTON });
    await accept(root, [renderedFinding(LIGHT)]);
    const gap = await run(root, [screen('not-run')]);
    expect((await lastReport()).results.map((u) => u.unit)).toContain('web:coverage:Button/hover');
    expect(gap.out).toContain('baseline: removed 0');
    expect(await entries(root)).toHaveLength(1);
    const clean = await run(root, [screen('pass')]);
    expect(clean.code).toBe(1);
    expect(clean.out).toContain('baseline: removed 1');
  });
});

// PR #10 C6, Codex's repro with the real spec-integrity check: core is at observe, so the run exits 0.
describe('--update-baseline after a spec stops loading', () => {
  it("a spec loadSpecs excludes (a missing required heading) → --core-only --update-baseline keeps its unknown-token entries", async () => {
    const root = await repo({}, { 'specs/components/button.md': BUTTON });
    await check(root, { coreOnly: true }, { coreChecks: [specIntegrityCheck] });
    const unknown = (await lastReport()).findings.filter((f) => f.rule === 'core/spec-token-unknown');
    expect(unknown.map((f) => f.snippet)).toEqual(['color.text.on-action', 'radius.control', 'color.text.on-action', 'radius.control', 'color.text.on-action', 'radius.control']);
    await saveBaseline(root, withAccepted({ version: 1, entries: [] }, unknown, REASON_OK, TODAY));
    await writeRepoFile(root, 'specs/components/button.md', BUTTON.replace('## Anatomy\n', '## Anatomie\n'));
    const r = await check(root, { coreOnly: true, updateBaseline: true }, { coreChecks: [specIntegrityCheck] });
    expect(r.code).toBe(0);
    expect((await lastReport()).results.map((u) => u.unit)).toContain('core:spec-file:specs/components/button.md');
    expect(r.out).toMatch(/baseline: removed 0\n$/);
    expect((await entries(root)).map((e) => e.id).sort()).toEqual(unknown.map((f) => f.id).sort());
  });
});

describe('--accept', () => {
  // A first run writes LAST_REPORT_PATH with one new web finding.
  async function ranOnce(): Promise<{ root: string; report: CheckReport }> {
    const root = await repo();
    const r = await check(root, {}, { adapters: [failingWeb()] });
    expect(r.code).toBe(1);
    return { root, report: await lastReport() };
  }

  it("--accept <12-hex> --reason 'Jane Doe: legacy colour, wave 3' → entry added with today's date, out names it, return 0", async () => {
    const { root, report } = await ranOnce();
    const finding = report.findings[0]!;
    vi.mocked(checkRun).mockClear();
    const r = await check(root, { accept: shortId(finding.id), reason: REASON_OK });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`baseline: accepted ${shortId(finding.id)} web/registry-only\n`);
    expect(r.err).toBe('');
    expect(checkRun).not.toHaveBeenCalled();
    expect(await entries(root)).toEqual([
      {
        id: finding.id, scope: 'web', stage: 'source', identity: finding.identity, message: 'raw value 13px in padding',
        reason: REASON_OK, added: TODAY,
      },
    ]);
    // the next run counts it as baselined
    const again = await check(root, {}, { adapters: [failingWeb()] });
    expect(again.code).toBe(0);
  });

  it('the full id is accepted too', async () => {
    const { root, report } = await ranOnce();
    const r = await check(root, { accept: report.findings[0]!.id, reason: REASON_OK });
    expect(r.code).toBe(0);
    expect(await entries(root)).toHaveLength(1);
  });

  it('an unknown prefix → 2', async () => {
    const { root, report } = await ranOnce();
    const other = report.findings[0]!.id.startsWith('sha256:00000000') ? '11111111' : '00000000';
    const r = await check(root, { accept: other, reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toBe(`no finding in the last report has an id starting with ${other}\n`);
    expect(await entries(root)).toEqual([]);
  });

  it('an ambiguous prefix → 2', async () => {
    const root = await repo();
    // a hand-written last report: two findings whose ids share their first 8 hex characters
    const identity = (occurrence: number) => ({
      kind: 'source', rule: 'web/registry-only', file: 'src/a.css', symbol: '.button', snippetHash: `sha256:${'0'.repeat(64)}`, occurrence,
    });
    const a = { ...sourceFinding(), id: `sha256:abcdef01${'1'.repeat(56)}`, identity: identity(0), baselined: false };
    const b = { ...sourceFinding({ line: 14 }), id: `sha256:abcdef01${'2'.repeat(56)}`, identity: identity(1), baselined: false };
    await writeRepoFile(root, LAST_REPORT_PATH, JSON.stringify({ version: 1, findings: [a, b] }));
    const r = await check(root, { accept: 'abcdef01', reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toBe('abcdef01 matches 2 findings in the last report; give more of the id\n');
  });

  it('an already-baselined finding → 2, whether or not the last report knows it yet', async () => {
    const { root, report } = await ranOnce();
    const id = shortId(report.findings[0]!.id);
    expect((await check(root, { accept: id, reason: REASON_OK })).code).toBe(0);
    // the last report is from before the accept
    const stale = await check(root, { accept: id, reason: REASON_OK });
    expect(stale.code).toBe(2);
    expect(stale.err).toBe(`finding ${id} (web/registry-only) is already in the baseline\n`);
    // a fresh run marks it baselined in the last report
    await check(root, {}, { adapters: [failingWeb()] });
    const fresh = await check(root, { accept: id, reason: REASON_OK });
    expect(fresh.code).toBe(2);
    expect(fresh.err).toBe(`finding ${id} (web/registry-only) is already in the baseline\n`);
    expect(await entries(root)).toHaveLength(1);
  });

  it('no last report → 2', async () => {
    const root = await repo();
    const r = await check(root, { accept: '9f3a1c2b4d5e', reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toBe(`no previous run; run ${cliAt(root)} check first\n`);
  });

  it('a last report that is not a check report → 2', async () => {
    const root = await repo();
    await writeRepoFile(root, LAST_REPORT_PATH, '{"version":1}');
    const r = await check(root, { accept: '9f3a1c2b4d5e', reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toBe(`${LAST_REPORT_PATH} is not a check report; run ${cliAt(root)} check again\n`);
  });
});

describe('a malformed last report', () => {
  const ID = `sha256:abcdef01${'1'.repeat(56)}`;
  it.each<[string, Record<string, unknown>]>([
    ['no identity', { id: ID, rule: 'web/x', scope: 'web', stage: 'source' }],
    ['an identity that is not an object', { id: ID, rule: 'web/x', scope: 'web', stage: 'source', identity: 'x' }],
    ['a rule that is not a string', { id: ID, rule: 1, scope: 'web', stage: 'source', identity: {} }],
    ['no scope', { id: ID, rule: 'web/x', stage: 'source', identity: {} }],
    ['no stage', { id: ID, rule: 'web/x', scope: 'web', identity: {} }],
  ])('a finding with %s → 2, not a check report', async (_name, finding) => {
    const root = await repo();
    await writeRepoFile(root, LAST_REPORT_PATH, JSON.stringify({ version: 1, findings: [finding] }));
    const r = await check(root, { accept: 'abcdef01', reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toBe(`${LAST_REPORT_PATH} is not a check report; run ${cliAt(root)} check again\n`);
    expect(await entries(root)).toEqual([]);
  });
});

describe('repo text on error lines and in the --accept messages is escaped', () => {
  const OSC = '\x1b]0;x\x07'; // test input: an OSC window-title sequence, ESC ] 0 ; x BEL
  const SHOWN = '\\u{001B}]0;x\\u{0007}';
  const CONTROL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;
  // one line, then the newline that ends it
  const oneCleanLine = (text: string) => {
    expect(text.endsWith('\n')).toBe(true);
    expect(text.slice(0, -1)).not.toMatch(CONTROL);
  };

  it('a config key holding an escape sequence', async () => {
    const root = await repo({ [OSC]: 1 });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^config error at /);
    expect(r.err).toContain(SHOWN);
    oneCleanLine(r.err);
  });

  it('a baseline key holding an escape sequence', async () => {
    const root = await repo({}, { [BASELINE_PATH]: JSON.stringify({ version: 1, entries: [], [OSC]: 1 }) });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^baseline error at /);
    expect(r.err).toContain(SHOWN);
    oneCleanLine(r.err);
  });

  // review 1 of #219, finding 4. Test input: a finding on the second element printed as `row`, as an adapter numbers it
  it('--accept of a finding whose element is known by its number says how long that name holds', async () => {
    const root = await repo();
    const numbered = (render: Partial<NonNullable<Finding['render']>>): Finding => ({ rule: 'web/x', scope: 'web', stage: 'rendered', message: 'm', render: { component: 'Button', state: 'default', config: { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' }, ...render } });
    await check(root, {}, { adapters: [failingWeb([numbered({ element: 'row (2)', numbered: 'row' }), numbered({ element: 'other (2)' })])] });
    const { findings } = await lastReport();
    const accepted = async (element: string) => {
      const id = shortId(findings.find((f) => f.render?.element === element)!.id);
      return [id, (await check(root, { accept: id, reason: REASON_OK })).out];
    };
    const [id, out] = await accepted('row (2)');
    expect(out).toBe(`baseline: accepted ${id} web/x; row (2) is the element's place among those printed as row, so the entry is as stable as the screen: when an element of that name is added, removed or moved before it, the entry covers another one. An identifier of its own (accessibilityIdentifier on iOS, Modifier.testTag on Android) makes it durable\n`);
    const [plain, said] = await accepted('other (2)'); // its own name
    expect(said).toBe(`baseline: accepted ${plain} web/x\n`);
  });

  it('the --accept echo and the already-baselined message, with a rule from the last report', async () => {
    const root = await repo();
    await check(root, {}, { adapters: [failingWeb([sourceFinding({ rule: `web/x${OSC}` })])] });
    const id = shortId((await lastReport()).findings[0]!.id);
    const r = await check(root, { accept: id, reason: REASON_OK });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`baseline: accepted ${id} web/x${SHOWN}\n`);
    oneCleanLine(r.out);
    const again = await check(root, { accept: id, reason: REASON_OK });
    expect(again.code).toBe(2);
    expect(again.err).toBe(`finding ${id} (web/x${SHOWN}) is already in the baseline\n`);
    oneCleanLine(again.err);
  });
});

describe('input errors', () => {
  it("invalid config → 2, and err is exactly one line 'config error at <field>: …'", async () => {
    const root = await repo({ prefix: 'Not Valid' });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^config error at prefix: \S.*\n$/);
    expect(r.err.split('\n')).toHaveLength(2);
    expect(r.out).toBe('');
  });

  // PR #15: the error is about the file as a whole, so it is only its message (no `config error at (file): `)
  it('a missing config → 2 with the not-found message alone', async () => {
    const root = await tracked({});
    const r = await check(root);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`.izzy-ds/config.json not found; set the project up with ${cliAt(root)} init\n`);
  });

  it("an invalid baseline → 2, and err is exactly one line 'baseline error at <field>: …'", async () => {
    const root = await repo({}, { '.izzy-ds/baseline.json': JSON.stringify({ version: 2, entries: [] }) });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^baseline error at version: \S.*\n$/);
    expect(r.err.split('\n')).toHaveLength(2);
    expect(r.out).toBe('');
  });

  // PR #10 C5: a packageDir whose real path isn't its spelling would drop every web build input spelled from it.
  it.runIf(oneName(CASE_INSENSITIVE))('a packageDir spelled in another letter case than on disk → 2 with the config error line', async () => {
    const root = await repo({ packageDir: 'Apps/Web' }, { 'apps/web/package.json': '{}\n' });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toBe('config error at packageDir: "Apps/Web" is spelled "apps/web" on disk; use that\n');
    expect(r.out).toBe('');
  });

  it.runIf(oneName(NORMALISATION_INSENSITIVE))('one stored in another Unicode normalisation → the same, with both spellings escaped', async () => {
    const root = await repo({ packageDir: 'caf\u00e9' }, { 'cafe\u0301/package.json': '{}\n' });
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toBe('config error at packageDir: "caf\\u00e9" is spelled "cafe\\u0301" on disk; use that\n');
  });

  it.skipIf(process.platform === 'win32')('a symlinked packageDir, or one under a symlink → 2 naming the real path', async () => {
    const root = await repo({ packageDir: 'linked' }, { 'site/package.json': '{}\n', 'packages/web/package.json': '{}\n' });
    await symlink('site', path.join(root, 'linked'));
    await symlink('packages', path.join(root, 'apps'));
    const r = await check(root, {}, { adapters: [adapter('web')] });
    expect(r.code).toBe(2);
    expect(r.err).toBe('config error at packageDir: "linked" is a symlink to "site"; use that\n');
    await writeRepoFile(root, '.izzy-ds/config.json', configText({ packageDir: 'apps/web' }));
    const under = await check(root, {}, { adapters: [adapter('web')] });
    expect(under.code).toBe(2);
    expect(under.err).toBe('config error at packageDir: "apps/web" goes through the symlink "apps" to "packages/web"; use that\n');
  });

  it('a packageDir spelled as on disk, or not there yet → the run goes on', async () => {
    for (const files of [{ 'site/package.json': '{}\n' }, {}] as Record<string, string>[]) {
      const root = await repo({ packageDir: 'site' }, files);
      const r = await check(root, {}, { adapters: [adapter('web')] });
      expect(r.code, JSON.stringify(files)).toBe(0);
      expect(r.err).toBe('');
    }
  });

  it('--accept with an invalid baseline → 2 with the baseline error line', async () => {
    const root = await repo();
    await check(root, {}, { adapters: [failingWeb()] });
    const report = await lastReport();
    await writeRepoFile(root, '.izzy-ds/baseline.json', '{"version":1,"entries":[{}]}');
    const r = await check(root, { accept: shortId(report.findings[0]!.id), reason: REASON_OK });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^baseline error at entries\.0\.\S+: \S.*\n$/);
  });
});

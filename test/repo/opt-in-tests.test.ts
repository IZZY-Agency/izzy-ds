// Which tests run only on request, and which of them no CI job runs (issue #135). A test behind a variable is skipped where
// nobody sets it, so one that breaks stays broken unseen: test/lifecycle/pr29-install-rollback.slow.test.ts did. Every file
// that asks for such a variable is run by a command of ci.yml or nightly.yml that sets it, or stands in NO_JOB with what it
// needs. The Mac-only tests (IZZY_DS_IOS_E2E, and the one test of run-rendered.slow.test.ts that Linux skips) are held by mac-tests.test.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const SLOW = 'IZZY_DS_SLOW_TESTS'; // asked for by a file's name (vitest.config.ts)

const NO_JOB: { variable: string; needs: string; files: string[] }[] = [
  { variable: SLOW, needs: 'the npm registry, for a lockfile the real npm writes', files: ['test/lifecycle/pr29-install-rollback.slow.test.ts'] },
  { variable: SLOW, needs: "npm run build, the web example's packages and Playwright's Chromium", files: ['test/lifecycle/doctor-rendered.slow.test.ts'] },
  {
    variable: 'IZZY_SUDO_TEST_USER', needs: 'a Linux container run as root, with a second account that may use sudo',
    files: ['test/lifecycle/apply-sudo.test.ts', 'test/lifecycle/codex-a-checkout-claim.test.ts', 'test/lifecycle/codex-b-ownstate.test.ts'],
  },
  { variable: 'LOWER_ROOT', needs: 'a repository in the lower layer of an overlayfs mount', files: ['test/lifecycle/apply-round8.test.ts'] },
  { variable: 'LOWER_ROOT2', needs: 'a second one', files: ['test/lifecycle/apply-round8.test.ts'] },
  {
    variable: 'IZZY_SITE', needs: "a checkout of the izzy.agency site; without it the example's texts are held to committed hashes",
    files: [
      'test/adapters/web/scan.test.ts', 'test/examples/copy-proof.test.ts', 'test/examples/ios-copy.test.ts', 'test/examples/izzy-android-strings.test.ts',
      'test/examples/izzy-tokens.test.ts', 'test/support/site-copy.ts', // which copy-proof.update.test.ts asks
    ],
  },
];
// Set in ci.yml or nightly.yml, for the files that read them.
const IN_CI = ['IZZY_DS_ANDROID_E2E', 'IZZY_DS_ANDROID_EMULATOR', 'IZZY_DS_ANDROID_INTEGRATION', 'IZZY_DS_INSTALLED_PACKAGE', 'IZZY_KILL_SWEEP'];
// Every other variable the tests read by name, and why none of them hides a test.
const NO_GATE: Record<string, string[]> = {
  'held by mac-tests.test.ts': ['IZZY_DS_IOS_E2E', 'IZZY_DS_IOS_CHECKER', 'IZZY_DS_REQUIRE_MAC_TESTS'],
  'a developer writes a committed file again with it: no check, and never for CI': [
    'IZZY_DS_UPDATE_KIT_FIXTURE', 'UPDATE_AXE_RULES', 'UPDATE_EXAMPLE_KIT', 'UPDATE_KIT_CATALOG', 'UPDATE_SITE_COPY',
  ],
  'makes a test stricter, or says where its output or its payload is': [
    'IZZY_DS_ANDROID_PAYLOAD', 'IZZY_DS_E2E_LOG', 'IZZY_DS_IOS_E2E_OUT', 'IZZY_DS_REAL_OUT', 'IZZY_DS_REQUIRE_ANDROID_TOOLS', 'IZZY_DS_REQUIRE_CHROMIUM',
  ],
  'set by a test for what it starts, or read from there': [
    'FAKE_PLAYWRIGHT_LOG', 'FAKE_PLAYWRIGHT_MODE', 'IZZY_DS_PSEUDO', 'IZZY_DS_TEST_CHILD_CPU', 'IZZY_DS_TEST_MOTION_FAILURE', 'IZZY_TEST_CONFIG',
    'IZZY_TEST_ENV', 'IZZY_TEST_FILE', 'IZZY_TEST_PORT', 'TEST_RUNNER_IZZY_DS_RUN_PLAN',
  ],
  'the machine\'s, or a tool\'s own': [
    'ANDROID_HOME', 'ANDROID_SERIAL', 'CHROME_PATH', 'CI', 'DEVELOPER_DIR', 'GCM_INTERACTIVE', 'GITHUB_ACTIONS', 'GIT_ALLOW_PROTOCOL', 'GIT_ASKPASS',
    'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_NO_LAZY_FETCH', 'GIT_TERMINAL_PROMPT', 'GIT_TEST_ASSUME_DIFFERENT_OWNER', 'GRADLE_USER_HOME', 'HOME',
    'IMPECCABLE_BIN', 'IMPECCABLE_BROWSER', 'IMPECCABLE_DOWNLOAD_BASE', 'IMPECCABLE_HOME', 'IZZY_DS_JAVA_HOME', 'JAVA_HOME', 'NODE_OPTIONS',
    'NODE_V8_COVERAGE', 'PATH', 'PLAYWRIGHT_BROWSERS_PATH', 'PUPPETEER_DANGEROUS_NO_SANDBOX', 'PUPPETEER_EXECUTABLE_PATH', 'SSH_ASKPASS', 'TMPDIR',
    'XDG_CONFIG_HOME',
  ],
};
// Where a name is computed (process.env[name]), which no scan reads: what it can be there.
const COMPUTED: Record<string, string[]> = {
  'test/adapters/web/impeccable-run.test.ts': [], // puts back what it changed
  'test/adapters/web/run-rendered.slow.test.ts': [], // the same
  'test/helpers/git-ownership.ts': [], // the same
  'test/lifecycle/apply-round8.test.ts': ['LOWER_ROOT', 'LOWER_ROOT2'],
};

const SELF = 'test/repo/opt-in-tests.test.ts';
const sources = new Map(readdirSync('test', { recursive: true, encoding: 'utf8' }).map((f) => `test/${f.replaceAll('\\', '/')}`)
  .filter((f) => /\.(?:ts|mjs)$/.test(f) && !f.startsWith('test/fixtures/') && f !== SELF).sort().map((f) => [f, readFileSync(f, 'utf8')]));

/** The variables each file reads by name, from process.env or an env handed to it, and the slow tests by their names. */
function asked(files: Map<string, string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [f, source] of files) {
    const names = new Set([...source.matchAll(/\benv(?:\.|\[['"])([A-Z][A-Z0-9_]*)\b/g)].map((m) => m[1]!));
    for (const name of COMPUTED[f] ?? []) names.add(name);
    names.delete(SLOW);
    if (f.endsWith('.slow.test.ts')) names.add(SLOW);
    for (const name of names) out.set(name, [...(out.get(name) ?? []), f]);
  }
  return out;
}

interface Step { run?: string; if?: unknown; 'continue-on-error'?: unknown; with?: { script?: string } }
interface Job { if?: unknown; strategy?: { matrix?: Record<string, unknown> }; steps?: Step[] }
/** A step's text as each leg of its job's matrix runs it (`${{ matrix.<key> }}` with every value of that key's list). */
const legs = (job: Job, text: string) => Object.entries(job.strategy?.matrix ?? {}).reduce(
  (texts, [key, values]) => (Array.isArray(values) ? texts.flatMap((t) => (t.includes(`\${{ matrix.${key} }}`) ? values.map((v) => t.replaceAll(`\${{ matrix.${key} }}`, String(v))) : [t])) : texts), [text]);
/** Every vitest command that sets a variable and always runs, on each pull request or each night: the variables, and the paths it is given. */
const commandsOf = (jobs: Record<string, Job>) => Object.values(jobs)
  .filter((job) => job.if === undefined).flatMap((job) => (job.steps ?? [])
    .filter((s) => s.if === undefined && s['continue-on-error'] === undefined)
    .flatMap((s) => legs(job, `${s.run ?? ''}\n${s.with?.script ?? ''}`)))
  .flatMap((text) => [...text.matchAll(/((?:\b[A-Z][A-Z0-9_]*=(?:"[^"]*"|\S+) )+)npx vitest run((?: +[^\s&|;]+)*)/g)])
  .map((m) => ({ sets: [...m[1]!.matchAll(/([A-Z][A-Z0-9_]*)=/g)].map((v) => v[1]!), paths: m[2]!.trim().split(/ +/).filter((p) => !/^--[\w.-]+=/.test(p)) }));
const commands = ['ci.yml', 'nightly.yml'].flatMap((f) => commandsOf((parse(readFileSync(`.github/workflows/${f}`, 'utf8')) as { jobs: Record<string, Job> }).jobs));
const runs = (variable: string, file: string) => commands.some((c) => c.sets.includes(variable) && c.paths.some((p) => file === p || file.startsWith(`${p}/`)));

const known = [SLOW, ...NO_JOB.map((n) => n.variable), ...IN_CI, ...Object.values(NO_GATE).flat()];
const noJob = (files: Map<string, string>) =>
  [...asked(files)].filter(([v]) => v === SLOW || IN_CI.includes(v) || NO_JOB.some((n) => n.variable === v))
    .flatMap(([v, list]) => list.filter((f) => !runs(v, f)).map((f) => `${v} ${f}`)).sort();

describe('the tests that run only on request', () => {
  it('each is run by a job of ci.yml or nightly.yml, or stands in the list of those that none runs', () => {
    expect(noJob(sources)).toEqual(NO_JOB.flatMap((n) => n.files.map((f) => `${n.variable} ${f}`)).sort());
  });

  it('every variable the tests read has its place, once, and none outlives its use', () => {
    expect([...asked(sources).keys()].filter((v) => !known.includes(v))).toEqual([]);
    expect(known.filter((v) => !asked(sources).has(v))).toEqual([]);
    const placed = [SLOW, ...new Set(NO_JOB.map((n) => n.variable).filter((v) => v !== SLOW)), ...IN_CI, ...Object.values(NO_GATE).flat()];
    expect(placed.filter((v, n) => placed.indexOf(v) !== n)).toEqual([]);
  });

  it('every file that computes a variable\'s name says which it can be', () => {
    const computes = [...sources].filter(([, s]) => /\bprocess\.env\[(?!['"])/.test(s)).map(([f]) => f);
    expect(computes).toEqual(Object.keys(COMPUTED).sort());
  });

  // test inputs: made-up files
  it('a new slow test that no job runs fails the list, and one in a folder that a job runs does not', () => {
    const more = noJob(new Map([...sources, ['test/lifecycle/made-up.slow.test.ts', ''], ['test/adapters/web/made-up.slow.test.ts', '']]));
    expect(more.filter((f) => f.includes('made-up'))).toEqual([`${SLOW} test/lifecycle/made-up.slow.test.ts`]);
  });

  it('a new variable has no place', () => {
    const files = new Map([['test/made-up.test.ts', "describe.runIf(process.env.MADE_UP === '1')('x', () => {});"]]);
    expect([...asked(files).keys()].filter((v) => !known.includes(v))).toEqual(['MADE_UP']);
  });

  // test input: a made-up job
  it('a matrix job runs the file of each leg, and a leg taken out runs no more', () => {
    const job = (file: string[]) => commandsOf({ sweep: { strategy: { matrix: { file } }, steps: [{ run: 'MADE_UP=1 npx vitest run ${{ matrix.file }} --reporter=json' }] } });
    expect(job(['test/a.test.ts', 'test/b.test.ts'])).toEqual([{ sets: ['MADE_UP'], paths: ['test/a.test.ts'] }, { sets: ['MADE_UP'], paths: ['test/b.test.ts'] }]);
    expect(job(['test/a.test.ts'])).toEqual([{ sets: ['MADE_UP'], paths: ['test/a.test.ts'] }]);
  });

  it('every vitest command that sets a variable names its files, so the list can tell what it runs', () => {
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.flatMap((c) => c.paths).filter((p) => !/^test\/[\w./-]+$/.test(p))).toEqual([]);
  });
});

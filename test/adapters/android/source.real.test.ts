// The source stage with the real pinned detekt engines (Plan 6 Task 8): runAndroidSource through the real runProcess,
// on a copy of the real fixture repo (test/fixtures/android/reports/real/repo), so the arguments, exit codes and report
// paths are proven on the tools themselves. It is skipped, with the reason in its name, only where no JDK is set
// (IZZY_DS_JAVA_HOME or JAVA_HOME) or a pinned tool is not in the cache (`izzy-ds tools fetch android --all`); a JDK
// that is not 21 or a cached tool that is not the pinned file FAILS the suite with the reason (E13 of PR #123). CI has
// no Java, so it is skipped there.
// The rules JAR here is a stub holding only the kit's config keys: no rules and no analysed-files listener, so it shows
// on the real engines that a run whose rules JAR did not report the files it analysed proves nothing for any file (S01
// of PR #108). The kit's real JARs on both engines are test/adapters/android/detekt.real.test.ts. Lint needs a real
// Android project and the kit's Gradle plugin (Task 17): fake runner only.
import { cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runProcess, type Runner } from '../../../src/adapters/android/exec.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { runAndroidSource } from '../../../src/adapters/android/source.js';
import { ANDROID_EXTERNAL_TOOLS, verifiedToolPath } from '../../../src/adapters/android/tools.js';
import type { Registry } from '../../../src/core/registry.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig, fixtureRoles } from './fixtures.js';

const FIXTURE = fileURLToPath(new URL('../../fixtures/android/reports/real/repo', import.meta.url));

async function readiness(): Promise<{ java: string } | { skip: string } | { fail: string }> {
  const env = { ...process.env, PATH: '' }; // only an explicitly set JDK, never whatever is on PATH
  const candidate = locateJava(androidOptionsSchema.parse({}), env);
  if ('problem' in candidate) return { skip: `no JDK 21 set in IZZY_DS_JAVA_HOME or JAVA_HOME (${candidate.problem})` };
  const java = await probeJava(candidate, env, runProcess);
  if ('problem' in java) return { fail: `the JDK set is not usable: ${java.problem}` };
  for (const t of ANDROID_EXTERNAL_TOOLS) {
    const state = await verifiedToolPath(t, process.env);
    if ('problem' in state && state.problem === 'missing') return { skip: `${t.id} ${t.version} is not in the tools cache; run izzy-ds tools fetch android --all` };
    if ('problem' in state) return { fail: `${t.id} ${t.version} in the tools cache is not the pinned file (${state.problem}: ${state.path}); run izzy-ds tools fetch android --all` };
  }
  return { java: java.bin };
}
const ready = await readiness();
const title = 'skip' in ready ? `runAndroidSource on the real detekt engines (skipped: ${ready.skip})` : 'runAndroidSource on the real detekt engines';

// present but not right: one failing test with the reason, never a skip
describe.runIf('fail' in ready)('runAndroidSource on the real detekt engines: provisioning', () => {
  it('the JDK and the cached tools pass their checks', () => {
    throw new Error((ready as { fail: string }).fail);
  });
});

describe.skipIf(!('java' in ready))(title, () => {
  let root: string;
  let work: string;
  const stubs: Record<string, string> = {};
  beforeAll(async () => {
    root = realpathSync(tempDir('izzy-android-real-'));
    work = realpathSync(tempDir('izzy-android-real-stub-'));
    cpSync(FIXTURE, root, { recursive: true });
    if (process.platform !== 'win32') {
      cpSync(path.join(root, 'android/app/src/main/kotlin/demo/Screen.kt'), path.join(root, 'android/app/src/main/kotlin/demo/Comma,Screen.kt'));
    }
    mkdirSync(path.join(root, 'tokens-dist/android'), { recursive: true });
    writeFileSync(path.join(root, 'tokens-dist/android/izzy-ds-material-roles.json'), JSON.stringify(fixtureRoles()));
    // The stub rules JAR: only the config keys the kit's rule set declares, so both engines accept izzy-ds's detekt.yml.
    // Without analysedFilesReport among them, both refuse it (exit 3, "Property 'IzzyDs>analysedFilesReport' is misspelled
    // or does not exist": evidence/probe-v1/stub.out in the ledger of Plan 6 Tasks 15 and 16).
    mkdirSync(path.join(work, 'config'));
    writeFileSync(path.join(work, 'config/config.yml'), 'IzzyDs:\n  active: true\n  analysedFilesReport: \'\'\n  DsTokenUse:\n    active: true\n    registrySymbols: []\n    aliasSymbols: []\n');
    const jar = path.join(path.dirname((ready as { java: string }).java), process.platform === 'win32' ? 'jar.exe' : 'jar');
    for (const engine of ['v1', 'v2']) {
      stubs[engine] = path.join(work, `stub-rules-${engine}.jar`);
      const r = await runProcess(jar, ['cf', stubs[engine]!, 'config/config.yml'], { cwd: work, timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(`jar failed: ${r.stderr}`);
    }
  }, 120_000);
  afterAll(() => {
    for (const d of [root, work]) rmSync(d, { recursive: true, force: true });
  });

  it('runs detekt 1.23.8 with compose-rules 0.4.24, and 2.0.0-alpha.6 for a path 1.23.8 cannot be given; without the kit\'s list no file passes', async () => {
    const registry: Registry = { version: 1, prefix: 'ds', tokens: [], generated: { web: [], ios: [], android: [] } };
    const options = { composeRules: true };
    const config = androidConfig({ platforms: { android: { level: 'strict', source: ['android/**/*.kt'], options } } });
    const calls: { args: string[]; code: number | null; timedOut: boolean }[] = [];
    const run: Runner = async (cmd, args, opts) => {
      const r = await runProcess(cmd, args, opts);
      calls.push({ args, code: r.code, timedOut: r.timedOut });
      return r;
    };
    const units: CheckUnitResult[] = await runAndroidSource(
      { root, config, options: androidOptionsSchema.parse(options), registry, specs: [], tier: 'edit', scope: { all: true } },
      { run, env: process.env, rulesJar: async (e) => stubs[e]!, trusted: async () => false },
    );
    console.info(JSON.stringify(calls.map((c) => ({ args: c.args.map((a) => a.replaceAll(root, '<repo>')), code: c.code })), null, 1));
    // java -version, then detekt 1.23.8 (exit 2: issues found), then 2.0.0-alpha.6 (exit 0 with --fail-on-severity never)
    const jars = calls.map((c) => (c.args[0] === '-jar' ? path.basename(c.args[1]!) : c.args[0]));
    const expected = ['-version', 'detekt-cli-1.23.8-all.jar', ...(process.platform === 'win32' ? [] : ['detekt-cli-2.0.0-alpha.6-all.jar'])];
    expect(jars).toEqual(expected);
    expect(calls.map((c) => c.code)).toEqual(process.platform === 'win32' ? [0, 2] : [0, 2, 0]);
    const at = (f: string) => units.find((u) => u.unit === `android:source:detekt:android/app/src/main/kotlin/demo/${f}`)!;
    // The stub JAR holds no rules and no listener: neither engine reports which files it analysed with the kit's rules,
    // so no file passes, whatever its report holds (S01). 2.0.0-alpha.6's report also lists none of the kit's rules.
    const kotlin = units.filter((u) => u.unit.startsWith('android:source:detekt:'));
    expect(kotlin.length).toBe(process.platform === 'win32' ? 6 : 7);
    expect(kotlin.filter((u) => u.outcome !== 'error')).toEqual([]);
    // a report that holds findings keeps them on the error unit; the list is what proves nothing (E03 of PR #123)
    expect(at('Clean.kt').detail).toBe("detekt 1.23.8 can't show this file clean: its analysed-files list proves nothing (see android:source:detekt); its findings stand");
    const problems = units.find((u) => u.unit === 'android:source:detekt')!.detail!;
    expect(problems).toMatch(/detekt 1\.23\.8 on 6 file\(s\).*its analysed-files list \S+v1-0000\.files\.json could not be read/);
    if (process.platform !== 'win32') expect(problems).toMatch(/is not a report detekt 2\.0\.0-alpha\.6 writes: its driver lists none of the izzy-ds rules/);
  }, 300_000);
});

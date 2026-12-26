// The readiness judgement both real-engine suites share (G11 of PR #123's second review), as a table of its inputs, so
// it runs on every CI runner: the artifacts' states are test inputs, the JDK is a temp folder holding an empty launcher
// file (test input) and a runner that answers `-version` with a banner (test input). Nothing here runs Java.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { tempDir } from '../../helpers/temp.js';
import { judgeReadiness, type Artifact } from './real-readiness.js';

// test input: a JDK folder with an (empty) launcher; the runner below decides what it answers
function jdk(): string {
  const home = tempDir('izzy-readiness-jdk-');
  mkdirSync(path.join(home, 'bin'));
  const bin = path.join(home, 'bin', javaLauncherName());
  writeFileSync(bin, '');
  chmodSync(bin, 0o755);
  return home;
}
const banner = (major: number): string => `openjdk version "${major}.0.2" 2024-01-16\nOpenJDK Runtime Environment (build ${major}.0.2+13)\n`;
function runner(major: number): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const run: Runner = async (_cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: '', stderr: banner(major), timedOut: false, cut: [] };
  };
  return { run, calls };
}
// test inputs: an artifact in each state
const ok = (id: string): Artifact => ({ id, check: async () => ({ path: `/test-input/${id}` }) });
const missing = (id: string): Artifact => ({ id, check: async () => ({ missing: `${id} is missing; provision it` }) });
const bad = (id: string): Artifact => ({ id, check: async () => ({ bad: `${id} is not the pinned file` }) });
const all = (): Artifact[] => [ok('detekt-v1'), ok('detekt-v2'), ok('compose-v1'), ok('jar-v1'), ok('jar-v2')];

describe('judgeReadiness', () => {
  it('nothing provisioned, an ambient Java 17 in JAVA_HOME: skip, and Java is never run', async () => {
    const { run, calls } = runner(17);
    const r = await judgeReadiness([missing('detekt-v1'), missing('detekt-v2'), missing('jar-v1')], { JAVA_HOME: jdk() }, run);
    expect(r).toEqual({ skip: expect.stringContaining('detekt-v1 is missing') });
    expect(calls).toEqual([]);
  });
  it('everything provisioned, Java 17: fail', async () => {
    const r = await judgeReadiness(all(), { JAVA_HOME: jdk() }, runner(17).run);
    expect(r).toEqual({ fail: expect.stringMatching(/the JDK set is not usable: .*Java 17/) });
  });
  it('one artifact missing and another corrupt: fail, naming the corrupt one, whatever comes first', async () => {
    const { run, calls } = runner(21);
    const r = await judgeReadiness([missing('detekt-v1'), ok('detekt-v2'), bad('jar-v2')], {}, run);
    expect(r).toEqual({ fail: expect.stringContaining('jar-v2 is not the pinned file') });
    expect(calls).toEqual([]);
  });
  it('every artifact is checked, none skipped after the first problem', async () => {
    const seen: string[] = [];
    const spy = (a: Artifact): Artifact => ({ id: a.id, check: async () => (seen.push(a.id), a.check()) });
    await judgeReadiness([missing('a'), bad('b'), missing('c'), ok('d')].map(spy), {}, runner(21).run);
    expect(seen.sort()).toEqual(['a', 'b', 'c', 'd']);
  });
  it('everything provisioned, JAVA_HOME naming a folder without bin/java: fail', async () => {
    const home = tempDir('izzy-readiness-nojava-');
    const r = await judgeReadiness(all(), { JAVA_HOME: home }, runner(21).run);
    expect(r).toEqual({ fail: expect.stringMatching(/the JDK set is not usable: JAVA_HOME .* does not exist/) });
  });
  it.skipIf(process.platform === 'win32')('everything provisioned, a launcher that is not executable: fail', async () => {
    const home = jdk();
    chmodSync(path.join(home, 'bin', javaLauncherName()), 0o644);
    const r = await judgeReadiness(all(), { IZZY_DS_JAVA_HOME: home }, runner(21).run);
    expect(r).toEqual({ fail: expect.stringMatching(/IZZY_DS_JAVA_HOME .* is not executable/) });
  });
  it('everything provisioned, no JDK variable set (a java on PATH does not count): skip with the reason', async () => {
    const r = await judgeReadiness(all(), { PATH: path.join(jdk(), 'bin') }, runner(21).run);
    expect(r).toEqual({ skip: expect.stringMatching(/no JDK set in IZZY_DS_JAVA_HOME or JAVA_HOME/) });
  });
  // ci.yml's android-native job provisions everything and sets the variable: there a skip would be a green job that
  // proved nothing
  it('IZZY_DS_REQUIRE_ANDROID_TOOLS=1 turns each skip into a failure with the same reason', async () => {
    const required = { IZZY_DS_REQUIRE_ANDROID_TOOLS: '1' };
    const tool = await judgeReadiness([ok('detekt-v1'), missing('jar-v1')], { ...required, JAVA_HOME: jdk() }, runner(21).run);
    expect(tool).toEqual({ fail: 'IZZY_DS_REQUIRE_ANDROID_TOOLS=1, but jar-v1 is missing; provision it' });
    const java = await judgeReadiness(all(), required, runner(21).run);
    expect(java).toEqual({ fail: 'IZZY_DS_REQUIRE_ANDROID_TOOLS=1, but no JDK set in IZZY_DS_JAVA_HOME or JAVA_HOME' });
  });

  it('everything provisioned, Java 21: ready, with the launcher and every artifact path', async () => {
    const { run, calls } = runner(21);
    const r = await judgeReadiness(all(), { JAVA_HOME: jdk() }, run);
    expect(r).toMatchObject({ java: expect.stringMatching(/java(\.exe)?$/), paths: { 'jar-v1': '/test-input/jar-v1', 'detekt-v2': '/test-input/detekt-v2' } });
    expect(calls).toEqual([['-version']]);
  });
});

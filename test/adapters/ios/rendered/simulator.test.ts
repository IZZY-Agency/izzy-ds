import { ownOf } from '../../../../src/adapters/ios/tool-output.js';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSummary, RUN_PLAN_TEST_URL, runPlanTestProblem, summaryProblem, withResultBundle } from '../../../../src/adapters/ios/rendered/result-bundle.js';
import { bootIfNeeded, findSimulator, NoSimulatorError, shutdownSimulator } from '../../../../src/adapters/ios/rendered/simulator.js';
import { IosToolError } from '../../../../src/adapters/ios/toolchain.js';
import { simulatorOrSkip } from '../../../helpers/ios-simulator.js';
import { fakeExec, done } from './support.js';

// Recorded on this Mac (Xcode 27.0, 2026-12-08) with `xcrun simctl list devices available --json`; the device ids,
// paths, sizes and dates are replaced (test input), the rest is the tool's own output.
const LIST = readFileSync('test/adapters/ios/rendered/fixtures/simctl-list-devices-available.json', 'utf8');
const IPHONE_17 = '00000000-0000-4000-8000-000000000007';
// Recorded the same day: `xcrun simctl boot <udid>` on a device another process had already booted.
const ALREADY_BOOTED = 'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted\n';
const ENV = { DEVELOPER_DIR: '/test-input/Xcode.app/Contents/Developer' };

describe('findSimulator', () => {
  it('finds the pinned device in the pinned runtime from simctl’s real list', async () => {
    const { exec, calls } = fakeExec(() => done(0, LIST));
    expect(await findSimulator('iPhone 17', 'iOS 27.0', ENV, exec)).toEqual({ udid: IPHONE_17, state: 'Shutdown' });
    expect(calls.map((c) => [c.file, c.args])).toEqual([['/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json']]]);
    expect(calls[0]!.opts.env).toEqual(ENV);
  });

  it('a device or runtime that is not there is an IosToolError naming both, and never creates one', async () => {
    const { exec, calls } = fakeExec(() => done(0, LIST));
    await expect(findSimulator('iPhone 99', 'iOS 27.0', ENV, exec)).rejects.toThrow(/no available simulator "iPhone 99" on iOS 27\.0/);
    await expect(findSimulator('iPhone 17', 'iOS 26.0', ENV, exec)).rejects.toBeInstanceOf(IosToolError);
    expect(calls.every((c) => c.args.slice(0, 2).join(' ') === 'simctl list')).toBe(true);
  });

  it.each([
    ['unavailable', { isAvailable: false }],
    ['without availability', { isAvailable: undefined }],
  ])('a matching record %s is no simulator, and nothing but the list runs (D13)', async (_name, over) => {
    const doc = JSON.parse(LIST) as { devices: Record<string, Record<string, unknown>[]> };
    const rt = doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0']!;
    Object.assign(rt.find((d) => d.name === 'iPhone 17')!, over);
    const { exec, calls } = fakeExec(() => done(0, JSON.stringify(doc)));
    await expect(findSimulator('iPhone 17', 'iOS 27.0', ENV, exec)).rejects.toThrow(/no available simulator "iPhone 17" on iOS 27\.0/);
    expect(calls).toHaveLength(1);
  });

  // issue #208, case 4: simctl lists the device, so it is not absent, and the suite that skips without it must not skip
  it('an available device whose udid is not a UUID is an error of the lookup, not an absent device', async () => {
    const doc = JSON.parse(LIST) as { devices: Record<string, { name: string; udid: string }[]> };
    const rt = doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0']!;
    const mine = rt.find((d) => d.name === 'iPhone 17')!;
    const twin = { ...mine };
    mine.udid = '-test-input';
    const why = 'xcrun simctl list gives the available simulator "iPhone 17" on iOS 27.0 the udid "-test-input", which is not a UUID, so izzy-ds can\'t use it';
    for (const devices of [rt, [...rt, twin]]) { // also beside a sound device of that name: simctl's list is broken either way
      doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0'] = devices;
      const { exec, calls } = fakeExec(() => done(0, JSON.stringify(doc)));
      const err: unknown = await findSimulator('iPhone 17', 'iOS 27.0', ENV, exec).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosToolError);
      expect(err).not.toBeInstanceOf(NoSimulatorError);
      expect((err as Error).message).toBe(why);
      expect(calls).toHaveLength(1); // the udid never reaches a command (D13)
      await expect(simulatorOrSkip('some.e2e', 'iPhone 17', 'iOS 27.0', ENV, exec)).rejects.toThrow(why);
    }
  });

  it('a device of that name under another runtime is not the pinned one (D13)', async () => {
    const doc = JSON.parse(LIST) as { devices: Record<string, Record<string, unknown>[]> };
    const rt = doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0']!;
    const mine = rt.find((d) => d.name === 'iPhone 17')!;
    doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-26-0'] = [{ ...mine, udid: '00000000-0000-4000-8000-000000000098' }];
    doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0'] = rt.filter((d) => d !== mine);
    await expect(findSimulator('iPhone 17', 'iOS 27.0', ENV, fakeExec(() => done(0, JSON.stringify(doc))).exec)).rejects.toThrow(/no available simulator/);
  });

  it('two devices with the name is an error, not a guess', async () => {
    const doc = JSON.parse(LIST) as { devices: Record<string, { name: string; udid: string }[]> };
    const rt = doc.devices['com.apple.CoreSimulator.SimRuntime.iOS-27-0']!;
    rt.push({ ...rt.find((d) => d.name === 'iPhone 17')!, udid: '00000000-0000-4000-8000-000000000099' });
    const { exec } = fakeExec(() => done(0, JSON.stringify(doc)));
    await expect(findSimulator('iPhone 17', 'iOS 27.0', ENV, exec)).rejects.toThrow(/2 available simulators/);
  });

  it('simctl failing or printing something else is an IosToolError', async () => {
    await expect(findSimulator('iPhone 17', 'iOS 27.0', ENV, fakeExec(() => done(1, '', 'boom')).exec)).rejects.toThrow(/simctl list exited 1/);
    await expect(findSimulator('iPhone 17', 'iOS 27.0', ENV, fakeExec(() => done(0, 'not json')).exec)).rejects.toThrow(/simctl list/);
  });
});

describe('bootIfNeeded and shutdown (the simulator is shared)', () => {
  it('Booted: false, nothing spawned', async () => {
    const { exec, calls } = fakeExec(() => done(0));
    expect(await bootIfNeeded({ udid: IPHONE_17, state: 'Booted' }, ENV, exec)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('Shutdown: boots, waits for bootstatus, and says this run booted it', async () => {
    const { exec, calls } = fakeExec(() => done(0));
    expect(await bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec)).toBe(true);
    expect(calls.map((c) => c.args)).toEqual([['simctl', 'boot', IPHONE_17], ['simctl', 'bootstatus', IPHONE_17]]);
  });

  it('booted by someone else between the list and the boot: false, so this run never shuts it down', async () => {
    const { exec, calls } = fakeExec((_f, args) => (args[1] === 'boot' ? done(149, '', ALREADY_BOOTED) : done(0)));
    expect(await bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec)).toBe(false);
    expect(calls.map((c) => c.args[1])).toEqual(['boot', 'bootstatus']);
  });

  it('any other failed boot is an ios:rendered:run error in simctl’s own words, and nothing is shut down', async () => {
    // test input: the same exit code with another text, and another code with the booted text
    for (const r of [done(149, '', 'Unable to boot device in current state: Shutting Down'), done(1, '', 'Unable to boot device in current state: Booted'), done(1, '', 'no')]) {
      const { exec, calls } = fakeExec(() => r);
      const err = await bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosToolError);
      expect((err as IosToolError).tool).toBe('run');
      expect((err as Error).message).toContain(r.stderr.trim());
      expect(calls.map((c) => c.args[1])).toEqual(['boot']);
    }
  });

  it('a wait that times out or throws after this run’s boot shuts the device down', async () => {
    for (const wait of [() => ({ ...done(0), code: null, timedOut: true }), () => { throw new Error('test input: spawn failed'); }]) {
      const { exec, calls } = fakeExec((_f, args) => (args[1] === 'bootstatus' ? wait() : done(0)));
      await expect(bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec)).rejects.toBeInstanceOf(IosToolError);
      expect(calls.map((c) => c.args[1])).toEqual(['boot', 'bootstatus', 'shutdown']);
    }
    // booted by someone else: a failed wait shuts nothing down
    const { exec, calls } = fakeExec((_f, args) => (args[1] === 'boot' ? done(149, '', ALREADY_BOOTED) : done(2)));
    await expect(bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec)).rejects.toBeInstanceOf(IosToolError);
    expect(calls.map((c) => c.args[1])).toEqual(['boot', 'bootstatus']);
  });

  it('a failed wait after this run’s boot shuts it down first', async () => {
    const { exec, calls } = fakeExec((_f, args) => (args[1] === 'bootstatus' ? done(2) : done(0)));
    await expect(bootIfNeeded({ udid: IPHONE_17, state: 'Shutdown' }, ENV, exec)).rejects.toBeInstanceOf(IosToolError);
    expect(calls.map((c) => c.args[1])).toEqual(['boot', 'bootstatus', 'shutdown']);
  });

  it('shutdownSimulator spawns simctl shutdown for that one device, and returns a failure as text', async () => {
    const { exec, calls } = fakeExec(() => done(0));
    expect(await shutdownSimulator(IPHONE_17, ENV, exec)).toBeNull();
    expect(calls.map((c) => c.args)).toEqual([['simctl', 'shutdown', IPHONE_17]]);
    expect(await shutdownSimulator(IPHONE_17, ENV, fakeExec(() => done(149, '', 'x')).exec)).toMatch(/exited 149/);
  });
});

describe('withResultBundle (the one write outside the repository)', () => {
  it('a fresh folder under the system temp folder each time, removed after, also when fn throws', async () => {
    const seen: string[] = [];
    await withResultBundle(async (b) => {
      seen.push(b);
      expect(existsSync(path.dirname(b))).toBe(true);
      expect(existsSync(b)).toBe(false); // xcodebuild refuses an existing bundle path
    });
    await expect(withResultBundle(async (b) => {
      seen.push(b);
      throw new Error('test input: the runner threw');
    })).rejects.toThrow('the runner threw');
    expect(seen[0]).not.toBe(seen[1]);
    for (const b of seen) {
      expect(path.basename(b)).toBe('result.xcresult');
      expect(path.dirname(path.dirname(b))).toBe(tmpdir());
      expect(existsSync(path.dirname(b))).toBe(false);
    }
  });

  it('readSummary reads xcresulttool’s summary, or says why it can’t', async () => {
    const summary = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-failed.json', 'utf8');
    const { exec, calls } = fakeExec(() => done(0, summary));
    const r = await readSummary('/test-input/result.xcresult', ENV, exec);
    expect('json' in r && r.json).toBe(summary);
    expect('summary' in r && r.summary).toMatchObject({ result: 'Failed', totalTestCount: 1, deviceIds: [IPHONE_17] });
    expect(calls[0]!.args).toEqual(['xcresulttool', 'get', 'test-results', 'summary', '--path', '/test-input/result.xcresult', '--compact']);
    expect(await readSummary('/b', ENV, fakeExec(() => done(1)).exec)).toEqual({ problem: 'xcrun xcresulttool exited 1' });
    expect(await readSummary('/b', ENV, fakeExec(() => ({ ...done(0, summary), overflowed: true })).exec)).toHaveProperty('problem');
    expect(await readSummary('/b', ENV, fakeExec(() => done(0, '{"result":"Passed"}')).exec)).toHaveProperty('problem');
    expect(await readSummary('/b', ENV, fakeExec(() => { throw new Error('test input: spawn failed'); }).exec)).toEqual({ problem: 'xcrun xcresulttool could not run: test input: spawn failed' });
  });

  it('summaryProblem: only a Passed summary with passed tests and none failed, every record on the selected device, proves a pass (review 2 F01, F02)', async () => {
    const passed = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-passed.json', 'utf8');
    const r = await readSummary('/b', ENV, fakeExec(() => done(0, passed)).exec);
    if (!('summary' in r)) throw new Error('unreadable');
    expect(r.summary).toMatchObject({ passed: 1, failed: 0, skipped: 0, deviceIds: [IPHONE_17] });
    const own = ownOf([], {});
    expect(summaryProblem(r.summary, IPHONE_17, own)).toBeNull();
    expect(summaryProblem(r.summary, IPHONE_17.toLowerCase(), own)).toBeNull(); // the selected id in another letter case
    expect(summaryProblem({ ...r.summary, deviceIds: [IPHONE_17, IPHONE_17] }, IPHONE_17, own)).toBeNull(); // repeated configurations
    expect(summaryProblem(r.summary, '00000000-0000-4000-8000-000000000099', own)).toMatch(/another device/);
    expect(summaryProblem({ ...r.summary, deviceIds: [IPHONE_17, '00000000-0000-4000-8000-000000000099'] }, IPHONE_17, own)).toMatch(/another device/);
    expect(summaryProblem({ ...r.summary, deviceIds: [] }, IPHONE_17, own)).toMatch(/names no device/); // F01: no device record proves nothing
    // F02: a run of skipped tests only proves nothing; a failed count contradicts Passed
    expect(summaryProblem({ ...r.summary, totalTestCount: 1, passed: 0, skipped: 1 }, IPHONE_17, own)).toMatch(/no test passed \(1 skipped\)/);
    expect(summaryProblem({ ...r.summary, failed: 1 }, IPHONE_17, own)).toMatch(/1 failed/);
    expect(summaryProblem({ ...r.summary, result: 'Failed' }, IPHONE_17, own)).toBe('the result bundle says Failed');
    expect(summaryProblem({ ...r.summary, failures: ['x'] }, IPHONE_17, own)).toMatch(/does not explain: x/);
  });

  it('readSummary: a summary without the counts or the device records of schema 0.4.0 can\'t be read (review 2 F01, F02)', async () => {
    const passed = JSON.parse(readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-passed.json', 'utf8')) as Record<string, unknown>;
    for (const key of ['passedTests', 'failedTests', 'skippedTests', 'devicesAndConfigurations']) {
      const { [key]: _gone, ...rest } = passed;
      expect(await readSummary('/b', ENV, fakeExec(() => done(0, JSON.stringify(rest))).exec)).toHaveProperty('problem');
    }
  });
});

// review 1 of #206, finding 2; both lists are recorded (fixtures/README.md)
describe('runPlanTestProblem', () => {
  const PASSED = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-passed.json', 'utf8');
  const SKIPPED = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-skipped-beside-a-pass.json', 'utf8');
  const ELSEWHERE = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-in-another-target.json', 'utf8');
  const problem = (stdout: string) => runPlanTestProblem('/test-input/result.xcresult', ENV, fakeExec(() => done(0, stdout)).exec);

  it('null when the run-plan test passed; it asks the bundle for its tests', async () => {
    const { exec, calls } = fakeExec(() => done(0, PASSED));
    expect(await runPlanTestProblem('/test-input/result.xcresult', ENV, exec)).toBeNull();
    expect(calls.map((c) => c.args)).toEqual([['xcresulttool', 'get', 'test-results', 'tests', '--path', '/test-input/result.xcresult', '--compact']]);
  });

  it('says how it ended when it did not pass', async () => {
    expect(await problem(SKIPPED)).toBe('the runner\'s own test RunPlanUITests/testRunPlan() was not passed: Skipped');
    expect(await problem(PASSED.replace('"nodeType":"Test Case","result":"Passed"', '"nodeType":"Test Case"'))).toMatch(/was not passed: no result/);
  });

  // review 1 of #219, finding 6: nothing tells which of two runs wrote the report, so proof is the one result of one run
  it('a second result of that test is no proof, whatever each of them says', async () => {
    type Node = { nodeType: string; nodeIdentifier?: string; nodeIdentifierURL?: string; children?: Node[] };
    const lists = (...of: string[]) => JSON.stringify({ testNodes: of.flatMap((l) => (JSON.parse(l) as { testNodes: Node[] }).testNodes) }); // test input: recorded lists as one
    const noUrl = PASSED.replace(/"nodeIdentifierURL":"[^"]*testRunPlan",/, '');
    const URL = 'test://com.apple.xcode/IzzyDSRunner/IzzyDSRunnerUITests/RunPlanUITests/testRunPlan';
    for (const [both, found] of [
      [lists(PASSED, PASSED), `${URL}: Passed; ${URL}: Passed`],
      [lists(PASSED, SKIPPED), `${URL}: Passed; ${URL}: Skipped`],
      [lists(PASSED, ELSEWHERE), `${URL}: Passed; test://com.apple.xcode/IzzyDSRunner/TeamUITests/RunPlanUITests/testRunPlan: Passed`],
      [lists(noUrl, PASSED), `no target named: Passed; ${URL}: Passed`], // the review's input
    ] as const) {
      expect(await problem(both)).toBe(`it holds 2 results of RunPlanUITests/testRunPlan(), and one run of the kit's runner gives one, so nothing shows which wrote the report: ${found}`);
    }
  });

  it('a repeated or retried run is no proof, though xcodebuild and the summary call it passed', async () => {
    expect(await problem(readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-repeated.json', 'utf8')))
      .toBe('it shows repeated runs of RunPlanUITests/testRunPlan(), so nothing shows which one wrote the report: Repetition 1: Passed; Repetition 2: Passed');
    // test input: the recorded result with the nodes xcresulttool's schema has for other kinds of runs. Not recorded.
    const under = (...nodes: { nodeType: string; name: string; result: string }[]) => PASSED.replace('"nodeType":"Test Case"', `"nodeType":"Test Case","children":${JSON.stringify(nodes)}`);
    const node = (nodeType: string, name: string, result = 'Passed') => ({ nodeType, name, result });
    expect(await problem(under(node('Repetition', 'First Run', 'Failed'), node('Repetition', 'Retry 1')))).toMatch(/First Run: Failed; Retry 1: Passed$/);
    expect(await problem(under(node('Test Case Run', 'a'), node('Test Case Run', 'b')))).toMatch(/repeated runs.*a: Passed; b: Passed$/);
    expect(await problem(under(node('Test Plan Configuration', 'light'), node('Test Plan Configuration', 'dark')))).toMatch(/repeated runs.*light: Passed; dark: Passed$/);
    // what a single run can hold beside its result is no second run
    expect(await problem(under(node('Attachment', 'a'), node('Runtime Warning', 'b'), node('Device', 'iPhone 17')))).toBeNull();
  });

  // review 2 of #219, finding 5. Test input: the recorded result with nodes of xcresulttool's schema below it. Not recorded.
  it('a run record below the test has to agree that it passed', async () => {
    const under = (...nodes: { nodeType: string; name: string; result?: string }[]) => problem(PASSED.replace('"nodeType":"Test Case"', `"nodeType":"Test Case","children":${JSON.stringify(nodes)}`));
    const said = (what: string) => `the runner's own test RunPlanUITests/testRunPlan() is called passed, but its own record is not: ${what}`;
    expect(await under({ nodeType: 'Test Case Run', name: 'a', result: 'Failed' })).toBe(said('a: Failed'));
    expect(await under({ nodeType: 'Test Case Run', name: 'a' })).toBe(said('a: no result'));
    expect(await under({ nodeType: 'Device', name: 'iPhone 17', result: 'Skipped' })).toBe(said('iPhone 17: Skipped'));
    expect(await under({ nodeType: 'Test Case Run', name: 'a', result: 'Passed' })).toBeNull();
    // one run on one device in one configuration is one run; a device without a result says nothing against it
    expect(await under({ nodeType: 'Test Plan Configuration', name: 'c', result: 'Passed' }, { nodeType: 'Device', name: 'd' }, { nodeType: 'Test Case Run', name: 'a', result: 'Passed' })).toBeNull();
    // a repetition and a run are two execution records
    expect(await under({ nodeType: 'Test Case Run', name: 'a', result: 'Passed' }, { nodeType: 'Repetition', name: 'Retry 1', result: 'Passed' })).toMatch(/repeated runs.*a: Passed; Retry 1: Passed$/);
    // what is no record of a run is not judged
    expect(await under({ nodeType: 'Expected Failure', name: 'x', result: 'Failed' })).toBeNull();
  });

  // issue #208, case 3: the scheme leaves the kit's target out, and another target's test has the same class and method
  it('a passing test of the same class and method in another target is no proof', async () => {
    expect(JSON.parse(ELSEWHERE)).toMatchObject({ testNodes: [{ children: [{ name: 'TeamUITests', children: [{ children: [{ nodeIdentifier: 'RunPlanUITests/testRunPlan()', result: 'Passed' }] }] }] }] });
    expect(await problem(ELSEWHERE)).toBe('it holds no RunPlanUITests/testRunPlan() of the target IzzyDSRunnerUITests, the test that runs the plan, but one of another target (test://com.apple.xcode/IzzyDSRunner/TeamUITests/RunPlanUITests/testRunPlan)');
    // test input: a node without the URL that names its target proves nothing either
    expect(await problem(PASSED.replace(/"nodeIdentifierURL":"[^"]*testRunPlan",/, ''))).toBe('it holds no RunPlanUITests/testRunPlan() of the target IzzyDSRunnerUITests, the test that runs the plan, but one that names no target');
  });

  it('the target it looks for is the one the kit\'s runner project has', () => {
    const project = readFileSync('native/ios/IzzyDSTestKit/Runner/IzzyDSRunner.xcodeproj/project.pbxproj', 'utf8');
    const uiTests = /\{\s*isa = PBXNativeTarget;(?:(?!\n\t\t\};)[^])*?\n\t\t\tname = (\w+);(?:(?!\n\t\t\};)[^])*?productType = "com\.apple\.product-type\.bundle\.ui-testing"/.exec(project)?.[1];
    expect(RUN_PLAN_TEST_URL).toBe(`test://com.apple.xcode/IzzyDSRunner/${uiTests}/RunPlanUITests/testRunPlan`);
    expect(readFileSync('native/ios/IzzyDSTestKit/Runner/UITests/RunPlanUITests.swift', 'utf8')).toMatch(/class RunPlanUITests: XCTestCase \{[^]*func testRunPlan\(\)/);
  });

  it('says so when the bundle has no such test, or its list can\'t be read', async () => {
    expect(await problem('{"testNodes":[]}')).toBe('it holds no RunPlanUITests/testRunPlan() of the target IzzyDSRunnerUITests, the test that runs the plan');
    expect(await problem('not json')).toMatch(/a test list izzy-ds can't read/);
    expect(await runPlanTestProblem('/b', ENV, fakeExec(() => done(1, '', 'boom')).exec)).toBe('xcrun xcresulttool exited 1: boom');
  });
});

// an end-to-end suite's own lookup (review 1 of #206, finding 4)
describe('simulatorOrSkip', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  const absent = () => simulatorOrSkip('some.e2e', 'iPhone 17', 'iOS 26.0', ENV, fakeExec(() => done(0, LIST)).exec); // that runtime is not in the recorded list

  it('the simulator is there: the device', async () => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', '1');
    expect(await simulatorOrSkip('some.e2e', 'iPhone 17', 'iOS 27.0', ENV, fakeExec(() => done(0, LIST)).exec)).toEqual({ udid: IPHONE_17, state: 'Shutdown' });
  });

  it('it is not: null, and a warning that names the suite, the device and the runtime', async () => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await absent()).toBeNull();
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^some\.e2e: skipped, no available simulator "iPhone 17" on iOS 26\.0/)]]);
  });

  it('it is not, where the Mac tests must run: a failure that names both', async () => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', '1');
    await expect(absent()).rejects.toThrow(/IZZY_DS_REQUIRE_MAC_TESTS=1, but no available simulator "iPhone 17" on iOS 26\.0/);
  });

  it.each([
    ['simctl failed', () => done(1, '', 'boom'), /boom/],
    ['simctl printed something else', () => done(0, 'not json'), /something other than its device list/],
  ])('%s: thrown, never a skip', async (_name, answer, why) => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', '');
    await expect(simulatorOrSkip('some.e2e', 'iPhone 17', 'iOS 27.0', ENV, fakeExec(answer).exec)).rejects.toThrow(why);
  });
});

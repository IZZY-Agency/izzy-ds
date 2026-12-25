// The xcodebuild result bundle (Plan 5 Task 8, step 9): Plan 5's one write outside the repository. A bundle is a
// directory xcodebuild creates itself and refuses to reuse, so each run gets a fresh mkdtemp folder under the system
// temp folder, and the folder is removed in `finally`, whatever the runner did.
//
// The bundle is evidence, not decoration (review D02, D04; review 2 F01, F02): a pass needs this invocation's summary to
// say the run passed, with at least one passed test and none failed, and to name only the device this run selected. The
// runner's bundle must also show that the test which runs the plan passed itself: a summary says `Passed` for a run in
// which that test skipped and another passed (review 1 of #206).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { Exec } from '../exec.js';
import { failureText, type Own } from '../tool-output.js';
import { XCRUN } from './simulator.js';
import { errorText, succeeded } from './tool.js';

const READ_TIMEOUT_MS = 120_000;

export async function withResultBundle<T>(fn: (bundlePath: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'izzy-ds-ios-run-'));
  try {
    return await fn(path.join(dir, 'result.xcresult'));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// `xcresulttool get test-results summary` (schema 0.4.0 on Xcode 27.0, `--schema`; recorded summaries in
// test/adapters/ios/rendered/fixtures): only the fields a verdict needs.
const summarySchema = z.object({
  result: z.string(),
  totalTestCount: z.number().int(),
  passedTests: z.number().int(),
  failedTests: z.number().int(),
  skippedTests: z.number().int(),
  testFailures: z.array(z.object({ failureText: z.string() })),
  devicesAndConfigurations: z.array(z.object({ device: z.object({ deviceId: z.string() }) })),
});

export interface Summary { result: string; totalTestCount: number; passed: number; failed: number; skipped: number; failures: string[]; deviceIds: string[] }

/** What `xcresulttool get test-results <what>` prints of the bundle, or why it can't be read. */
async function testResults(what: 'summary' | 'tests', bundlePath: string, env: Record<string, string>, exec: Exec): Promise<{ stdout: string } | { problem: string }> {
  let r;
  try {
    r = await exec(XCRUN, ['xcresulttool', 'get', 'test-results', what, '--path', bundlePath, '--compact'], { cwd: '/', env, timeoutMs: READ_TIMEOUT_MS });
  } catch (err) {
    return { problem: `xcrun xcresulttool could not run: ${errorText(err)}` };
  }
  if (succeeded(r)) return { stdout: r.stdout };
  const how = r.timedOut ? 'timed out' : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
  return { problem: `xcrun xcresulttool ${how}${r.stderr.trim() === '' ? '' : `: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`}` };
}

/** The bundle's summary as xcresulttool prints it, or why it can't be read. */
export async function readSummary(bundlePath: string, env: Record<string, string>, exec: Exec): Promise<{ json: string; summary: Summary } | { problem: string }> {
  const r = await testResults('summary', bundlePath, env, exec);
  if ('problem' in r) return r;
  let parsed: z.infer<typeof summarySchema>;
  try {
    parsed = summarySchema.parse(JSON.parse(r.stdout));
  } catch {
    return { problem: 'xcrun xcresulttool printed a test summary izzy-ds can\'t read (not the schema 0.4.0 shape)' };
  }
  return {
    json: r.stdout,
    summary: {
      result: parsed.result, totalTestCount: parsed.totalTestCount, passed: parsed.passedTests, failed: parsed.failedTests, skipped: parsed.skippedTests,
      failures: parsed.testFailures.map((f) => f.failureText), deviceIds: parsed.devicesAndConfigurations.map((d) => d.device.deviceId),
    },
  };
}

/** Why the summary does not prove a passing run of at least one test on `udid`; null when it does. */
export function summaryProblem(s: Summary, udid: string, own: Own): string | null {
  // a device id is a UUID, which simctl and xcresulttool may print in either letter case
  if (s.deviceIds.length === 0) return `the result bundle names no device, so it does not prove the tests ran on the one this run selected (${udid})`;
  const other = s.deviceIds.find((d) => d.toLowerCase() !== udid.toLowerCase());
  if (other !== undefined) return `the result bundle is of another device (${other}), not the one this run selected (${udid})`;
  if (s.result !== 'Passed') return `the result bundle says ${s.result}${s.failures[0] === undefined ? '' : `: ${failureText(s.failures[0], own)}`}`;
  if (s.passed < 1) return `the result bundle shows no test passed (${s.skipped} skipped)`;
  if (s.failed > 0) return `the result bundle says Passed but counts ${s.failed} failed`;
  if (s.failures.length > 0) return `the result bundle lists a failure the report does not explain: ${failureText(s.failures[0]!, own)}`;
  return null;
}

// `xcresulttool get test-results tests`, the same schema: the test plan's tree, of which only the test cases matter here.
interface TestNode { nodeType: string; name?: string | undefined; nodeIdentifier?: string | undefined; nodeIdentifierURL?: string | undefined; result?: string | undefined; children?: TestNode[] | undefined }
const testNode: z.ZodType<TestNode> = z.lazy(() => z.object({
  nodeType: z.string(), name: z.string().optional(), nodeIdentifier: z.string().optional(), nodeIdentifierURL: z.string().optional(), result: z.string().optional(), children: z.array(testNode).optional(),
}));
const testsSchema = z.object({ testNodes: z.array(testNode) });
// The one test of the runner's project that runs the plan and writes the report (Runner/UITests/RunPlanUITests.swift). Its
// `nodeIdentifier` names class and method only; the URL names the project and the target too, so a test of the same class
// and method in another target is not taken for it (#208). Both names are the kit's own: the check runs that project.
const RUN_PLAN_TEST = 'RunPlanUITests/testRunPlan()';
const RUN_PLAN_TARGET = 'IzzyDSRunnerUITests';
export const RUN_PLAN_TEST_URL = `test://com.apple.xcode/IzzyDSRunner/${RUN_PLAN_TARGET}/RunPlanUITests/testRunPlan`;

// What xcresulttool can list below a test about its runs: a repetition or retry (recorded) and, by its schema, a run; and
// where it ran, a configuration of a test plan or a device. The check asks xcodebuild for none of them.
const RUN_NODES = ['Repetition', 'Test Case Run'];
const PLACE_NODES = ['Test Plan Configuration', 'Device'];

/**
 * Why the runner's bundle does not show that the test which runs the plan passed; null when it does. The proof is one result
 * of one run (review 1 of #219): of two, nothing tells which wrote the report. A record of that run has to agree with it.
 */
export async function runPlanTestProblem(bundlePath: string, env: Record<string, string>, exec: Exec): Promise<string | null> {
  const r = await testResults('tests', bundlePath, env, exec);
  if ('problem' in r) return r.problem;
  let nodes: TestNode[];
  try {
    nodes = testsSchema.parse(JSON.parse(r.stdout)).testNodes;
  } catch {
    return 'xcrun xcresulttool printed a test list izzy-ds can\'t read (not the schema 0.4.0 shape)';
  }
  const all = (of: TestNode[]): TestNode[] => of.flatMap((n) => [n, ...all(n.children ?? [])]);
  const found = all(nodes).filter((n) => n.nodeType === 'Test Case' && (n.nodeIdentifier === RUN_PLAN_TEST || n.nodeIdentifierURL === RUN_PLAN_TEST_URL));
  const said = (of: TestNode[], name: (n: TestNode) => string | undefined) => of.map((n) => `${name(n) ?? 'no target named'}: ${n.result ?? 'no result'}`).join('; ');
  const [test, ...others] = found;
  if (others.length > 0) return `it holds ${found.length} results of ${RUN_PLAN_TEST}, and one run of the kit's runner gives one, so nothing shows which wrote the report: ${said(found, (n) => n.nodeIdentifierURL)}`;
  if (test?.nodeIdentifierURL !== RUN_PLAN_TEST_URL) {
    const url = test?.nodeIdentifierURL;
    const elsewhere = test === undefined ? '' : url === undefined ? ', but one that names no target' : `, but one of another target (${url})`;
    return `it holds no ${RUN_PLAN_TEST} of the target ${RUN_PLAN_TARGET}, the test that runs the plan${elsewhere}`;
  }
  const below = all(test.children ?? []);
  const runs = below.filter((n) => RUN_NODES.includes(n.nodeType));
  const places = PLACE_NODES.map((type) => below.filter((n) => n.nodeType === type));
  const several = [runs, ...places].find((of) => of.length > 1 || of[0]?.nodeType === 'Repetition');
  if (several !== undefined) return `it shows repeated runs of ${RUN_PLAN_TEST}, so nothing shows which one wrote the report: ${said(several, (n) => n.name ?? n.nodeType)}`;
  if (test.result !== 'Passed') return `the runner's own test ${RUN_PLAN_TEST} was not passed: ${test.result ?? 'no result'}`;
  // a place without a result says nothing; a run without one does not say that it passed
  const against = [...runs.filter((n) => n.result !== 'Passed'), ...places.flat().filter((n) => n.result !== undefined && n.result !== 'Passed')];
  return against.length === 0 ? null : `the runner's own test ${RUN_PLAN_TEST} is called passed, but its own record is not: ${said(against, (n) => n.name ?? n.nodeType)}`;
}

// The xcodebuild result bundle (Plan 5 Task 8, step 9): Plan 5's one write outside the repository. A bundle is a
// directory xcodebuild creates itself and refuses to reuse, so each run gets a fresh mkdtemp folder under the system
// temp folder, and the folder is removed in `finally`, whatever the runner did.
//
// The bundle is evidence, not decoration (review D02, D04; review 2 F01, F02): a pass needs this invocation's summary to
// say the run passed, with at least one passed test and none failed, and to name only the device this run selected.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { Exec } from '../exec.js';
import { failureText, type Own } from '../tool-output.js';
import { XCRUN } from './simulator.js';
import { errorText, succeeded } from './tool.js';

const SUMMARY_TIMEOUT_MS = 120_000;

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

/** The bundle's summary as xcresulttool prints it, or why it can't be read. */
export async function readSummary(bundlePath: string, env: Record<string, string>, exec: Exec): Promise<{ json: string; summary: Summary } | { problem: string }> {
  let r;
  try {
    r = await exec(XCRUN, ['xcresulttool', 'get', 'test-results', 'summary', '--path', bundlePath, '--compact'], { cwd: '/', env, timeoutMs: SUMMARY_TIMEOUT_MS });
  } catch (err) {
    return { problem: `xcrun xcresulttool could not run: ${errorText(err)}` };
  }
  if (!succeeded(r)) {
    const how = r.timedOut ? 'timed out' : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
    return { problem: `xcrun xcresulttool ${how}${r.stderr.trim() === '' ? '' : `: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`}` };
  }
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

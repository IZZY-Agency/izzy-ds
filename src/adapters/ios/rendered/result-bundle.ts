// The xcodebuild result bundle (Plan 5 Task 8, step 9): Plan 5's one write outside the repository. A bundle is a
// directory xcodebuild creates itself and refuses to reuse, so each run gets a fresh mkdtemp folder under the system
// temp folder, and the folder is removed in `finally`, whatever the runner did.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { Exec } from '../exec.js';
import { XCRUN } from './simulator.js';
import { succeeded } from './tool.js';

const SUMMARY_TIMEOUT_MS = 120_000;

export async function withResultBundle<T>(fn: (bundlePath: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'izzy-ds-ios-run-'));
  try {
    return await fn(path.join(dir, 'result.xcresult'));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// `xcresulttool get test-results summary` (schema 0.4.0 on Xcode 27.0, `--schema`): `testFailures[].failureText`.
const summarySchema = z.object({ result: z.string(), testFailures: z.array(z.object({ failureText: z.string() })) });

/** The bundle's summary as xcresulttool prints it, and its failure texts; null when it fails or prints another shape. */
export async function resultFailures(bundlePath: string, env: Record<string, string>, exec: Exec): Promise<{ json: string; failures: string[] } | null> {
  const r = await exec(XCRUN, ['xcresulttool', 'get', 'test-results', 'summary', '--path', bundlePath, '--compact'], { cwd: '/', env, timeoutMs: SUMMARY_TIMEOUT_MS });
  if (!succeeded(r)) return null;
  try {
    const parsed = summarySchema.parse(JSON.parse(r.stdout));
    return { json: r.stdout, failures: parsed.testFailures.map((f) => f.failureText) };
  } catch {
    return null;
  }
}

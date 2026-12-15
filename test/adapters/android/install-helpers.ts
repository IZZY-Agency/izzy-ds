// Helpers of the Android install tests: a copy of the fixture app (test/fixtures/android/install-app) in a temp folder,
// edited by a test to the shape it needs. Every project here is a test input.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
import type { Config } from '../../../src/core/config.js';
import type { InstallContext, PackageManager, PlanStep } from '../../../src/core/seams.js';
import { androidConfig } from './fixtures.js';

export const FIXTURE = path.join(packageRoot(), 'test/fixtures/android/install-app');
export const KIT_DIR = path.join(packageRoot(), 'native/android/kit');

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'izzy-android-install-'));
  made.push(d);
  return d;
}

/** A copy of the fixture app in a temp folder; returns the repository root. */
export function copyFixture(): string {
  const root = tempDir();
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(path.join(root, 'README.md'));
  return root;
}

export const read = (root: string, rel: string): string => readFileSync(path.join(root, rel), 'utf8');
export function write(root: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}
export function edit(root: string, rel: string, fn: (text: string) => string): void {
  const before = read(root, rel);
  const after = fn(before);
  if (after === before) throw new Error(`test setup: the edit of ${rel} changed nothing`);
  write(root, rel, after);
}
export function link(root: string, rel: string, target: string): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  symlinkSync(target, path.join(root, rel));
}

export function androidProjectConfig(options: Record<string, unknown> = { gradleRoot: 'android', module: ':app', variant: 'debug' }, over: Record<string, unknown> = {}): Config {
  return androidConfig({
    platforms: { android: { level: 'strict', source: [], generated: [], components: [], galleries: [], translations: [], options } },
    ...over,
  });
}

export function context(root: string, over: Partial<InstallContext> = {}, config: Config = androidProjectConfig()): InstallContext {
  return { root, config, mode: 'init', packageManager: 'npm' as PackageManager, plannedFiles: new Map(), ...over };
}

/** Apply a plan's file steps to a folder, as `apply` does: creates (never over a file that differs) and integrates. */
export function applyFileSteps(root: string, steps: PlanStep[]): void {
  for (const s of steps) {
    if (s.kind === 'create') {
      let existing: string | null = null;
      try {
        existing = read(root, s.path);
      } catch {
        existing = null;
      }
      if (existing !== null && existing !== s.contents) throw new Error(`test apply: ${s.path} exists and differs`);
      if (existing === null) write(root, s.path, s.contents);
    } else if (s.kind === 'integrate') {
      if (read(root, s.path) !== s.before) throw new Error(`test apply: ${s.path} changed since the plan`);
      write(root, s.path, s.after);
    }
  }
}

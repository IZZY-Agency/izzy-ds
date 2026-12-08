// The String Catalog gate interrupted during its build (issue #100): Ctrl-C ends the build and everything it started,
// removes the gate's run folder (its DerivedData) through the stop-signal guard's onInterrupt, then the signal ends
// izzy-ds. Test inputs: a temp repo holding the real xcstringstool output (test/fixtures/ios/catalogs/synced.xcstrings) as
// its committed catalog, and a temp tree shaped like Xcode 27.0's developer dir whose xcodebuild is a shell script that
// starts a long sleep and waits (written below). The gate runs in gate-interrupt-child.mjs. POSIX only, as the gate is
// (it builds with Xcode, macOS only) and as a signal to a node process is.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATALOG_GATE_DIR } from '../../../../src/adapters/ios/catalog/gate.js';
import { tempDir } from '../../../helpers/temp.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// Test input: stands in for xcodebuild, a build that runs until it is stopped, with a child of its own, and a helper in
// a process group of its own that holds the build's output pipes open, as Xcode's build service can (src/adapters/ios/
// exec.ts): the runner then never settles, so the gate's own `finally` can't remove the run folder before the signal ends
// izzy-ds, and only the clean-up can. The helper isn't the guard's to end; it exits by itself after 30 s.
const XCODEBUILD = '#!/bin/sh\nsleep 600 &\ns=$!\n/usr/bin/perl -e \'setpgrp(0, 0); sleep 30\' &\necho "$$ $s $!" > "$IZZY_DS_TEST_PIDS"\nwait\n';

describe.skipIf(process.platform === 'win32')('the String Catalog gate interrupted (issue #100)', () => {
  it('ends the build and what it started, removes the run folder, and exits by the signal', async () => {
    const root = tempDir('izzy-ds-ios-gate-int-');
    mkdirSync(path.join(root, 'ios/App'), { recursive: true });
    mkdirSync(path.join(root, 'ios/App.xcodeproj'), { recursive: true });
    writeFileSync(path.join(root, 'ios/App.xcodeproj/project.pbxproj'), '// test input\n');
    writeFileSync(path.join(root, 'ios/App/App.swift'), '// test input\n');
    writeFileSync(path.join(root, 'ios/App/Localizable.xcstrings'), readFileSync(path.resolve('test/fixtures/ios/catalogs/synced.xcstrings')));
    const dev = path.join(tempDir('izzy-ds-ios-xcode-'), 'Xcode.app', 'Contents', 'Developer');
    mkdirSync(path.join(dev, 'usr/bin'), { recursive: true });
    writeFileSync(path.join(dev, 'usr/bin/xcodebuild'), XCODEBUILD);
    chmodSync(path.join(dev, 'usr/bin/xcodebuild'), 0o755);
    mkdirSync(path.join(dev, 'Toolchains/XcodeDefault.xctoolchain/usr/lib/sourcekitdInProc.framework'), { recursive: true });
    const pidsFile = path.join(tempDir('izzy-ds-ios-gate-pids-'), 'pids');

    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'gate-interrupt-child.mjs'), root, dev, pidsFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    let pids: { xcodebuild: number; sleep: number; helper: number; runs: string[] } | undefined;
    try {
      pids = await Promise.race([
        new Promise<{ xcodebuild: number; sleep: number; helper: number; runs: string[] }>((resolve) => {
          let out = '';
          child.stdout.setEncoding('utf8').on('data', (d: string) => {
            out += d;
            if (out.includes('\n')) resolve(JSON.parse(out.slice(0, out.indexOf('\n'))) as { xcodebuild: number; sleep: number; helper: number; runs: string[] });
          });
        }),
        exited.then(() => Promise.reject(new Error(`the gate's child exited before the build started: ${stderr}`))),
        sleep(30_000).then(() => Promise.reject(new Error(`the build never started: ${stderr}`))),
      ]);
      expect(pids.runs).toHaveLength(1); // the build runs inside the gate's own run folder
      expect(existsSync(path.join(root, CATALOG_GATE_DIR, pids.runs[0]!, 'copies'))).toBe(true);
      expect([alive(pids.xcodebuild), alive(pids.sleep)]).toEqual([true, true]);

      child.kill('SIGINT');
      const end = await Promise.race([exited, sleep(20_000).then(() => null)]);
      expect(end, stderr).toEqual({ code: null, signal: 'SIGINT' });
      expect(readdirSync(path.join(root, CATALOG_GATE_DIR)).filter((n) => n.startsWith('run-'))).toEqual([]);
      for (let i = 0; i < 20 && (alive(pids.xcodebuild) || alive(pids.sleep)); i++) await sleep(100);
      expect([alive(pids.xcodebuild), alive(pids.sleep)]).toEqual([false, false]);
    } finally {
      child.kill('SIGKILL');
      for (const group of pids === undefined ? [] : [pids.xcodebuild, pids.helper]) {
        try {
          process.kill(-group, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, 60_000);
});

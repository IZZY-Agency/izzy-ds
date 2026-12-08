// The temp-folder leak check (npm run test:leaks [-- <vitest arguments>]), kept out of the suite. It runs the probe
// (timeout.leak.ts: a test that times out on purpose) and then the suite (`vitest run`, with any arguments given), each
// with TMPDIR pointed at a folder of its own, and fails when either leaves an `izzy-*` entry there, when the probe
// doesn't fail by its timeout alone, or when the suite fails.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const vitest = path.join(repo, 'node_modules/vitest/vitest.mjs');

// Runs vitest with TMPDIR (and Windows' TEMP/TMP) in a fresh folder; returns its exit status, its output when
// captured, and the `izzy-*` entries it left.
function isolated(label, args, capture) {
  const tmp = path.join(tmpdir(), `leak-check-${process.pid}-${label}`); // not izzy-*: it holds what is counted
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp);
  try {
    const run = spawnSync(process.execPath, [vitest, 'run', ...args], {
      cwd: repo,
      env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
      stdio: capture ? 'pipe' : 'inherit',
      encoding: 'utf8',
    });
    const left = readdirSync(tmp).filter((name) => name.startsWith('izzy-'));
    return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}`, left };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

let ok = true;
const report = (label, left, verdict) => {
  console.log(`leak check, ${label}: ${verdict}; ${left.length} izzy-* temp folder(s) left${left.length > 0 ? `: ${left.join(', ')}` : ''}`);
  if (left.length > 0) ok = false;
};

const probe = isolated('probe', ['--config', 'test/leak-check/vitest.leak.config.ts'], true);
const timedOut = probe.status === 1 && /Test timed out in 200ms/.test(probe.output) && /Tests\s+1 failed \(1\)/.test(probe.output);
if (!timedOut) {
  ok = false;
  console.log(probe.output);
}
report('a test that times out on purpose', probe.left, timedOut ? 'timed out as meant' : `didn't time out as meant (exit ${probe.status})`);

const suite = isolated('suite', process.argv.slice(2), false);
if (suite.status !== 0) ok = false;
report(`the suite${process.argv.length > 2 ? ` (${process.argv.slice(2).join(' ')})` : ''}`, suite.left, `exit ${suite.status}`);

process.exit(ok ? 0 : 1);

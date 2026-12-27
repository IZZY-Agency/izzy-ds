import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { COMPILE_TIMEOUT_SECONDS, compileEntries } from '../../../src/adapters/web/source/preprocessor-compile.js';
import { runStylelint } from '../../../src/adapters/web/source/stylelint-run.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { gone } from '../../helpers/processes.js';
import { tempDir } from '../../helpers/temp.js';
import { fixtureRoot } from './run-on.js';
import { limit } from '../../helpers/limits.js';

// PR #13 row 10: the compiled check compiles in a child process with a deadline, so a stylesheet whose compile never
// ends can't hang the check. Every stylesheet below is a test input.

// The live processes whose command line names `root` (the compile child gets the repo root in its argv). A zombie runs
// nothing, so it counts as gone.
function processesNaming(root: string): string[] {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,stat=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes(root) && !/^\d+\s+Z/.test(l));
}

const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};
// The stray pids each test saw, killed after it however it ended (a test that times out never reaches its own
// `finally`: vitest moves on and ends the worker), with those a stub recorded in its temp root, which the temp helper
// removes after this afterEach.
const made: string[] = [];
const stray: number[] = [];
afterEach(() => {
  for (const dir of made) {
    try {
      stray.push(...(JSON.parse(readFileSync(path.join(dir, 'pids.json'), 'utf8')) as number[])); // a stub's own record
    } catch {
      /* the test's stub wrote none */
    }
  }
  made.length = 0;
  for (const pid of new Set(stray.splice(0))) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
});
const tempRoot = (prefix: string): string => {
  const root = realpathSync(tempDir(prefix));
  made.push(root);
  return root;
};
const guards = () => ({ exit: process.listenerCount('exit'), SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM'), SIGHUP: process.listenerCount('SIGHUP') });

describe('a compile that never finishes (PR #13 row 10)', () => {
  it('fails that entry after the deadline, compiles the rest, and leaves no child running', { timeout: 60_000 }, async () => {
    const root = tempRoot('izzy-compile-hang-');
    writeFileSync(path.join(root, 'hang.scss'), '@while true {}\n');
    writeFileSync(path.join(root, 'ok.scss'), '.ok {\n  margin: 0;\n}\n');
    // the kit's own sass and postcss-scss serve as the project's
    const p: WebProject = { ...classifyProject({}, {}), root, dir: packageRoot() };
    const started = Date.now();
    const out = await compileEntries(p, ['hang.scss', 'ok.scss'], { loadPaths: [], prepend: [], generated: [], timeoutSeconds: 1 });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(out.failed).toEqual([{ file: 'hang.scss', error: "hang.scss: compile didn't finish in 1 s" }]);
    expect(out.compiled.map((c) => c.entry)).toEqual(['ok.scss']);
    expect(out.compiled[0]!.css).toContain('.ok');
    expect(processesNaming(root)).toEqual([]);
  });

  it("kills the whole process group: a compiler's own subprocess goes too; a crash fails only its entry", { timeout: 60_000 }, async () => {
    const root = tempRoot('izzy-compile-group-');
    const pids = stray; // killed after the test
    // Test input: a stub `sass` (an in-range version) that, like sass-embedded, starts a subprocess: for a source
    // naming "hang" it starts `sleep 300`, records both pids and never answers; for "crash" it exits; else it compiles.
    const pkg = path.join(root, 'node_modules/sass');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './index.mjs' }));
    writeFileSync(path.join(pkg, 'index.mjs'), `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
export async function compileStringAsync(source) {
  if (source.includes('crash')) process.exit(3);
  if (source.includes('hang')) {
    const g = spawn('sleep', ['300'], { stdio: 'ignore' });
    writeFileSync(new URL('../../pids.json', import.meta.url), JSON.stringify([process.pid, g.pid]));
    return new Promise(() => {});
  }
  return { css: '.x {\\n  margin: 0;\\n}\\n', loadedUrls: [] };
}
`);
    writeFileSync(path.join(root, 'a.scss'), '// crash\n');
    writeFileSync(path.join(root, 'b.scss'), '// hang\n');
    writeFileSync(path.join(root, 'c.scss'), '.c {\n  margin: 0;\n}\n');
    const before = guards();
    const p: WebProject = { ...classifyProject({}, {}), root, dir: root };
    const out = await compileEntries(p, ['a.scss', 'b.scss', 'c.scss'], { loadPaths: [], prepend: [], generated: [], timeoutSeconds: 1 });
    expect(out.failed).toEqual([
      { file: 'a.scss', error: 'a.scss: the compile process stopped (exit code 3)' },
      { file: 'b.scss', error: "b.scss: compile didn't finish in 1 s" },
    ]);
    expect(out.compiled.map((c) => c.entry)).toEqual(['c.scss']);
    expect(existsSync(path.join(root, 'pids.json'))).toBe(true);
    pids.push(...(JSON.parse(readFileSync(path.join(root, 'pids.json'), 'utf8')) as number[]));
    await until(() => pids.every(gone), 2000); // init reaps the killed subprocess
    expect(pids.map(gone)).toEqual([true, true]);
    expect(processesNaming(root)).toEqual([]);
    expect(guards()).toEqual(before); // the exit and signal guards are gone with the children
  });

  it('a compiler that starts a subprocess and then crashes takes the subprocess with it (round 2 row 7)', { timeout: 60_000 }, async () => {
    const root = tempRoot('izzy-compile-crash-');
    const pids = stray; // killed after the test
    // Test input: a stub `sass` (an in-range version) that starts `sleep 300`, in the compile child's process group as
    // sass-embedded starts its compiler, records both pids, and exits.
    const pkg = path.join(root, 'node_modules/sass');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './index.mjs' }));
    writeFileSync(path.join(pkg, 'index.mjs'), `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
export async function compileStringAsync() {
  const g = spawn('sleep', ['300'], { stdio: 'ignore' });
  writeFileSync(new URL('../../pids.json', import.meta.url), JSON.stringify([process.pid, g.pid]));
  process.exit(3);
}
`);
    writeFileSync(path.join(root, 'a.scss'), '.a {\n  margin: 0;\n}\n');
    const before = guards();
    const p: WebProject = { ...classifyProject({}, {}), root, dir: root };
    const out = await compileEntries(p, ['a.scss'], { loadPaths: [], prepend: [], generated: [], timeoutSeconds: 30 });
    expect(out.failed).toEqual([{ file: 'a.scss', error: 'a.scss: the compile process stopped (exit code 3)' }]);
    pids.push(...(JSON.parse(readFileSync(path.join(root, 'pids.json'), 'utf8')) as number[]));
    await until(() => pids.every(gone), 2000); // init reaps the killed subprocess
    expect(pids.map(gone)).toEqual([true, true]);
    expect(guards()).toEqual(before);
  });

  it('a stop signal mid-compile kills the child first, then is left to its other listeners', { timeout: 60_000 }, async () => {
    const root = tempRoot('izzy-compile-signal-');
    // stands in for the default action, which would end this test process
    const absorb = () => undefined;
    process.on('SIGINT', absorb);
    try {
      writeFileSync(path.join(root, 'hang.scss'), '@while true {}\n');
      const p: WebProject = { ...classifyProject({}, {}), root, dir: packageRoot() };
      const run = compileEntries(p, ['hang.scss'], { loadPaths: [], prepend: [], generated: [] });
      await until(() => processesNaming(root).length > 0, 10_000);
      expect(processesNaming(root)).toHaveLength(1);
      expect(process.listenerCount('SIGINT')).toBe(2);
      process.kill(process.pid, 'SIGINT');
      const out = await run;
      expect(out.failed).toEqual([{ file: 'hang.scss', error: 'hang.scss: the compile process stopped (SIGKILL)' }]);
      expect(processesNaming(root)).toEqual([]);
      expect(process.listenerCount('SIGINT')).toBe(1);
    } finally {
      process.off('SIGINT', absorb);
    }
  });

  it('gives a compile 60 s unless preprocessor.timeoutSeconds says otherwise', () => {
    expect(COMPILE_TIMEOUT_SECONDS).toBe(60);
  });

  it('takes the deadline from the web option preprocessor.timeoutSeconds, through runStylelint', { timeout: limit(30_000) }, async () => {
    const root = tempRoot('izzy-compile-option-');
    writeFileSync(path.join(root, 'hang.scss'), '@while true {}\n');
    const p: WebProject = { ...classifyProject({}, {}), root, dir: packageRoot() };
    const run = await runStylelint(p, ['hang.scss'], {
      registry: await loadRegistry(fixtureRoot), // test input: the web-css fixture's registry
      tailwind: {},
      feeds: new Map(),
      generated: [],
      variables: new Map(),
      functions: new Set(),
      compile: true,
      preprocessor: { loadPaths: [], prepend: [], timeoutSeconds: 1 },
    });
    expect(run.failed).toEqual([{ file: 'hang.scss', error: "hang.scss: compile didn't finish in 1 s" }]);
    expect(processesNaming(root)).toEqual([]);
  });
});

// PR #14 fixes 5, row 1: the child answers every request. A compile whose own error handling throws (here, on a thrown
// value that can't be turned into text) used to reject a promise the child never handled, which ended the child: the
// request then failed as a stopped process, and the reason was lost.
describe('a compile whose error handling throws', () => {
  it('is answered with that error, not lost with a stopped child', { timeout: 60_000 }, async () => {
    const root = tempRoot('izzy-compile-unprintable-');
    // Test input: a stub `sass` (an in-range version) that throws an object with no prototype, which String() refuses.
    const pkg = path.join(root, 'node_modules/sass');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './index.mjs' }));
    writeFileSync(path.join(pkg, 'index.mjs'), 'export async function compileStringAsync() {\n  throw Object.create(null);\n}\n');
    writeFileSync(path.join(root, 'a.scss'), '.a {\n  margin: 0;\n}\n');
    const p: WebProject = { ...classifyProject({}, {}), root, dir: root };
    const out = await compileEntries(p, ['a.scss'], { loadPaths: [], prepend: [], generated: [], timeoutSeconds: 30 });
    expect(out.failed).toEqual([{ file: 'a.scss', error: 'a.scss: Cannot convert object to primitive value' }]);
    expect(processesNaming(root)).toEqual([]);
  });
});

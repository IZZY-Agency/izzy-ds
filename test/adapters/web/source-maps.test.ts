// PR #13 round 2, row 8: parsing a repo stylesheet never follows its `sourceMappingURL` comment. postcss reads the map
// file it names with a blocking read when a parse has `from` and no `map: false`, so a FIFO named `blocked.map` beside
// the stylesheet would stop the check. Every stylesheet below is a test input.
//
// A blocking read would also block this test's thread, where no timeout can fire. So a writer process opens the FIFO
// every 2 s and writes an empty source map into it: a parse that reads the FIFO returns after about 2 s instead of
// never. The writer logs each read it serves, outside the repo, and the test counts them.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { collectScope, loadSyntax } from '../../../src/adapters/web/source/feeds.js';
import { fixtureRoot, runOn } from './run-on.js';

const ANNOTATION = '/*# sourceMappingURL=blocked.map */';

// Test inputs: one file per syntax, each naming blocked.map, and a Vue file with a block izzy-ds can't check.
const SOURCES: Record<string, string> = {
  'a.css': `.a {\n  margin: 0;\n}\n${ANNOTATION}\n`,
  'b.scss': `.b {\n  margin: 0;\n}\n${ANNOTATION}\n`,
  'c.less': `.c {\n  margin: 0;\n}\n${ANNOTATION}\n`,
  'd.vue': `<template>\n  <i class="d"></i>\n</template>\n<style>\n.d {\n  margin: 0;\n}\n${ANNOTATION}\n</style>\n`,
  'e.html': `<style>\n.e {\n  margin: 0;\n}\n${ANNOTATION}\n</style>\n`,
};
const STYLUS = `<template>\n  <i></i>\n</template>\n<style lang="stylus">\n.f\n  margin 0\n${ANNOTATION}\n</style>\n`;

/**
 * Makes `<dir>/blocked.map` a FIFO and starts its writer. `reads()` counts the reads it served; `stop()` stops it and
 * removes its log.
 */
function blockedMap(dir: string): { reads: () => number; stop: () => void } {
  execFileSync('mkfifo', [path.join(dir, 'blocked.map')]);
  const logDir = mkdtempSync(path.join(tmpdir(), 'izzy-source-maps-log-'));
  const log = path.join(logDir, 'reads.log');
  const writer = spawn('sh', ['-c', 'while :; do sleep 2; printf %s "$MAP" > blocked.map && echo read >> "$LOG"; done'], {
    cwd: dir,
    detached: true,
    stdio: 'ignore',
    env: { PATH: process.env.PATH, MAP: '{"version":3,"sources":[],"names":[],"mappings":""}', LOG: log },
  });
  return {
    reads: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l === 'read').length : 0),
    stop: () => {
      try {
        process.kill(-writer.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
      rmSync(logDir, { recursive: true, force: true });
    },
  };
}

async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = Date.now();
  const value = await run();
  return { ms: Date.now() - started, value };
}

describe('a sourceMappingURL comment is never followed (PR #13 round 2 row 8)', () => {
  it('loadSyntax parses CSS, SCSS, Less and markup without reading the map', { timeout: 60_000 }, async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-source-maps-')));
    const map = blockedMap(dir);
    try {
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const kinds = [['a.css', 'css'], ['b.scss', 'scss'], ['c.less', 'less'], ['d.vue', 'html'], ['f.vue', 'html']] as const;
      const { ms } = await timed(async () => {
        for (const [file, kind] of kinds) (await loadSyntax(p, kind)).parse(file === 'f.vue' ? STYLUS : SOURCES[file]!, { from: path.join(dir, file) });
      });
      expect([map.reads(), ms < 1500]).toEqual([0, true]);
    } finally {
      map.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collectScope reads every file without reading the map', { timeout: 60_000 }, async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-source-maps-')));
    const map = blockedMap(dir);
    try {
      const files = { ...SOURCES, 'f.vue': STYLUS };
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const { ms } = await timed(() => collectScope(Object.entries(files).map(([file, text]) => ({ path: file, text })), p));
      expect([map.reads(), ms < 1500]).toEqual([0, true]);
    } finally {
      map.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stylelint's runs, on the sources and on the compiled Less, never read the map", { timeout: 90_000 }, async () => {
    const writer: { map?: ReturnType<typeof blockedMap> } = {};
    try {
      const run = await runOn(SOURCES, {
        compile: true,
        before: (dir) => {
          writer.map = blockedMap(dir);
        },
      });
      expect(run.failed).toEqual([]);
      expect(writer.map?.reads()).toBe(0);
    } finally {
      writer.map?.stop();
    }
  });
});

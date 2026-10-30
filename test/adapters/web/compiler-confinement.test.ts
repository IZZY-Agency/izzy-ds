import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { runOn } from './run-on.js';

// The compilers run the project's SCSS and Less: nothing may load from outside the repo, run repo JavaScript, or
// fetch over the network. Every file below is a test input.
const SECRET = 'OUTSIDE-SECRET-TEXT';
let outside: string;
let server: Server | undefined;
let hits = 0;

beforeEach(() => {
  outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-outside-')));
  writeFileSync(path.join(outside, '_secret.scss'), `.s {\n  padding: 13px;\n  content: "${SECRET}";\n}\n`);
  writeFileSync(path.join(outside, 'secret.less'), `.s {\n  padding: 13px;\n  content: "${SECRET}";\n}\n`);
  writeFileSync(path.join(outside, 'secret.txt'), `${SECRET}\n`);
  hits = 0;
});
afterEach(async () => {
  rmSync(outside, { recursive: true, force: true });
  if (server !== undefined) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

const leaksNothing = (run: ToolRun) => expect(JSON.stringify(run)).not.toContain(SECRET);
const refused = (file: string) => `import outside the repo refused: ${file}`;

describe('Less @plugin', () => {
  it('is blocked in an entry and in an import, and never runs', async () => {
    const marker = path.join(outside, 'plugin-ran');
    const plugin = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nmodule.exports = { install() {} };\n`;
    const run = await runOn(
      {
        'a.less': ['.a {', '  margin: 0;', '}', '@plugin "p";', ''].join('\n'),
        'b.less': "@import 'c';\n",
        'c.less': ['@plugin "p";', '.c {', '  margin: 0;', '}', ''].join('\n'),
        'p.js': plugin,
      },
      { variables: 'run', compile: true, run: ['a.less', 'b.less', 'c.less'] },
    );
    const blocked = "Less @plugin runs JavaScript from the repo; izzy-ds doesn't run it";
    expect(run.failed).toEqual([
      { file: 'a.less', error: `a.less:4: ${blocked}` },
      { file: 'b.less', error: `c.less:1: ${blocked}` },
    ]);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('remote imports', () => {
  it('are refused without a request', async () => {
    server = createServer((_req, res) => {
      hits++;
      res.end('.r { padding: 13px; }');
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const run = await runOn({ 'h.less': `@import "http://127.0.0.1:${port}/r.less";\n.h { margin: 0; }\n` }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([{ file: 'h.less', error: 'h.less:1: remote imports are not fetched' }]);
    expect(hits).toBe(0);
  });
});

describe('imports from outside the repo', () => {
  it('are refused for Sass: a file: URL, a ../ path and meta.load-css', async () => {
    const secret = path.join(outside, '_secret.scss');
    const url = pathToFileURL(secret).href;
    const run = await runOn(
      {
        'url.scss': `@use '${url}';\n`,
        'meta.scss': `@use 'sass:meta';\n.m {\n  @include meta.load-css('${url}');\n}\n`,
      },
      {
        variables: 'run',
        compile: true,
        run: ['meta.scss', 'up.scss', 'url.scss'],
        before: (dir) => writeFileSync(path.join(dir, 'up.scss'), `@use '${path.relative(dir, outside)}/secret';\n`),
      },
    );
    expect(run.failed).toEqual([
      { file: 'meta.scss', error: `meta.scss: ${refused(secret)}` },
      { file: 'up.scss', error: `up.scss: ${refused(secret)}` },
      { file: 'url.scss', error: `url.scss: ${refused(secret)}` },
    ]);
    leaksNothing(run);
  });

  it('are refused for Less, (inline) included', async () => {
    const run = await runOn(
      {},
      {
        variables: 'run',
        compile: true,
        run: ['in.less', 'up.less'],
        before: (dir) => {
          const rel = path.relative(dir, outside);
          writeFileSync(path.join(dir, 'in.less'), `@import (inline) '${rel}/secret.txt';\n`);
          writeFileSync(path.join(dir, 'up.less'), `@import '${rel}/secret.less';\n`);
        },
      },
    );
    expect(run.failed).toEqual([
      { file: 'in.less', error: `in.less:1: ${refused(path.join(outside, 'secret.txt'))}` },
      { file: 'up.less', error: `up.less:1: ${refused(path.join(outside, 'secret.less'))}` },
    ]);
    leaksNothing(run);
  });
});

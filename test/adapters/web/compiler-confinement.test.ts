import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { outsideTrace, readAllowed } from '../../../src/adapters/web/source/preprocessor-compile.js';
import type { ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { LINTERS, linkKitPackages, runOn } from './run-on.js';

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
    // b.less fails, so it loaded nothing, and c.less is compiled on its own: its own @plugin is refused too
    expect(run.failed).toEqual([
      { file: 'a.less', error: `a.less:4: ${blocked}` },
      { file: 'b.less', error: `c.less:1: ${blocked}` },
      { file: 'c.less', error: `c.less:1: ${blocked}` },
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
    // refused at the import, before the file is read
    expect(run.failed).toEqual([
      { file: 'meta.scss', error: `meta.scss:3: ${refused(secret)}` },
      { file: 'up.scss', error: `up.scss:1: ${refused(secret)}` },
      { file: 'url.scss', error: `url.scss:1: ${refused(secret)}` },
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

describe('node_modules is exempt only as the repo own, real directory', () => {
  const linkOut = (dir: string, at: string) => {
    mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    symlinkSync(outside, path.join(dir, at), 'dir');
  };

  it('refuses reads through a node_modules link anywhere else, or a linked top-level node_modules', async () => {
    const sources = {
      'in1.less': "@import (inline) 'src/node_modules/secret.txt';\n",
      'in2.less': "@import (inline) 'vendor/lib/node_modules/secret.txt';\n",
      's1.scss': "@use 'src/node_modules/secret';\n",
      's2.scss': "@use 'vendor/lib/node_modules/secret';\n",
    };
    const run = await runOn(sources, {
      variables: 'run',
      compile: true,
      before: (dir) => {
        linkOut(dir, 'src/node_modules');
        linkOut(dir, 'vendor/lib/node_modules');
      },
    });
    expect(run.failed.map((f) => f.file)).toEqual(['in1.less', 'in2.less', 's1.scss', 's2.scss']);
    for (const f of run.failed) expect(f.error).toContain('import outside the repo refused');
    leaksNothing(run);

    const top = await runOn(
      { 'in3.less': "@import (inline) 'node_modules/secret.txt';\n", 's3.scss': "@use 'node_modules/secret';\n" },
      { variables: 'run', compile: true, before: (dir) => linkOut(dir, 'node_modules') },
    );
    expect(top.failed.map((f) => f.file)).toEqual(['in3.less', 's3.scss']);
    for (const f of top.failed) expect(f.error).toContain('import outside the repo refused');
    leaksNothing(top);
  });

  it('accepts a package linked out of the repo own node_modules (a pnpm store)', async () => {
    writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ name: 'pkg', version: '1.0.0' })); // a store's package
    writeFileSync(path.join(outside, '_index.scss'), '.p {\n  margin: 0;\n}\n');
    writeFileSync(path.join(outside, 'notes.txt'), '/* a package file */\n');
    const run = await runOn(
      { 'p.scss': "@use 'pkg:pkg';\n", 'p.less': "@import (inline) 'node_modules/pkg/notes.txt';\n" },
      {
        variables: 'run',
        compile: true,
        tools: (dir) => {
          linkKitPackages(dir, [...LINTERS, 'sass', 'less']);
          symlinkSync(outside, path.join(dir, 'node_modules/pkg'), 'dir');
          return dir;
        },
      },
    );
    expect(run.failed).toEqual([]);
  });
});

describe('Sass never opens a file outside the repo', () => {
  it('refuses every route to an outside @error before reading it: file:, ../, a linked folder, a pkg: sass field', async () => {
    writeFileSync(path.join(outside, '_s.scss'), `$token: "${SECRET}";\n`);
    const routes = (rel: string) => ({
      'r1.scss': `@use '${pathToFileURL(path.join(outside, '_s.scss')).href}' as s;\n@error s.$token;\n`,
      'r2.scss': `@use '${rel}/s' as s;\n@error s.$token;\n`,
      'r3.scss': "@use 'linked/s' as s;\n@error s.$token;\n",
      'r4.scss': "@use 'pkg:evil' as s;\n@error s.$token;\n",
    });
    const run = await runOn(
      {},
      {
        variables: 'run',
        compile: true,
        run: ['r1.scss', 'r2.scss', 'r3.scss', 'r4.scss'],
        before: (dir) => {
          for (const [file, text] of Object.entries(routes(path.relative(dir, outside)))) writeFileSync(path.join(dir, file), text);
          symlinkSync(outside, path.join(dir, 'linked'), 'dir');
        },
        tools: (dir) => {
          linkKitPackages(dir, [...LINTERS, 'sass']);
          mkdirSync(path.join(dir, 'node_modules/evil'));
          writeFileSync(path.join(dir, 'node_modules/evil/package.json'), JSON.stringify({ name: 'evil', sass: path.relative(path.join(dir, 'node_modules/evil'), path.join(outside, '_s.scss')) }));
          return dir;
        },
      },
    );
    expect(run.failed.map((f) => f.file)).toEqual(['r1.scss', 'r2.scss', 'r3.scss', 'r4.scss']);
    for (const f of run.failed) expect(f.error).toContain('import outside the repo refused');
    leaksNothing(run);
  });
});

describe('preprocessor.prepend', () => {
  it("puts the language's sheets in failed when a prepend file is missing or leads outside", async () => {
    const run = await runOn(
      { 'a.scss': '.a {\n  margin: 0;\n}\n', 'b.less': '.b {\n  margin: 0;\n}\n' },
      { variables: 'run', compile: true, preprocessor: { prepend: ['_nope.scss'] } },
    );
    expect(run.failed).toEqual([{ file: 'a.scss', error: expect.stringMatching(/^preprocessor\.prepend _nope\.scss: \S/) }]);

    const linked = await runOn(
      { 'a.scss': '.a {\n  margin: 0;\n}\n' },
      {
        variables: 'run',
        compile: true,
        preprocessor: { prepend: ['link.scss'] },
        before: (dir) => symlinkSync(path.join(outside, '_secret.scss'), path.join(dir, 'link.scss')),
      },
    );
    expect(linked.failed).toEqual([{ file: 'a.scss', error: expect.stringMatching(/^preprocessor\.prepend link\.scss: \S/) }]);
    leaksNothing(linked);
  });
});

describe('a Sass error through an outside file (defence in depth)', () => {
  it('is recognised from its span, or from any file in its stack trace', () => {
    const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-repo-')));
    try {
      const allowed = (f: string) => readAllowed(repo, null, f);
      const cwdRel = (f: string) => path.relative(process.cwd(), f); // Sass prints stack files relative to the cwd
      const inRepo = path.join(repo, 'a.scss');
      const out = path.join(outside, '_secret.scss');
      expect(outsideTrace({ span: { url: pathToFileURL(out) } }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${cwdRel(out)} 1:1  @use\n${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${pathToFileURL(out).href} 1:1  @use\n${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

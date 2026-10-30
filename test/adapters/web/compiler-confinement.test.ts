import { execFileSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
import { childCompiler, outsideTrace, readAllowed } from '../../../src/adapters/web/source/preprocessor-compile.js';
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

  it('accepts package links that stay in the repo: pnpm (node_modules/.pnpm) and an npm workspace', async () => {
    const store = 'node_modules/.pnpm/pkg@1.0.0/node_modules/pkg'; // test input: pnpm's layout
    const run = await runOn(
      {
        'p.scss': "@use 'pkg:pkg';\n@use 'pkg:ui';\n",
        'p.less': "@import (inline) 'node_modules/pkg/notes.txt';\n",
        [`${store}/package.json`]: JSON.stringify({ name: 'pkg', version: '1.0.0' }),
        [`${store}/_index.scss`]: '.p {\n  margin: 0;\n}\n',
        [`${store}/notes.txt`]: '/* a package file */\n',
        'packages/ui/package.json': JSON.stringify({ name: 'ui', version: '1.0.0' }), // test input: a workspace package
        'packages/ui/_index.scss': '.u {\n  margin: 0;\n}\n',
      },
      {
        variables: 'run',
        compile: true,
        run: ['p.less', 'p.scss'],
        tools: (dir) => {
          linkKitPackages(dir, [...LINTERS, 'sass', 'less']);
          symlinkSync('.pnpm/pkg@1.0.0/node_modules/pkg', path.join(dir, 'node_modules/pkg'), 'dir');
          symlinkSync('../packages/ui', path.join(dir, 'node_modules/ui'), 'dir');
          return dir;
        },
      },
    );
    expect(run.failed).toEqual([]);
  });

  it('never reads a package.json that links outside the repo', async () => {
    writeFileSync(path.join(outside, 'plant.json'), JSON.stringify({ name: 'plant', sass: '_in.scss' }));
    const run = await runOn(
      { 'q.scss': "@use 'pkg:plant';\n", 'node_modules/plant/_in.scss': '.q {\n  margin: 0;\n}\n' },
      {
        variables: 'run',
        compile: true,
        run: ['q.scss'],
        tools: (dir) => {
          linkKitPackages(dir, [...LINTERS, 'sass']);
          symlinkSync(path.join(outside, 'plant.json'), path.join(dir, 'node_modules/plant/package.json'));
          return dir;
        },
      },
    );
    expect(run.failed).toEqual([{ file: 'q.scss', error: 'q.scss:1: plant in node_modules links outside the repo' }]);
  });

  it('refuses a node_modules package whose real path leaves the repo (planted content)', async () => {
    writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ name: 'evil2', version: '1.0.0', sass: '_secret.scss' }));
    const run = await runOn(
      { 'e.scss': "@use 'pkg:evil2';\n", 'e.less': "@import (inline) 'node_modules/evil2/secret.txt';\n" },
      {
        variables: 'run',
        compile: true,
        tools: (dir) => {
          linkKitPackages(dir, [...LINTERS, 'sass', 'less']);
          symlinkSync(outside, path.join(dir, 'node_modules/evil2'), 'dir');
          return dir;
        },
      },
    );
    expect(run.failed).toEqual([
      { file: 'e.less', error: 'e.less:1: evil2 in node_modules links outside the repo' },
      { file: 'e.scss', error: 'e.scss:1: evil2 in node_modules links outside the repo' },
    ]);
    leaksNothing(run);
  });
});

describe('Less never opens a file outside the repo', () => {
  it('refuses an outside @import, (inline) and data-uri() before reading them', async () => {
    const sources = { 'ok.less': "@import 'in';\n", 'in.less': '.i {\n  margin: 0;\n}\n' };
    const outsideSources = (dir: string) => {
      const rel = path.relative(dir, outside);
      writeFileSync(path.join(dir, 'l1.less'), `@import '${rel}/secret';\n`);
      writeFileSync(path.join(dir, 'l2.less'), `@import (inline) '${rel}/secret.txt';\n`);
      writeFileSync(path.join(dir, 'l3.less'), `.d {\n  background-image: data-uri('${rel}/secret.txt');\n}\n`);
    };
    const errors = [
      `l1.less:1: ${refused(path.join(outside, 'secret.less'))}`,
      `l2.less:1: ${refused(path.join(outside, 'secret.txt'))}`,
      `l3.less: ${refused(path.join(outside, 'secret.txt'))}`,
    ];
    const files = ['in.less', 'l1.less', 'l2.less', 'l3.less', 'ok.less'];

    // the check, compiling in its child
    const run = await runOn(sources, { variables: 'run', compile: true, run: files, before: outsideSources });
    expect(run.failed).toEqual(errors.map((error) => ({ file: error.slice(0, error.indexOf(':')), error })));
    leaksNothing(run);

    // the child's own compile (childCompiler), run in process so spies see every read: nothing outside is opened.
    // Less reads through graceful-fs when it is installed (lib/less-node/fs.js): spy on that and on node:fs
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-less-reads-')));
    try {
      for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(root, file), text);
      outsideSources(root);
      const inputs = files.map((file) => ({ file, abs: path.join(root, file), source: fs.readFileSync(path.join(root, file), 'utf8') }));
      const compile = childCompiler({ lang: 'less', compiler: 'less', root, dir: packageRoot() });
      const lessFs = ((await import(pathToFileURL(realpathSync(path.join(packageRoot(), 'node_modules/less/lib/less-node/fs.js'))).href)) as { default: typeof fs }).default;
      const spies = [lessFs, fs].flatMap((target) => (['readFile', 'readFileSync', 'open', 'openSync', 'createReadStream'] as const).map((name) => vi.spyOn(target, name)));
      try {
        const replies = [];
        for (const [i, input] of inputs.entries()) {
          replies.push(await compile({ id: i, ...input, loadPaths: [root], lines: { prependLines: 0, parts: [], offset: 0 } }));
        }
        const opened = spies.flatMap((spy) => spy.mock.calls.map((call) => String(call[0])));
        expect(opened.some((f) => f.endsWith(`${path.sep}in.less`))).toBe(true); // the spies see the reads
        expect(opened.filter((f) => path.resolve(f).startsWith(outside))).toEqual([]);
        expect(replies.flatMap((r) => (r.ok ? [] : [r.error]))).toEqual(errors);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads an import in a folder whose name has # in it', async () => {
    const run = await runOn({ 'h#1/x.less': "@import 'y';\n", 'h#1/y.less': '.y {\n  margin: 0;\n}\n' }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([]);
  });
});

describe('a FIFO', () => {
  it('is never opened: Less refuses it for @import, (inline) and data-uri(); Sass does not find it', { timeout: 20_000 }, async () => {
    const run = await runOn(
      {
        'f1.less': "@import 'pipe';\n",
        'f2.less': "@import (inline) 'pipe.txt';\n",
        'f3.less': ".d {\n  background-image: data-uri('pipe.txt');\n}\n",
        's1.scss': "@use 'pipe2';\n",
      },
      { variables: 'run', compile: true, before: (dir) => ['pipe.less', 'pipe.txt', '_pipe2.scss'].forEach((f) => execFileSync('mkfifo', [path.join(dir, f)])) },
    );
    expect(run.failed).toEqual([
      { file: 'f1.less', error: 'f1.less:1: not a regular file, not read: pipe.less' },
      { file: 'f2.less', error: 'f2.less:1: not a regular file, not read: pipe.txt' },
      { file: 'f3.less', error: 'f3.less: not a regular file, not read: pipe.txt' },
      { file: 's1.scss', error: "s1.scss:1: Can't find stylesheet to import.; check the package is installed or add its folder to preprocessor.loadPaths" },
    ]);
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
      const allowed = (f: string) => readAllowed(repo, f);
      const cwdRel = (f: string) => path.relative(process.cwd(), f); // Sass prints stack files relative to the cwd
      const inRepo = path.join(repo, 'a.scss');
      const out = path.join(outside, '_secret.scss');
      expect(outsideTrace({ span: { url: pathToFileURL(out) } }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${cwdRel(out)} 1:1  @use\n${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${pathToFileURL(out).href} 1:1  @use\n${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(true);
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(false);
      // a frame of another scheme names no file: a real error inside a package stays visible
      expect(outsideTrace({ span: { url: pathToFileURL(inRepo) }, sassStack: `pkg:theme/_x.scss 1:1  @use\n${cwdRel(inRepo)} 2:1  root stylesheet` }, allowed)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

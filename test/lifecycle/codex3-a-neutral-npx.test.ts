// Codex re-check 3 S1-7, S3-6, S4-10. Invariant under test: a printed npx fallback runs the pinned version from npm's
// cache or the registry wherever it is typed, never an izzy-ds install npm exec could find from that folder. The printed
// line is run through a real shell and the real npm, against a local registry publishing a stand-in kit (issue #28), from the folder it is printed for: a checkout
// A whose same-version izzy-ds has a launcher izzy-ds won't vouch for (it writes a marker when run). The control shows
// plain `npx izzy-ds@<v>` typed there does run A's install. Every checkout and script here is a test input.
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kitVersion, launcherRuns, printedCli, runnableCli } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';

const VERSION = kitVersion();
const execFileAsync = promisify(execFile);
const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' }).status === 0;

// a checkout whose node_modules holds izzy-ds at the running version, its launcher a wrapper that doesn't name the
// package's bin (a stale one: launcherRuns refuses it) and writes `marker` when run
function brokenInstall(name: string, marker: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-c3a-npx-')), name);
  const pkg = path.join(root, 'node_modules', 'izzy-ds');
  fs.mkdirSync(path.join(pkg, 'dist', 'cli'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'a-test', version: '0.0.0', devDependencies: { 'izzy-ds': VERSION } }));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  fs.writeFileSync(path.join(pkg, 'dist', 'cli', 'index.js'), `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')\n`);
  fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'izzy-ds'), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`);
  fs.chmodSync(path.join(root, 'node_modules', '.bin', 'izzy-ds'), 0o755);
  return root;
}
const project = (name: string) => {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-c3a-npx-')), name);
  fs.mkdirSync(root);
  return root;
};
// Issue #28 (U3-9). The printed line is run for real: through /bin/sh and the real npm, against a registry this test
// serves on 127.0.0.1 that publishes izzy-ds@<the running version> as a stand-in (test input) whose bin prints the arguments
// it got, with an isolated, empty npm cache. A run passes only when npm ran a kit (exit 0) and that kit was the published
// one, given the root the line selects; one that runs the local install writes the marker instead.
let registry: { url: string; close: () => Promise<void> } | undefined;
beforeAll(async () => {
  if (process.platform === 'win32' || !npm) return;
  const dir = tempDir('izzy-ds-c3a-standin-');
  fs.mkdirSync(path.join(dir, 'pkg', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pkg', 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'bin/cli.js' } }));
  fs.writeFileSync(path.join(dir, 'pkg', 'bin', 'cli.js'), "#!/usr/bin/env node\nconsole.log(['standin', ...process.argv.slice(2)].join('\\n'));\n");
  const packed = (await execFileAsync('npm', ['pack', '--pack-destination', dir], { cwd: path.join(dir, 'pkg') })).stdout.trim().split('\n').pop()!;
  const tarball = fs.readFileSync(path.join(dir, packed));
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const shasum = createHash('sha1').update(tarball).digest('hex');
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    if (req.url === '/izzy-ds') {
      const version = { name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'bin/cli.js' }, dist: { tarball: `${base}/izzy-ds/-/${packed}`, integrity, shasum } };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: 'izzy-ds', 'dist-tags': { latest: VERSION }, versions: { [VERSION]: version } }));
    } else if (req.url === `/izzy-ds/-/${packed}`) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(tarball);
    else res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  registry = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, close: () => new Promise((r) => server.close(() => r())) };
}, 120_000);
afterAll(async () => registry?.close());
// runs `line probe` in `cwd` (not blocking: the registry answers from this process); its exit status and output
async function follow(line: string, cwd: string): Promise<{ status: number; out: string }> {
  const cache = tempDir('izzy-ds-c3a-npm-cache-');
  const env = { ...process.env, npm_config_registry: registry!.url, npm_config_cache: cache, npm_config_yes: 'true', npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false' };
  return execFileAsync('/bin/sh', ['-c', `${line} probe`], { cwd, env }).then(
    (r) => ({ status: 0, out: r.stdout }),
    (e: { code?: number; stdout?: string }) => ({ status: typeof e.code === 'number' ? e.code : 1, out: e.stdout ?? '' }),
  );
}
// what the published stand-in prints when the line runs it, selecting `root`
const ranStandin = (root: string) => ({ status: 0, out: `standin\n--root\n${root}\nprobe\n` });

describe.skipIf(process.platform === 'win32' || !npm)('the printed npx fallback never runs a local install (S1-7, S3-6, S4-10)', { timeout: 120_000 }, () => {
  it('control: plain pinned npx typed in a checkout with a same-version install runs that install', async () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const a = brokenInstall('A', marker);
    await follow(`npx izzy-ds@${VERSION}`, a);
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('printed for B to a shell in A (S1-7, S4-10): the neutral form, naming B, runs nothing of A', async () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const a = brokenInstall('A', marker);
    const b = project('B');
    const line = await printedCli(b, '.', undefined, a);
    expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${b}`);
    expect(await follow(line, a)).toEqual(ranStandin(b));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('printed in the checkout whose own install is broken (S3-6): the neutral form, which runs nothing of it', async () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const b = brokenInstall('B', marker);
    expect(await launcherRuns(b, '.')).toBe(false);
    for (const line of [await printedCli(b, '.', undefined, b), await printedCli(b, '.', undefined, undefined), await runnableCli(b, '.')]) {
      expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${b}`);
      expect(await follow(line, b)).toEqual(ranStandin(b));
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  // Codex re-check 4 T3-10 (ruling, option a): the neutral form wherever it is typed, whatever the checkout holds; no
  // check of the layout decides it, so a same-version izzy-ds only nested in another package's node_modules (which npm's
  // inventory can serve) can't make it the plain form either
  it('a checkout holding the same-version izzy-ds only nested, and one holding none: the neutral form, naming the root', async () => {
    const nested = project('N');
    const pkg = path.join(nested, 'node_modules', 'tool', 'node_modules', 'izzy-ds');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION })); // test input
    const plain = project('B');
    for (const root of [nested, plain]) {
      for (const line of [await printedCli(root, '.', undefined, root), await printedCli(root, '.', undefined, undefined), await runnableCli(root, '.')]) {
        expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${root}`);
      }
      // run there too: npm runs the published kit, never the nested copy, and the kit gets this root
      expect(await follow(await printedCli(root, '.', undefined, root), root)).toEqual(ranStandin(root));
    }
  });
});

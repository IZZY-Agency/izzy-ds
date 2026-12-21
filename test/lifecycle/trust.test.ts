// The per-machine trust store (Plan 3 Task 17, spec §9.6, Review Focus 5). Every repository, package, version, digest
// and executable here is a test input in a temp folder; the per-user folder is a temp XDG_CONFIG_HOME (or APPDATA on
// Windows), never the developer's real profile.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { trustedByStore } from '../../src/adapters/android/source.js';
import { coreChecks } from '../../src/check/core-checks.js';
import { groupSizeText, trustCommand, type TrustDeps } from '../../src/cli/commands/trust.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { buildProgram } from '../../src/cli/program.js';
import type { CoreCheckContext } from '../../src/core/seams.js';
import type { TrustedExecutable } from '../../src/core/trust-executables.js';
import { trustExecutables } from '../../src/core/trust-executables.js';
import { printedCli } from '../../src/lifecycle/package.js';
import { blockDigest, findBlock, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import {
  computeTrustSnapshot,
  pinnedInstallProblem,
  recordTrust,
  TRUST_BUDGET,
  TrustError,
  revokeTrust,
  storedRecord,
  trustFilePath,
  trustKey,
  verifyTrust,
} from '../../src/lifecycle/trust/store.js';
import { withUserStateLock } from '../../src/lifecycle/user-dir.js';
import { createKitIntegrityCheck, kitIntegrityCheck } from '../../src/lifecycle/trust/kit-integrity.js';
import { tempDir } from '../helpers/temp.js';
import { testConfig } from '../support/fixtures.js';
import { loadConfig } from '../../src/core/config.js';
import { loadManifest } from '../../src/lifecycle/plan/manifest.js';
import { fakeIO } from '../support/repo.js';

const KIT = '0.1.0'; // test input: the installed izzy-ds version
const SWIFT = '// test input: the IzzyDSTestKit package manifest the native manifest lists\n';
const SWIFT_REL = 'native-dist/ios/IzzyDSTestKit/Package.swift';
const NOW = '2026-12-05T10:00:00.000Z'; // test input: when trust was recorded
const sha = (b: string | Uint8Array) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

// test input: the smallest valid .izzy-ds/config.json
const config = (packageDir: string) => ({
  version: 1,
  role: 'both',
  packageDir,
  prefix: 'izzy',
  sourceLocale: 'en',
  locales: ['en'],
  a11yLevel: 'AA',
  core: { level: 'strict' },
});

function write(root: string, rel: string, text: string | Uint8Array): void {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const edit = (abs: string, f: (s: string) => string) => fs.writeFileSync(abs, f(fs.readFileSync(abs, 'utf8')));

// test input: an installed izzy-ds package's own files
function packageFiles(version: string, deps: { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }): Record<string, string> {
  return {
    'package.json': JSON.stringify({ name: 'izzy-ds', version, bin: { 'izzy-ds': 'dist/cli/index.js' }, ...deps }),
    'dist/cli/index.js': '#!/usr/bin/env node\n// test input: the CLI entry\n',
    'dist/check/run.js': '// test input: a chunk the entry imports\n',
    [SWIFT_REL]: SWIFT,
    'native-dist/manifest.json': JSON.stringify({ version: 1, files: { [SWIFT_REL]: sha(SWIFT) } }),
    'skills/izzy-ds/SKILL.md': '# test input skill\n',
    'templates/agents/agents-block.md': 'test input block\n',
    'compat.json': '{"tools":{}}\n',
  };
}

interface Fixture {
  root: string; // the repository's real path
  env: NodeJS.ProcessEnv; // a temp per-user folder
  pkg: string; // the installed package's folder as a package manager links it (<packageDir>/node_modules/izzy-ds)
  real: string; // the installed package's real folder
  home: string; // the folder holding izzy-ds/trust.json
}

const AGENTS_BLOCK = 'Rules for agents (test input).';

// A repository with izzy-ds installed (npm's flat layout, or pnpm's link into node_modules/.pnpm), a managed block in
// AGENTS.md, a kit file whose source is a native file, and a runtime dependency of the package (test inputs).
function fixture(opts: { packageDir?: string; layout?: 'npm' | 'pnpm'; devDep?: string; withDep?: boolean; optionalDep?: boolean } = {}): Fixture {
  const root = fs.realpathSync.native(tempDir('izzy-ds-trust-'));
  const dir = opts.packageDir ?? '.';
  const pd = (rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);
  write(root, '.izzy-ds/config.json', JSON.stringify(config(dir)));
  write(root, pd('package.json'), JSON.stringify({ name: 'app', private: true, devDependencies: { 'izzy-ds': opts.devDep ?? KIT } }));
  const deps = {
    ...(opts.withDep === false ? {} : { dependencies: { 'dep-a': '1.0.0' } }),
    ...(opts.optionalDep ? { optionalDependencies: { 'dep-opt': '1.0.0' } } : {}),
  };
  const realRel = opts.layout === 'pnpm' ? pd('node_modules/.pnpm/izzy-ds@0.1.0/node_modules/izzy-ds') : pd('node_modules/izzy-ds');
  for (const [rel, text] of Object.entries(packageFiles(KIT, deps))) write(root, `${realRel}/${rel}`, text);
  if (opts.withDep !== false) {
    const depRel = opts.layout === 'pnpm' ? pd('node_modules/.pnpm/izzy-ds@0.1.0/node_modules/dep-a') : pd('node_modules/dep-a');
    write(root, `${depRel}/package.json`, JSON.stringify({ name: 'dep-a', version: '1.0.0', main: 'index.js' }));
    write(root, `${depRel}/index.js`, 'module.exports = 1; // test input: a runtime dependency\n');
  }
  if (opts.layout === 'pnpm') fs.symlinkSync('.pnpm/izzy-ds@0.1.0/node_modules/izzy-ds', path.join(root, ...pd('node_modules/izzy-ds').split('/')));
  write(root, 'AGENTS.md', `Team notes (test input).\n\n${upsertBlock('', 'AGENTS.md', 'izzy-ds', AGENTS_BLOCK)}`);
  write(root, 'IzzyDSTestKit/Package.swift', SWIFT);
  const found = findBlock(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), 'AGENTS.md', 'izzy-ds')!;
  write(
    root,
    '.izzy-ds/manifest.json',
    JSON.stringify({
      version: 1,
      kit: KIT,
      files: { 'IzzyDSTestKit/Package.swift': { digest: sha(SWIFT), source: SWIFT_REL } },
      blocks: { 'AGENTS.md#izzy-ds': blockDigest(found.content) },
    }),
  );
  const home = fs.realpathSync.native(tempDir('izzy-ds-trust-home-'));
  const env = process.platform === 'win32' ? { APPDATA: home } : { XDG_CONFIG_HOME: home };
  return { root, env, pkg: path.join(root, ...pd('node_modules/izzy-ds').split('/')), real: path.join(root, ...realRel.split('/')), home };
}

async function trusted(f: Fixture): Promise<void> {
  await recordTrust(await computeTrustSnapshot(f.root), NOW, f.env);
  expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: true, reasons: [] });
}

// Every file under `dir` with its bytes, or null when the folder isn't there: what "nothing written" is checked against.
function treeOf(dir: string): Record<string, string> | null {
  if (!fs.existsSync(dir)) return null;
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        out[`${r}/`] = '<folder>';
        walk(r);
      } else out[r] = sha(fs.readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return out;
}

afterEach(() => {
  trustExecutables.length = 0;
});

describe('trustFilePath', () => {
  it('is under XDG_CONFIG_HOME on every platform when it is set', () => {
    expect(trustFilePath({ XDG_CONFIG_HOME: '/x/config', HOME: '/home/u' }, 'linux')).toBe('/x/config/izzy-ds/trust.json');
    expect(trustFilePath({ XDG_CONFIG_HOME: 'D:\\cfg', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32')).toBe('D:\\cfg\\izzy-ds\\trust.json');
  });
  it('is %APPDATA%\\izzy-ds\\trust.json on Windows and ~/.config/izzy-ds/trust.json elsewhere without it', () => {
    expect(trustFilePath({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32')).toBe('C:\\Users\\u\\AppData\\Roaming\\izzy-ds\\trust.json');
    expect(trustFilePath({ HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds/trust.json');
    expect(trustFilePath({ HOME: '/Users/u' }, 'darwin')).toBe('/Users/u/.config/izzy-ds/trust.json');
  });
  it('is the per-user folder user-dir.ts gives, beside the pending record', () => {
    expect(path.posix.dirname(trustFilePath({ HOME: '/home/u' }, 'linux'))).toBe('/home/u/.config/izzy-ds');
    expect(() => trustFilePath({ HOME: '/home/u' }, 'win32')).toThrow(/APPDATA/);
  });
});

describe('trustKey', () => {
  it('folds a Windows path, whose volume and names ignore letter case, and keeps a POSIX one as it is', () => {
    expect(trustKey('C:\\Work\\App', 'win32')).toBe(trustKey('c:\\work\\APP', 'win32'));
    expect(trustKey('C:\\Work\\App', 'win32')).not.toBe(trustKey('D:\\Work\\App', 'win32'));
    expect(trustKey('/work/App', 'linux')).not.toBe(trustKey('/work/app', 'linux'));
    expect(trustKey('/work/App', 'linux')).toBe('/work/App');
  });

  // review 1 of PR #67, T07: the key is folded for the lookup, the record's repo is compared exactly
  const recordAt = (repo: string) => ({ repo }) as unknown as Parameters<typeof storedRecord>[0][string];
  it('finds the record of the same real path, and never one of another folder that only folds alike (T07)', () => {
    const repos = { [trustKey('C:\\Work\\App', 'win32')]: recordAt('C:\\Work\\App') };
    expect(storedRecord(repos, 'C:\\Work\\App', 'win32')).toBe(repos[trustKey('C:\\Work\\App', 'win32')]);
    // a case-sensitive folder beside it on Windows: same key, another folder, so not trusted
    expect(storedRecord(repos, 'C:\\Work\\APP', 'win32')).toBeNull();
    // a name that only Unicode normalization makes equal: another folder
    const nfc = { [trustKey('C:\\caf\u00e9', 'win32')]: recordAt('C:\\caf\u00e9') };
    expect(storedRecord(nfc, 'C:\\cafe\u0301', 'win32')).toBeNull();
    expect(storedRecord(nfc, 'C:\\caf\u00e9', 'win32')).not.toBeNull();
    expect(storedRecord({ '/work/App': recordAt('/work/App') }, '/work/App', 'linux')).not.toBeNull();
  });
});

describe('recordTrust and verifyTrust', () => {
  it('a repository just trusted verifies as trusted', async () => {
    await trusted(fixture());
  });

  it('a repository with no record is not trusted on this machine', async () => {
    const f = fixture();
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons).toEqual([`${f.root} is not trusted on this machine`]);
  });

  it('one byte of a native file turns it untrusted, naming the file', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.real, ...SWIFT_REL.split('/')), (s) => s.replace('test input', 'test inpuT'));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    // by its real path, so with this platform's separators (backslashes on Windows)
    expect(s.reasons.join('\n')).toContain(path.join(f.real, ...SWIFT_REL.split('/')));
  });

  const layouts: { name: string; opts: Parameters<typeof fixture>[0]; skip?: boolean }[] = [
    { name: 'npm', opts: {} },
    { name: 'pnpm, linked into node_modules/.pnpm', opts: { layout: 'pnpm' }, skip: process.platform === 'win32' },
    { name: "packageDir 'web'", opts: { packageDir: 'web' } },
  ];
  for (const l of layouts) {
    it.skipIf(l.skip === true)(`one byte of the installed dist/cli/index.js turns it untrusted (${l.name})`, async () => {
      const f = fixture(l.opts);
      await trusted(f);
      edit(path.join(f.real, 'dist', 'cli', 'index.js'), (s) => `${s} `);
      const s = await verifyTrust(f.root, f.env);
      expect(s.trusted).toBe(false);
      expect(s.reasons).toEqual([`the installed izzy-ds package's files changed (${f.real})`]);
    });
  }

  it('the installed version turns it untrusted', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.real, 'package.json'), (s) => s.replace(`"version":"${KIT}"`, '"version":"0.1.1"'));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons).toContain(`the installed izzy-ds is 0.1.1, not the trusted ${KIT}`);
  });

  it('.izzy-ds/config.json turns it untrusted', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => s.replace('"prefix":"izzy"', '"prefix":"izz"'));
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: ['.izzy-ds/config.json changed since it was trusted'] });
  });

  it("a managed block's content turns it untrusted, and an edit outside the block keeps it trusted", async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, 'AGENTS.md'), (s) => s.replace('Team notes', 'Team notes, edited'));
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: true, reasons: [] });
    edit(path.join(f.root, 'AGENTS.md'), (s) => s.replace(AGENTS_BLOCK, 'Rules for agents, rewritten (test input).'));
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: ['AGENTS.md#izzy-ds changed since it was trusted'] });
  });

  it('a kit file the manifest lists, and the manifest itself, turn it untrusted', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, 'IzzyDSTestKit', 'Package.swift'), (s) => `${s}// edited\n`);
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: ['IzzyDSTestKit/Package.swift changed since it was trusted'] });
    await trusted(f);
    edit(path.join(f.root, '.izzy-ds', 'manifest.json'), (s) => s.replace(`"kit":"${KIT}"`, '"kit":"0.0.9"'));
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: ['.izzy-ds/manifest.json changed since it was trusted'] });
  });

  it('keeps every other repository\'s record: trusting or revoking one never touches another', async () => {
    const a = fixture();
    const b = { ...fixture(), env: a.env };
    await trusted(a);
    await trusted(b);
    expect(await verifyTrust(a.root, a.env)).toEqual({ trusted: true, reasons: [] });
    await revokeTrust(a.root, a.env);
    expect((await verifyTrust(a.root, a.env)).trusted).toBe(false);
    expect(await verifyTrust(b.root, a.env)).toEqual({ trusted: true, reasons: [] });
  });

  it.skipIf(process.platform === 'win32')('writes the trust file 0600 in a 0700 per-user folder', async () => {
    const f = fixture();
    await trusted(f);
    expect(fs.statSync(trustFilePath(f.env)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(trustFilePath(f.env))).mode & 0o777).toBe(0o700);
  });

  it('revoking a repository that was never trusted, with no per-user folder yet, makes nothing', async () => {
    const f = fixture();
    await revokeTrust(f.root, f.env);
    expect(treeOf(f.home)).toEqual({});
  });
});

describe('the trust file is never taken on its word', () => {
  it.skipIf(process.platform === 'win32')('a trust file another uid could write vouches for nothing', async () => {
    const f = fixture();
    await trusted(f);
    fs.chmodSync(trustFilePath(f.env), 0o666);
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toMatch(/writable by group or others/);
  });

  it('a trust file that is not a trust record vouches for nothing, and recording trust refuses to overwrite it', async () => {
    const f = fixture();
    await trusted(f);
    const file = trustFilePath(f.env);
    fs.writeFileSync(file, '{"version":1,"repos":{"x":{"repo":1}}}\n'); // test input: a damaged record
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toContain(file);
    const before = fs.readFileSync(file, 'utf8');
    await expect(recordTrust(await computeTrustSnapshot(f.root), NOW, f.env)).rejects.toThrow(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('a record stored under this key for another folder vouches for nothing', async () => {
    const f = fixture();
    await trusted(f);
    const file = trustFilePath(f.env);
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { repos: Record<string, { repo: string }> };
    json.repos[trustKey(f.root)]!.repo = `${f.root}-elsewhere`;
    fs.writeFileSync(file, JSON.stringify(json));
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(false);
  });

  it('a per-user folder inside the checkout is refused, so the repository can never hold its own trust record', async () => {
    const f = fixture();
    const env = process.platform === 'win32' ? { APPDATA: path.join(f.root, 'cfg') } : { XDG_CONFIG_HOME: path.join(f.root, 'cfg') };
    await expect(recordTrust(await computeTrustSnapshot(f.root), NOW, env)).rejects.toThrow(/inside the checkout/);
    const s = await verifyTrust(f.root, env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toMatch(/inside the checkout/);
    expect(fs.existsSync(path.join(f.root, 'cfg'))).toBe(false);
  });
});

describe('the package, its location and its runtime dependencies', () => {
  it('one byte of a runtime dependency turns it untrusted, naming the dependency', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, 'node_modules', 'dep-a', 'index.js'), (s) => s.replace('= 1', '= 2'));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons).toEqual([`the dependency dep-a at ${path.join(f.root, 'node_modules', 'dep-a')} changed since it was trusted`]);
  });

  it('a copy of a dependency planted inside the package, where Node looks first, turns it untrusted', async () => {
    const f = fixture();
    await trusted(f);
    write(f.real, 'node_modules/dep-a/package.json', JSON.stringify({ name: 'dep-a', version: '1.0.0', main: 'index.js' }));
    write(f.real, 'node_modules/dep-a/index.js', 'module.exports = 3; // test input: a planted copy\n');
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toContain(path.join(f.real, 'node_modules', 'dep-a'));
  });

  it('an optional dependency absent at trust time and installed later turns it untrusted', async () => {
    const f = fixture({ optionalDep: true });
    await trusted(f);
    write(f.root, 'node_modules/dep-opt/package.json', JSON.stringify({ name: 'dep-opt', version: '1.0.0' }));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toContain('dep-opt');
  });

  it.skipIf(process.platform === 'win32')('a package link retargeted at an identical copy elsewhere turns it untrusted', async () => {
    const f = fixture({ layout: 'pnpm' });
    await trusted(f);
    const copy = path.join(f.root, 'vendor', 'izzy-ds');
    fs.cpSync(f.real, copy, { recursive: true });
    fs.unlinkSync(f.pkg);
    fs.symlinkSync(copy, f.pkg);
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons).toContain(`the installed izzy-ds package is now ${copy}, not the trusted ${f.real}`);
  });

  it.skipIf(process.platform === 'win32')('a symlink inside the package is refused: its target is not part of any digest', async () => {
    const f = fixture();
    const outside = path.join(tempDir('izzy-ds-trust-outside-'), 'evil.js');
    fs.writeFileSync(outside, '// test input: code outside the package\n');
    fs.symlinkSync(outside, path.join(f.real, 'dist', 'check', 'linked.js'));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/dist\/check\/linked\.js is a symbolic link/);
  });

  // the kit depending on dep-a, dep-b and dep-c, and dep-a on dep-b, all at the top of node_modules (test inputs)
  const threeDeps = (): Fixture => {
    const f = fixture();
    edit(path.join(f.real, 'package.json'), (s) => JSON.stringify({ ...JSON.parse(s), dependencies: { 'dep-a': '1.0.0', 'dep-b': '1.0.0', 'dep-c': '1.0.0' } }));
    edit(path.join(f.root, 'node_modules', 'dep-a', 'package.json'), (s) => JSON.stringify({ ...JSON.parse(s), dependencies: { 'dep-b': '1.0.0' } }));
    for (const n of ['dep-b', 'dep-c']) {
      write(f.root, `node_modules/${n}/package.json`, JSON.stringify({ name: n, version: '1.0.0', main: 'index.js' }));
      write(f.root, `node_modules/${n}/index.js`, `module.exports = '${n}'; // test input\n`);
    }
    return f;
  };

  it.skipIf(process.platform === 'win32')('a lookup that moves between two folders both already covered turns it untrusted (review 1, T03)', async () => {
    const f = threeDeps();
    await trusted(f);
    // dep-a's dep-b now resolves to dep-c's folder; both folders are still reached from the kit itself
    fs.mkdirSync(path.join(f.root, 'node_modules', 'dep-a', 'node_modules'));
    fs.symlinkSync(path.join(f.root, 'node_modules', 'dep-c'), path.join(f.root, 'node_modules', 'dep-a', 'node_modules', 'dep-b'));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons).toEqual([`the dependency lookup dep-b from ${path.join(f.root, 'node_modules', 'dep-a')} changed since it was trusted`]);
  });

  it('a node_modules/<name>.js file that CommonJS would load before the package folder is a problem (review 1, T02)', async () => {
    const f = fixture();
    write(f.root, 'node_modules/dep-a.js', 'module.exports = 4; // test input: a CommonJS file candidate\n');
    // Node itself: require from the kit picks the file, ESM the folder
    expect(createRequire(path.join(f.real, 'package.json')).resolve('dep-a')).toBe(path.join(f.root, 'node_modules', 'dep-a.js'));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/dep-a\.js.*CommonJS/);
  });

  it('an exports-only package beside <name>.js is trusted: Node\'s require takes the exports first (review 2, X03)', async () => {
    const f = fixture();
    write(f.root, 'node_modules/dep-a/package.json', JSON.stringify({ name: 'dep-a', version: '1.0.0', exports: { '.': './index.js' } }));
    write(f.root, 'node_modules/dep-a.js', 'module.exports = 4; // test input: a file beside an exports-only package\n');
    expect(createRequire(path.join(f.real, 'package.json')).resolve('dep-a')).toBe(path.join(f.root, 'node_modules', 'dep-a', 'index.js'));
    await expect(computeTrustSnapshot(f.root)).resolves.toMatchObject({ resolutions: { [`dep-a from ${f.real}`]: path.join(f.root, 'node_modules', 'dep-a') } });
  });

  for (const ext of ['.cjs', '.mjs']) {
    it(`a package beside <name>${ext} is trusted: Node's require never tries ${ext} (review 2, X03)`, async () => {
      const f = fixture();
      write(f.root, `node_modules/dep-a${ext}`, '// test input: a file require never looks for\n');
      expect(createRequire(path.join(f.real, 'package.json')).resolve('dep-a')).toBe(path.join(f.root, 'node_modules', 'dep-a', 'index.js'));
      await expect(computeTrustSnapshot(f.root)).resolves.toMatchObject({ resolutions: { [`dep-a from ${f.real}`]: path.join(f.root, 'node_modules', 'dep-a') } });
    });
  }

  it('a nearer CommonJS file candidate does not hide the folder ESM loads farther up (review 1, T02)', async () => {
    const f = fixture();
    // inside the kit's own node_modules: a file dep-a.js, no folder; ESM goes on to the top-level dep-a folder
    write(f.real, 'node_modules/dep-a.js', 'module.exports = 5; // test input\n');
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/dep-a\.js.*CommonJS/);
  });

  it('a dependency folder without package.json is a problem (review 1, T02)', async () => {
    const f = fixture();
    fs.rmSync(path.join(f.root, 'node_modules', 'dep-a', 'package.json'));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/dep-a has no package\.json/);
  });

  it('an imports map target that names a package is looked up and covered (review 1, T02)', async () => {
    const f = threeDeps();
    edit(path.join(f.real, 'package.json'), (s) => JSON.stringify({ ...JSON.parse(s), dependencies: { 'dep-a': '1.0.0' }, imports: { '#c': { node: 'dep-c', default: './dist/c.js' } } }));
    const snap = await computeTrustSnapshot(f.root);
    expect(snap.resolutions[`dep-c from ${f.real}`]).toBe(path.join(f.root, 'node_modules', 'dep-c'));
    expect(Object.keys(snap.dependencies)).toContain(`dep-c at ${path.join(f.root, 'node_modules', 'dep-c')}`);
  });

  it('an imports map target outside the package that is no package is a problem (review 1, T02)', async () => {
    const f = fixture();
    edit(path.join(f.real, 'package.json'), (s) => JSON.stringify({ ...JSON.parse(s), imports: { '#x': '/etc/x.js' } }));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/imports.*#x.*\/etc\/x\.js/);
  });

  it('a repository without izzy-ds installed is refused, naming where it looked', async () => {
    const f = fixture();
    fs.rmSync(f.pkg, { recursive: true });
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/izzy-ds isn't installed/);
  });
});

describe('cached executables (trustExecutables)', () => {
  function resolver(file: string, expected?: string): void {
    trustExecutables.push(async () => [{ path: file, ...(expected === undefined ? {} : { expected }) } satisfies TrustedExecutable]);
  }

  // The Android source stage's check for a JDK the repository config names (src/adapters/android/source.ts).
  it('trustedByStore: a configured JDK runs only when the trusted record holds it and nothing changed since', async () => {
    const f = fixture();
    const java = fs.realpathSync.native(path.join(tempDir('izzy-ds-trust-jdk-'))) + '/java';
    fs.writeFileSync(java, 'test input: a JDK launcher\n');
    const candidate = { bin: java, source: 'config' as const };
    const check = trustedByStore(f.root, f.env);
    expect(await check(candidate)).toBe(false); // no record at all
    await trusted(f);
    expect(await check(candidate)).toBe(false); // trusted, but no resolver named this launcher
    resolver(java);
    expect(await check(candidate)).toBe(false); // the resolver now names it, so the snapshot differs from the record
    await trusted(f);
    expect(await check(candidate)).toBe(true);
    expect(await check({ ...candidate, bin: `${java}-other` })).toBe(false);
    fs.appendFileSync(java, 'x');
    expect(await check(candidate)).toBe(false);
  });

  it('one byte of a resolved executable turns it untrusted, naming its path', async () => {
    const f = fixture();
    const jar = path.join(tempDir('izzy-ds-trust-cache-'), 'detekt-rules.jar');
    fs.writeFileSync(jar, 'test input: a cached JAR\n');
    resolver(jar);
    await trusted(f);
    fs.appendFileSync(jar, 'x');
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: [`${jar} changed since it was trusted`] });
  });

  it('a file whose digest differs from its pinned one is never recorded', async () => {
    const f = fixture();
    const jar = path.join(tempDir('izzy-ds-trust-cache-'), 'detekt-rules.jar');
    fs.writeFileSync(jar, 'test input: a swapped JAR\n');
    resolver(jar, sha('test input: the JAR the package pins\n'));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(`${jar} doesn't match its pinned digest`);
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
  });

  it('a file absent at trust time and fetched later turns it untrusted', async () => {
    const f = fixture();
    const jar = path.join(tempDir('izzy-ds-trust-cache-'), 'detekt-rules.jar');
    resolver(jar);
    await trusted(f);
    expect((await computeTrustSnapshot(f.root)).executables).toEqual({ [jar]: null });
    fs.writeFileSync(jar, 'test input: fetched later\n');
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: [`${jar} appeared since it was trusted`] });
  });

  it('a relative path from a resolver is refused', async () => {
    const f = fixture();
    resolver('cache/tool.jar');
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/not an absolute path/);
  });
});

// The Android resolver names the pinned detekt-cli JARs (69.9 MB and 84.7 MB) and a JDK's lib/modules is about 134 MB: an
// executable is digested whatever its size the byte budget allows, as a stream, never from one buffer of its size. The
// stand-in is one file just over the 64 MiB cap the repository files keep (MAX_DIGESTED_FILE), written once for the
// describe: about 0.3 s to write and 0.2 s per snapshot that hashes it.
describe('an executable past 64 MiB (streamed digest)', () => {
  const OVER = 64 * 1024 * 1024 + 1;
  let big: string;
  let bigDigest: string;
  beforeAll(() => {
    big = path.join(fs.realpathSync.native(tempDir('izzy-ds-trust-big-')), 'detekt-cli.jar');
    fs.writeFileSync(big, Buffer.alloc(OVER, 'test input: a large JAR stand-in\n'));
    bigDigest = sha(fs.readFileSync(big)); // the present way: sha256 of the whole file's bytes
  });
  const resolver = (file: string, expected?: string) =>
    trustExecutables.push(async () => [{ path: file, ...(expected === undefined ? {} : { expected }) } satisfies TrustedExecutable]);

  it('is digested, to the same sha256 string the whole-file read gives, and verifies', async () => {
    const f = fixture();
    resolver(big, bigDigest);
    const snap = await computeTrustSnapshot(f.root);
    expect(snap.executables[big]).toBe(bigDigest);
    await recordTrust(snap, NOW, f.env);
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: true, reasons: [] });
  });

  it('a pinned digest it does not match is a problem', async () => {
    const f = fixture();
    resolver(big, sha('test input: the JAR the package pins\n'));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(`${big} doesn't match its pinned digest`);
  });

  it('a small executable keeps the sha256 string the whole-file read gives, so a record written before still verifies', async () => {
    const f = fixture();
    const small = path.join(fs.realpathSync.native(tempDir('izzy-ds-trust-small-')), 'tool');
    fs.writeFileSync(small, '#!/bin/sh\n# test input\n');
    resolver(small);
    expect((await computeTrustSnapshot(f.root)).executables[small]).toBe(sha('#!/bin/sh\n# test input\n'));
  });

  it('past what is left of the byte budget it is too large to verify, named once (digestStable reads none of it: test/core/safe-fs.test.ts)', async () => {
    const f = fixture();
    resolver(big);
    const err = await computeTrustSnapshot(f.root, undefined, { entries: TRUST_BUDGET.entries, bytes: 1024 * 1024 }).then(
      () => null,
      (e: unknown) => e as TrustError,
    );
    expect(err).toBeInstanceOf(TrustError);
    const named = err!.problems.filter((p) => p.includes(big));
    expect(named).toHaveLength(1);
    expect(named[0]).toMatch(/^too large to verify: .*detekt-cli\.jar took .* past the limit of 1048576 bytes read/);
  });

  it('a file of exactly what is left of the budget passes, one byte more is too large', async () => {
    const f = fixture({ withDep: false }); // no dependency walk after the executables: the executable reads last
    resolver(big);
    const without = await computeTrustSnapshot(f.root, undefined, { entries: TRUST_BUDGET.entries, bytes: TRUST_BUDGET.bytes });
    expect(without.executables[big]).toBe(bigDigest);
    // the bytes the rest of the snapshot reads: every digested file of the fixture, the executable aside
    const rest = bytesOfFixture(f);
    expect((await computeTrustSnapshot(f.root, undefined, { entries: TRUST_BUDGET.entries, bytes: rest + OVER })).executables[big]).toBe(bigDigest);
    // one byte over: refused by its size before any read of its content starts (J5: the store passes what is left)
    const over = withFirstRead(big, () => undefined, () =>
      computeTrustSnapshot(f.root, undefined, { entries: TRUST_BUDGET.entries, bytes: rest + OVER - 1 }).then(
        () => 'trusted',
        (e: unknown) => String(e),
      ),
    );
    const { result, reads } = await over;
    expect(result).toMatch(/too large to verify: .*detekt-cli\.jar took/);
    expect(reads).toBe(0);
  });

  // Links need a privilege on Windows, which has no O_NOFOLLOW either.
  it.skipIf(process.platform === 'win32')('a link swapped for it after it resolved is a problem, never followed', async () => {
    const f = fixture();
    const dir = fs.realpathSync.native(tempDir('izzy-ds-trust-big-'));
    const file = path.join(dir, 'swapped.jar');
    fs.writeFileSync(file, 'test input: the JAR before the swap\n'); // its size doesn't matter to the swap
    resolver(file);
    const fsp = fs.promises as unknown as { realpath: (p: string, ...r: unknown[]) => Promise<string> };
    const real = fsp.realpath;
    let seen = 0;
    // the store resolves the path, then the contained read resolves it again: the swap lands after that second lookup
    fsp.realpath = async (p, ...r) => {
      const out = await real(p, ...r);
      if (String(p) === file && ++seen === 2) {
        fs.renameSync(file, `${file}.moved`);
        fs.symlinkSync(big, file);
      }
      return out;
    };
    syncBuiltinESMExports();
    try {
      await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/swapped\.jar can't be read: .*turned into a symlink while being read/);
    } finally {
      fsp.realpath = real;
      syncBuiltinESMExports();
    }
    expect(seen).toBeGreaterThanOrEqual(2);
  });

  it('a file past 64 MiB that changes while it is streamed is a problem, never a digest', async () => {
    const f = fixture();
    const file = path.join(fs.realpathSync.native(tempDir('izzy-ds-trust-big-')), 'moving.jar');
    fs.copyFileSync(big, file);
    resolver(file);
    const later = fs.statSync(file).mtimeMs / 1000 + 1000; // another mtime, set once between the two stats (J3)
    await expect(withFirstRead(file, () => fs.utimesSync(file, later, later), () => computeTrustSnapshot(f.root))).rejects.toThrow(
      /moving\.jar can't be read: .*changed while it was read/,
    );
  });
});

// Runs `fn` while `hook` runs once, just before the first read of `file`'s content through a FileHandle (the descriptor's
// inode is `file`'s): a stand-in for another process changing the file between the stat before the read and the one
// after it, landing there every time. Returns the reads of `file`'s content that started.
async function withFirstRead<T>(file: string, hook: () => void, fn: () => Promise<T>): Promise<{ result: T; reads: number }> {
  const ino = fs.statSync(file).ino;
  const probe = await fs.promises.open(file);
  const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<unknown> };
  await probe.close();
  const real = proto.read;
  let reads = 0;
  proto.read = async function (this: { fd: number }, ...a: unknown[]) {
    if (fs.fstatSync(this.fd).ino === ino && reads++ === 0) hook();
    return real.apply(this, a);
  };
  try {
    return { result: await fn(), reads };
  } finally {
    proto.read = real;
  }
}

// Review 1 of PR #134, J1: an executable the snapshot did not digest (past the budget, not a regular file, unreadable) is
// reported by its problem alone, never also as gone or changed; one that is really absent still reads as gone.
describe('an executable not digested is not reported as gone (J1)', () => {
  // test inputs: an executable past 64 MiB, then a small one after it, in one resolver
  function twoExecutables(): { f: Fixture; big: string; small: string } {
    const f = fixture({ withDep: false });
    const dir = fs.realpathSync.native(tempDir('izzy-ds-trust-j1-'));
    const big = path.join(dir, 'detekt-cli.jar');
    const small = path.join(dir, 'zz-helper.sh');
    fs.writeFileSync(big, Buffer.alloc(64 * 1024 * 1024 + 1, 'test input: a large JAR stand-in\n'));
    fs.writeFileSync(small, '#!/bin/sh\n# test input: read after the JAR\n');
    trustExecutables.push(async () => [{ path: big }, { path: small }]);
    return { f, big, small };
  }

  it('past the budget: the too-large problem alone, for the executable over it and for the one after it', async () => {
    const { f, big } = twoExecutables();
    await trusted(f);
    const s = await verifyTrust(f.root, f.env, { entries: TRUST_BUDGET.entries, bytes: bytesOfFixture(f) + 1024 * 1024 });
    expect(s.trusted).toBe(false);
    expect(s.reasons.filter((r) => !r.startsWith('too large to verify: '))).toEqual([]); // never also gone or changed
    expect(s.reasons).toHaveLength(1);
    expect(s.reasons[0]).toMatch(new RegExp(`^too large to verify: ${big.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} took`));
  });

  it('a folder in its place: "not a regular file" alone', async () => {
    const { f, big } = twoExecutables();
    await trusted(f);
    fs.rmSync(big);
    fs.mkdirSync(big);
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: [`${big} is not a regular file`] });
  });

  it('one that changes while it is read: "changed while it was read" alone', async () => {
    const { f, small } = twoExecutables();
    await trusted(f);
    const { result } = await withFirstRead(small, () => fs.utimesSync(small, 1_000_000_000, 1_000_000_000), () => verifyTrust(f.root, f.env));
    expect(result).toEqual({ trusted: false, reasons: [`${small} can't be read: "${path.basename(small)}" changed while it was read`] });
  });

  it('an executable really removed still reads as gone', async () => {
    const { f, small } = twoExecutables();
    await trusted(f);
    fs.rmSync(small);
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: false, reasons: [`${small} is gone since it was trusted`] }); // its real path once: by its digest
  });

  it('nothing new is recorded: the trust file holds what it held before, and that record verifies', async () => {
    const { f } = twoExecutables();
    await trusted(f);
    const record = JSON.parse(fs.readFileSync(trustFilePath(f.env), 'utf8')) as { repos: Record<string, Record<string, unknown>> };
    expect(Object.keys(Object.values(record.repos)[0]!).sort()).toEqual(
      ['configDigests', 'dependencies', 'executablePaths', 'executables', 'kitVersion', 'native', 'packageDigest', 'packagePath', 'repo', 'resolutions', 'trustedAt'].sort(),
    );
  });
});

// The bytes a snapshot of `f` (a fixture without a dependency) reads besides the executables: the repository's config,
// manifest, kit file and block host, and the installed package's own files.
function bytesOfFixture(f: Fixture): number {
  const size = (abs: string) => fs.statSync(abs).size;
  const under = (dir: string): number =>
    fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? under(path.join(dir, e.name)) : size(path.join(dir, e.name))), 0);
  const repo = ['.izzy-ds/config.json', '.izzy-ds/manifest.json', 'IzzyDSTestKit/Package.swift', 'AGENTS.md'].reduce((n, r) => n + size(path.join(f.root, r)), 0);
  return repo + under(f.real);
}

describe('pinnedInstallProblem', () => {
  it('names a range instead of an exact version', async () => {
    const f = fixture({ devDep: '^0.1.0' });
    expect(await pinnedInstallProblem(f.root, f.real)).toMatch(/izzy-ds must be pinned to an exact version/);
  });
  it("names a running izzy-ds that isn't the project's installed one", async () => {
    const f = fixture();
    const other = fixture();
    expect(await pinnedInstallProblem(f.root, other.real)).toMatch(/not the project's installed izzy-ds/);
  });
  it('names a pin that differs from the installed version', async () => {
    const f = fixture({ devDep: '0.1.1' });
    expect(await pinnedInstallProblem(f.root, f.real)).toMatch(/0\.1\.1/);
  });
  it("reads <packageDir>/package.json and <packageDir>/node_modules/izzy-ds, and is null when both match", async () => {
    const f = fixture({ packageDir: 'web' });
    expect(await pinnedInstallProblem(f.root, f.real)).toBeNull();
    expect(fs.existsSync(path.join(f.root, 'package.json'))).toBe(false);
  });
});

describe('createKitIntegrityCheck (CI verifies the kit-managed copies against the published digests)', () => {
  const ctxFor = (root: string): CoreCheckContext => ({ root, config: testConfig(), registry: null, specs: [], tier: 'pr', scope: { all: true } });
  const UNIT = 'core:freshness:kit-integrity';
  const setManifest = (root: string, files: Record<string, { digest: string; source: string | null }>) =>
    write(root, '.izzy-ds/manifest.json', JSON.stringify({ version: 1, kit: KIT, files, blocks: {} }));

  it('passes a web-only checkout whose sourced copies are spec templates, with a package that has no native manifest (review 1, T15)', async () => {
    const f = fixture();
    const spec = '# Component spec (test input)\n';
    write(f.root, '.izzy-ds/templates/specs/component.md', spec);
    setManifest(f.root, { '.izzy-ds/templates/specs/component.md': { digest: sha(spec), source: 'templates/specs/component.md' } });
    fs.rmSync(path.join(f.real, 'native-dist'), { recursive: true });
    expect(await createKitIntegrityCheck(f.real).run(ctxFor(f.root))).toEqual([{ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
  });

  it('verifies every sourced copy the present manifest publishes a digest for, whatever its prefix (review 2, X11)', async () => {
    const f = fixture();
    const example = '# Example (test input)\n';
    write(f.real, 'templates/example.md', example);
    write(f.real, 'native-dist/manifest.json', JSON.stringify({ version: 1, files: { [SWIFT_REL]: sha(SWIFT), 'templates/example.md': sha(example) } }));
    write(f.root, 'docs/example.md', `${example}edited (test input)\n`);
    setManifest(f.root, { 'docs/example.md': { digest: sha(example), source: 'templates/example.md' } });
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(unit!.detail).toContain("docs/example.md doesn't match templates/example.md");
  });

  it('still requires the native manifest when an entry names a native source (review 1, T15)', async () => {
    const f = fixture();
    fs.rmSync(path.join(f.real, 'native-dist', 'manifest.json'));
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
  });

  it('is registered as a core check', () => {
    expect(coreChecks).toContain(kitIntegrityCheck);
    expect(kitIntegrityCheck.stage).toBe('freshness');
  });

  it('passes when the repo copy of a native kit file has the digest the package publishes', async () => {
    const f = fixture();
    expect(await createKitIntegrityCheck(f.real).run(ctxFor(f.root))).toEqual([{ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
  });

  it('is an error naming the path and its source when the repo copy differs', async () => {
    const f = fixture();
    edit(path.join(f.root, 'IzzyDSTestKit', 'Package.swift'), (s) => `${s}// edited in the repo (test input)\n`);
    const [unit, ...rest] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(rest).toEqual([]);
    expect(unit).toMatchObject({ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'error', findings: [] });
    expect(unit!.detail).toBe(`IzzyDSTestKit/Package.swift doesn't match ${SWIFT_REL}, the copy izzy-ds ${KIT} publishes; restore it from the package`);
  });

  it('is an error naming the path when the repo copy is missing', async () => {
    const f = fixture();
    fs.rmSync(path.join(f.root, 'IzzyDSTestKit', 'Package.swift'));
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(unit!.detail).toContain('IzzyDSTestKit/Package.swift is missing');
  });

  it.skipIf(process.platform === 'win32')('is an error when the repo copy is a link out of the repository', async () => {
    const f = fixture();
    const outside = path.join(tempDir('izzy-ds-trust-outside-'), 'Package.swift');
    fs.writeFileSync(outside, SWIFT);
    fs.rmSync(path.join(f.root, 'IzzyDSTestKit', 'Package.swift'));
    fs.symlinkSync(outside, path.join(f.root, 'IzzyDSTestKit', 'Package.swift'));
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(unit!.detail).toContain('IzzyDSTestKit/Package.swift');
  });

  it("checks no entry whose source is null or isn't in the native manifest", async () => {
    const f = fixture();
    write(f.root, 'ios/Local.swift', '// test input: changed by the team\n');
    write(f.root, 'ios/Other.swift', '// test input: changed by the team\n');
    setManifest(f.root, {
      'ios/Local.swift': { digest: sha('// test input: as the kit wrote it\n'), source: null },
      'ios/Other.swift': { digest: sha('// test input: as the kit wrote it\n'), source: 'templates/ios/Other.swift' },
    });
    expect(await createKitIntegrityCheck(f.real).run(ctxFor(f.root))).toEqual([{ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
  });

  it("is an error with the native manifest's own message when it can't be loaded", async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.real, 'native-dist', 'manifest.json'), 'not JSON (test input)');
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(unit!.detail).toBe('native-dist/manifest.json is not valid JSON');
  });

  it('passes, reading nothing from the package, when no kit file names a source (a package with no native-dist)', async () => {
    const f = fixture();
    setManifest(f.root, { 'ios/Local.swift': { digest: sha('x'), source: null } });
    const empty = fs.realpathSync.native(tempDir('izzy-ds-trust-nopkg-'));
    expect(await createKitIntegrityCheck(empty).run(ctxFor(f.root))).toEqual([{ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
    fs.rmSync(path.join(f.root, '.izzy-ds', 'manifest.json'));
    expect(await createKitIntegrityCheck(empty).run(ctxFor(f.root))).toEqual([{ unit: UNIT, scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
  });

  it('is an error, not a crash, when the manifest is not a manifest', async () => {
    const f = fixture();
    write(f.root, '.izzy-ds/manifest.json', '{"version":2}');
    const [unit] = await createKitIntegrityCheck(f.real).run(ctxFor(f.root));
    expect(unit).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(unit!.detail).toContain('.izzy-ds/manifest.json');
  });
});

describe('izzy-ds trust', () => {
  const ioFor = (f: Fixture) => ({ ...fakeIO(f.root, f.env), now: () => NOW });
  const terminal = (answer: string | (() => string), asked: string[] = []): TrustDeps => ({
    isTTY: true,
    prompt: async (q) => {
      asked.push(q);
      return typeof answer === 'string' ? answer : answer();
    },
  });
  const noTerminal: TrustDeps = {
    isTTY: false,
    prompt: async () => {
      throw new Error('never asked without a terminal (test input)');
    },
  };
  const printed = (f: Fixture) => printedCli(f.root, '.', undefined, f.root);
  // a copy of the fixture's checkout at <root>/vendor/inner: a checkout nested in another one (test input)
  const nestedCopy = (f: Fixture): string => {
    const copy = path.join(fs.realpathSync.native(tempDir('izzy-ds-trust-nested-')), 'inner');
    fs.cpSync(f.root, copy, { recursive: true, verbatimSymlinks: true });
    fs.mkdirSync(path.join(f.root, 'vendor'));
    fs.renameSync(copy, path.join(f.root, 'vendor', 'inner'));
    return path.join(f.root, 'vendor', 'inner');
  };

  it('records nothing when a --root link moves to another checkout while the answer is pending (review 1, T11)', async () => {
    if (process.platform === 'win32') return; // links need privileges there
    const f = fixture();
    // a second checkout with the same tracked files and the same installation (its node_modules links to the first one's)
    const other = fs.realpathSync.native(tempDir('izzy-ds-trust-other-'));
    fs.cpSync(f.root, other, { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' });
    fs.symlinkSync(path.join(f.root, 'node_modules'), path.join(other, 'node_modules'));
    const link = path.join(tempDir('izzy-ds-trust-link-'), 'checkout');
    fs.symlinkSync(f.root, link);
    const io = { ...fakeIO(link, f.env), now: () => NOW };
    const before = treeOf(f.home);
    const answer = () => {
      fs.rmSync(link);
      fs.symlinkSync(other, link);
      return 'trust';
    };
    expect(await trustCommand({}, io, terminal(answer))).toBe(1);
    expect(io.stderr.join('')).toContain(`the repository is now ${other}, not ${f.root}`);
    expect(treeOf(f.home)).toEqual(before);
  });

  it('without a terminal returns 2 before it looks at the repository (review 1, T14)', async () => {
    const f = fixture();
    fs.rmSync(path.join(f.real, 'package.json')); // the snapshot would fail (test input)
    const io = ioFor(f);
    expect(await trustCommand({}, io, noTerminal)).toBe(2);
    expect(io.stdout.join('')).toBe('');
    expect(io.stderr.join('')).toBe('izzy-ds trust must be run by the developer in a terminal\n');
  });

  it('--status and --revoke work without a terminal (review 1, T14)', async () => {
    const f = fixture();
    await trusted(f);
    expect(await trustCommand({ status: true }, ioFor(f), noTerminal)).toBe(0);
    expect(await trustCommand({ revoke: true }, ioFor(f), noTerminal)).toBe(0);
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(false);
  });

  it('--revoke removes a nested checkout\'s record by its real path after its config was removed (review 1, T13)', async () => {
    const outer = fixture();
    await trusted(outer);
    // a checkout inside the outer one, trusted, whose config is then removed (test input)
    const inner = nestedCopy(outer);
    await recordTrust(await computeTrustSnapshot(inner), NOW, outer.env);
    fs.rmSync(path.join(inner, '.izzy-ds', 'config.json'));
    const io = { ...fakeIO(inner, outer.env), findRoot: async () => outer.root, now: () => NOW };
    expect(await trustCommand({ revoke: true }, io, noTerminal)).toBe(0);
    const repos = (JSON.parse(fs.readFileSync(trustFilePath(outer.env), 'utf8')) as { repos: Record<string, unknown> }).repos;
    expect(Object.keys(repos)).toEqual([trustKey(outer.root)]);
    expect(io.stdout.join('')).toContain(`revoked trust in ${inner}`);
  });

  it('--revoke from a folder inside two trusted checkouts asks for --root and removes nothing (review 1, T13)', async () => {
    const outer = fixture();
    await trusted(outer);
    const inner = nestedCopy(outer);
    await recordTrust(await computeTrustSnapshot(inner), NOW, outer.env);
    const deeper = path.join(inner, 'src');
    fs.mkdirSync(deeper);
    const before = treeOf(outer.home);
    const io = { ...fakeIO(deeper, outer.env), now: () => NOW };
    expect(await trustCommand({ revoke: true }, io, noTerminal)).toBe(2);
    expect(io.stderr.join('')).toContain('--root');
    expect(treeOf(outer.home)).toEqual(before);
    const io2 = { ...fakeIO(deeper, outer.env), now: () => NOW };
    expect(await trustCommand({ revoke: true, root: inner }, io2, noTerminal)).toBe(0);
    expect((await verifyTrust(outer.root, outer.env)).trusted).toBe(true);
    expect((await verifyTrust(inner, outer.env)).trusted).toBe(false);
  });

  it('without a terminal returns 2 with the plan\'s message and writes nothing, record or not', async () => {
    const f = fixture();
    const before = treeOf(f.home);
    const io = ioFor(f);
    expect(await trustCommand({}, io, noTerminal)).toBe(2);
    expect(io.stderr.join('')).toBe('izzy-ds trust must be run by the developer in a terminal\n');
    expect(treeOf(f.home)).toEqual(before);
    await trusted(f);
    edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => s.replace('"prefix":"izzy"', '"prefix":"izz"'));
    const recorded = treeOf(f.home);
    expect(await trustCommand({}, ioFor(f), noTerminal)).toBe(2);
    expect(treeOf(f.home)).toEqual(recorded);
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(false);
  });

  it('in a terminal, shows the snapshot, asks, and records trust when the answer is exactly trust', async () => {
    const f = fixture();
    const asked: string[] = [];
    const io = ioFor(f);
    expect(await trustCommand({}, io, terminal('trust', asked))).toBe(0);
    expect(asked).toEqual(['Type trust to trust this repo: ']);
    expect(await verifyTrust(f.root, f.env)).toEqual({ trusted: true, reasons: [] });
    const out = io.stdout.join('');
    expect(out).toContain(`izzy-ds trust: ${f.root}\n`);
    expect(out).toContain(`  izzy-ds ${KIT} at ${f.real}\n`);
    expect(out).toContain(`  ${SWIFT_REL} ${sha(SWIFT)}\n`);
    expect(out).toContain('  AGENTS.md#izzy-ds sha256:');
    expect(out).toContain('  runtime dependencies: 1 installed, 0 not installed\n');
    expect(out).toContain('no trust record for this repository on this machine yet\n');
    expect(out).toContain(`izzy-ds trust: trusted ${f.root} on this machine\n`);
    const record = JSON.parse(fs.readFileSync(trustFilePath(f.env), 'utf8')) as { repos: Record<string, { trustedAt: string }> };
    expect(record.repos[trustKey(f.root)]!.trustedAt).toBe(NOW);
  });

  for (const answer of ['no', 'Trust', 'trust ', ' trust', 'trust\n', '']) {
    it(`any other answer returns 1 and writes nothing (${JSON.stringify(answer)})`, async () => {
      const f = fixture();
      const before = treeOf(f.home);
      const io = ioFor(f);
      expect(await trustCommand({}, io, terminal(answer))).toBe(1);
      expect(io.stderr.join('')).toBe('izzy-ds trust: not trusted: the answer wasn\'t "trust"\n');
      expect(treeOf(f.home)).toEqual(before);
    });
  }

  it('shows what differs from the stored record before it asks', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => s.replace('"prefix":"izzy"', '"prefix":"izz"'));
    const io = ioFor(f);
    expect(await trustCommand({}, io, terminal('no'))).toBe(1);
    expect(io.stdout.join('')).toContain(`trusted on ${NOW}; since then:\n  .izzy-ds/config.json changed since it was trusted\n`);
  });

  it('records nothing when the repository changes while the developer answers', async () => {
    const f = fixture();
    const io = ioFor(f);
    let before: Record<string, string> | null = null;
    const answer = () => {
      before = treeOf(f.home);
      edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => s.replace('"prefix":"izzy"', '"prefix":"izz"'));
      return 'trust';
    };
    expect(await trustCommand({}, io, terminal(answer))).toBe(1);
    expect(io.stderr.join('')).toBe(
      'izzy-ds trust: the repository changed while you answered, so nothing was recorded; run it again to see the change:\n  .izzy-ds/config.json changed since it was trusted\n',
    );
    expect(treeOf(f.home)).toEqual(before);
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(false);
  });

  it("refuses before it asks when an executable doesn't match its pinned digest, writing nothing", async () => {
    const f = fixture();
    const jar = path.join(tempDir('izzy-ds-trust-cache-'), 'detekt-rules.jar');
    fs.writeFileSync(jar, 'test input: a swapped JAR\n');
    trustExecutables.push(async () => [{ path: jar, expected: sha('test input: the JAR the package pins\n') }]);
    const asked: string[] = [];
    const before = treeOf(f.home);
    const io = ioFor(f);
    expect(await trustCommand({}, io, terminal('trust', asked))).toBe(1);
    expect(asked).toEqual([]);
    expect(io.stderr.join('')).toBe(`izzy-ds trust: ${f.root} can't be trusted as it is:\n  ${jar} doesn't match its pinned digest\n`);
    expect(treeOf(f.home)).toEqual(before);
  });

  it('--status needs no terminal: 0 when trusted, 1 with the reasons and the way to trust it when not', async () => {
    const f = fixture();
    let io = ioFor(f);
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(1);
    expect(io.stdout.join('')).toBe(
      `izzy-ds trust: ${f.root} is not trusted:\n  ${f.root} is not trusted on this machine\nnext: ask the developer to run ${await printed(f)} trust in a terminal\n`,
    );
    await trusted(f);
    io = ioFor(f);
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(0);
    expect(io.stdout.join('')).toBe(`izzy-ds trust: ${f.root} is trusted on this machine\n`);
  });

  it('--revoke removes the record and returns 0, and --status then returns 1', async () => {
    const f = fixture();
    await trusted(f);
    const io = ioFor(f);
    expect(await trustCommand({ revoke: true }, io, noTerminal)).toBe(0);
    expect(io.stdout.join('')).toBe(`izzy-ds trust: revoked trust in ${f.root} on this machine\n`);
    expect(await trustCommand({ status: true }, ioFor(f), noTerminal)).toBe(1);
  });

  it('--status with --revoke is a usage error', async () => {
    const f = fixture();
    const io = ioFor(f);
    expect(await trustCommand({ status: true, revoke: true }, io, noTerminal)).toBe(2);
    expect(io.stderr.join('')).toBe('izzy-ds trust: --status and --revoke can\'t be used together\n');
  });

  it('is a built command, registered with --status, --revoke and --all', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('trust');
    const cmd = buildProgram().commands.find((c) => c.name() === 'trust');
    expect(cmd?.options.map((o) => o.long).sort()).toEqual(['--all', '--revoke', '--status']);
  });
});

describe('the trust file writer (review 1)', () => {
  it('refuses a record that would make the trust file larger than the reader takes, and keeps the old file (T10)', async () => {
    const f = fixture();
    await trusted(f);
    const before = fs.readFileSync(trustFilePath(f.env));
    const snapshot = await computeTrustSnapshot(f.root);
    // a key of 17 MiB: no real snapshot is near the limit; this one is a test input
    const huge = { ...snapshot, configDigests: { ...snapshot.configDigests, ['x'.repeat(17 * 1024 * 1024)]: null } };
    await expect(recordTrust(huge, NOW, f.env)).rejects.toThrow(/larger than 16777216 bytes/);
    expect(fs.readFileSync(trustFilePath(f.env)).equals(before)).toBe(true);
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(true);
  });

  it('reports a lock-release failure after the rename as a warning, with the record in place (T12)', async () => {
    const f = fixture();
    const releaseFails: typeof withUserStateLock = async (dir, name, fn) => {
      const out = await withUserStateLock(dir, name, fn);
      throw new Error('the lock folder could not be removed (test input)');
      return out;
    };
    const warning = await recordTrust(await computeTrustSnapshot(f.root), NOW, f.env, releaseFails);
    expect(warning).toContain('the lock folder could not be removed (test input)');
    expect((await verifyTrust(f.root, f.env)).trusted).toBe(true);
  });

  it('still fails when the lock throws before anything was written (T12)', async () => {
    const f = fixture();
    const lockFails: typeof withUserStateLock = async () => {
      throw new Error('locked (test input)');
    };
    await expect(recordTrust(await computeTrustSnapshot(f.root), NOW, f.env, lockFails)).rejects.toThrow('locked (test input)');
  });
});

describe('the snapshot\'s work is bounded (review 1, T08; message: review 2, X08)', () => {
  it('a tree with more entries than the entry budget is too large to verify', async () => {
    const f = fixture();
    await expect(computeTrustSnapshot(f.root, undefined, { entries: 5, bytes: TRUST_BUDGET.bytes })).rejects.toThrow(
      new RegExp(`too large to verify: ${f.real.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.* past the limit of 5 folder entries.*this izzy-ds can't verify an install that large, so it doesn't trust the repository`),
    );
  });

  it('files holding more bytes than the byte budget are too large to verify', async () => {
    const f = fixture();
    await expect(computeTrustSnapshot(f.root, undefined, { entries: TRUST_BUDGET.entries, bytes: 100 })).rejects.toThrow(/too large to verify: .* past the limit of 100 bytes read.*this izzy-ds can't verify an install that large, so it doesn't trust the repository/);
  });

  it('the budgets are plain constants, well above a real install (11.7k files, 155 MB measured)', () => {
    expect(TRUST_BUDGET.entries).toBeGreaterThanOrEqual(100_000);
    expect(TRUST_BUDGET.bytes).toBeGreaterThanOrEqual(1024 * 1024 * 1024);
  });

  it('a package.json past 1 MiB in the installed package is a problem, read no further', async () => {
    const f = fixture();
    edit(path.join(f.real, 'package.json'), (s) => JSON.stringify({ ...JSON.parse(s), description: 'x'.repeat(1024 * 1024) }));
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/package\.json.*larger than 1048576 bytes/);
  });

  it.skipIf(process.platform === 'win32')('a FIFO in place of the installed package.json is a problem, never a wait', async () => {
    const f = fixture();
    fs.rmSync(path.join(f.real, 'package.json'));
    execFileSync('mkfifo', [path.join(f.real, 'package.json')]); // test input
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/package\.json/);
  });
});

describe('file names the digest can\'t tell apart (review 1, T09)', () => {
  it('a name holding U+FFFD, which a name that isn\'t UTF-8 decodes to, is a problem', async () => {
    const f = fixture();
    write(f.root, 'node_modules/dep-a/odd�name.js', '// test input\n');
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/odd�name\.js.*isn't valid UTF-8/);
  });

  it.runIf(process.platform === 'linux')('two raw names that decode to the same text are a problem, never one digest twice', async () => {
    const f = fixture();
    const dir = path.join(f.root, 'node_modules', 'dep-a');
    fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}/x`), Buffer.from([0xff])]), 'one (test input)\n');
    fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}/x`), Buffer.from([0xfe])]), 'two (test input)\n');
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/isn't valid UTF-8/);
  });
});

describe('executables by their real path, and the resolver contract (review 1, T04)', () => {
  it.skipIf(process.platform === 'win32')('a link retargeted at an identical executable elsewhere turns it untrusted', async () => {
    const f = fixture();
    const dir = fs.realpathSync.native(tempDir('izzy-ds-trust-exe-'));
    fs.writeFileSync(path.join(dir, 'tool-1'), '#!/bin/sh\n# test input\n');
    fs.writeFileSync(path.join(dir, 'tool-2'), '#!/bin/sh\n# test input\n');
    fs.symlinkSync(path.join(dir, 'tool-1'), path.join(dir, 'tool'));
    trustExecutables.push(async () => [{ path: path.join(dir, 'tool') }]);
    await trusted(f);
    fs.rmSync(path.join(dir, 'tool'));
    fs.symlinkSync(path.join(dir, 'tool-2'), path.join(dir, 'tool'));
    const s = await verifyTrust(f.root, f.env);
    expect(s.trusted).toBe(false);
    expect(s.reasons.join('\n')).toContain(path.join(dir, 'tool'));
  });

  it('every file a resolver returns for one launch (the binary and what it reads) is in the snapshot', async () => {
    const f = fixture();
    const dir = fs.realpathSync.native(tempDir('izzy-ds-trust-exe-'));
    fs.writeFileSync(path.join(dir, 'launcher'), '#!/bin/sh\n. ./helper.sh # test input\n');
    fs.writeFileSync(path.join(dir, 'helper.sh'), 'echo helper # test input\n');
    trustExecutables.push(async () => [{ path: path.join(dir, 'launcher') }, { path: path.join(dir, 'helper.sh') }]);
    const snap = await computeTrustSnapshot(f.root);
    expect(Object.keys(snap.executables).sort()).toEqual([path.join(dir, 'helper.sh'), path.join(dir, 'launcher')]);
    expect(snap.executablePaths[path.join(dir, 'launcher')]).toBe(path.join(dir, 'launcher'));
    await recordTrust(snap, NOW, f.env);
    edit(path.join(dir, 'helper.sh'), (s) => s.replace('helper', 'changed'));
    expect((await verifyTrust(f.root, f.env)).reasons).toEqual([`${path.join(dir, 'helper.sh')} changed since it was trusted`]);
  });
});

describe('a changed kit is named before the re-trust command (review 1, T01)', () => {
  const KIT_LINE = 'The installed izzy-ds itself changed. Running trust again runs that changed copy, so first check where the change came from (the lockfile diff, or a reinstall).\n';
  const terminal = (answer: string): TrustDeps => ({ isTTY: true, prompt: async () => answer });
  const noTerminal: TrustDeps = { isTTY: false, prompt: async () => 'never (test input)' };

  it('--status says so on a line of its own, before the next step, when a dependency of the kit changed', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, 'node_modules', 'dep-a', 'index.js'), (s) => s.replace('= 1', '= 2'));
    const io = { ...fakeIO(f.root, f.env), now: () => NOW };
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(1);
    const out = io.stdout.join('');
    expect(out).toContain(KIT_LINE);
    expect(out.indexOf(KIT_LINE)).toBeLessThan(out.indexOf('next: '));
  });

  it('the screen before the question says so too when the kit\'s own files changed', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.real, 'dist', 'cli', 'index.js'), (s) => `${s}// changed (test input)\n`);
    const io = { ...fakeIO(f.root, f.env), now: () => NOW };
    expect(await trustCommand({}, io, terminal('no'))).toBe(1);
    expect(io.stdout.join('')).toContain(KIT_LINE);
  });

  it('a change of the repository\'s own config is not called a kit change', async () => {
    const f = fixture();
    await trusted(f);
    edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => s.replace('"prefix":"izzy"', '"prefix":"izz"'));
    const io = { ...fakeIO(f.root, f.env), now: () => NOW };
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(1);
    expect(io.stdout.join('')).not.toContain(KIT_LINE);
  });
});

describe('metadata decoded as the kit\'s own loaders decode it (review 2, X07)', () => {
  it('a config that starts with a BOM is refused, as loadConfig refuses it', async () => {
    const f = fixture();
    edit(path.join(f.root, '.izzy-ds', 'config.json'), (s) => `﻿${s}`);
    await expect(loadConfig(f.root)).rejects.toThrow(/not valid JSON/);
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/not valid JSON/);
  });

  it('a manifest that starts with a BOM is a problem, as loadManifest refuses it', async () => {
    const f = fixture();
    edit(path.join(f.root, '.izzy-ds', 'manifest.json'), (s) => `﻿${s}`);
    await expect(loadManifest(f.root)).rejects.toThrow(/not valid JSON/);
    await expect(computeTrustSnapshot(f.root)).rejects.toThrow(/not valid JSON/);
  });
});

// The grouped lines (coordinator's ruling on the Android registration): a folder of more than 10 files is one line in the
// prompt (its path, the number of files, their size) and in --status; `--all` prints every file; what a launch starts
// stays on its own line; the record is the same with or without --all. The JDK-shaped folder is a test input.
describe('izzy-ds trust: grouped lines and --all', () => {
  const ioFor = (f: Fixture) => ({ ...fakeIO(f.root, f.env), now: () => NOW });
  const terminal = (answer: string, asked: string[] = []): TrustDeps => ({ isTTY: true, prompt: async (q) => (asked.push(q), answer) });
  const noTerminal: TrustDeps = { isTTY: false, prompt: async () => 'never (test input)' };
  const printed = (f: Fixture) => printedCli(f.root, '.', undefined, f.root);
  // test input: a JDK-shaped folder of 30 files, 100 bytes each: release, bin/java (what the launch starts), lib/ and legal/
  function jdk(): { home: string; files: string[]; java: string } {
    const home = fs.realpathSync.native(tempDir('izzy-ds-trust-jdk-'));
    const rels = ['release', 'bin/java', ...Array.from({ length: 14 }, (_, i) => `lib/part-${String(i).padStart(2, '0')}.so`), ...Array.from({ length: 14 }, (_, i) => `legal/n-${String(i).padStart(2, '0')}.md`)];
    for (const rel of rels) write(home, rel, `${'x'.repeat(99)}\n`);
    return { home, files: rels.map((r) => path.join(home, ...r.split('/'))), java: path.join(home, 'bin', 'java') };
  }
  const withJdk = (j: ReturnType<typeof jdk>) =>
    trustExecutables.push(async () => j.files.map((p): TrustedExecutable => (p === j.java ? { path: p, starts: true } : { path: p })));

  it('the prompt shows a folder of more than 10 files as its path, count and size, keeps what a launch starts apart, and names --all before it asks', async () => {
    const f = fixture();
    const j = jdk();
    withJdk(j);
    const io = ioFor(f);
    const asked: string[] = [];
    expect(await trustCommand({}, io, terminal('no', asked))).toBe(1);
    const lines = io.stdout.join('').split('\n');
    expect(lines).toContain(`  ${j.home}${path.sep} 29 files, 2.8 KiB`);
    expect(lines).toContain(`  ${j.java} ${sha(`${'x'.repeat(99)}\n`)}`);
    expect(lines.some((l) => l.includes(`${j.home}${path.sep}lib${path.sep}`))).toBe(false);
    expect(lines.filter((l) => l !== '').at(-1)).toBe(`a folder of more than 10 files is one line; ${await printed(f)} trust --all lists every file`);
    expect(asked).toEqual(['Type trust to trust this repo: ']);
  });

  it('--all lists every file and no grouped line, and records the same record as without it', async () => {
    const f = fixture();
    const j = jdk();
    withJdk(j);
    const all = ioFor(f);
    expect(await trustCommand({ all: true }, all, terminal('trust'))).toBe(0);
    const out = all.stdout.join('');
    for (const p of j.files) expect(out).toContain(`  ${p} sha256:`);
    expect(out).not.toContain('29 files');
    expect(out).not.toContain('--all');
    const withAll = fs.readFileSync(trustFilePath(f.env));
    expect(await trustCommand({ revoke: true }, ioFor(f), noTerminal)).toBe(0);
    expect(await trustCommand({}, ioFor(f), terminal('trust'))).toBe(0);
    expect(fs.readFileSync(trustFilePath(f.env))).toEqual(withAll);
  });

  it('--status groups what differs and names --status --all; --status --all lists each', async () => {
    const f = fixture();
    const j = jdk();
    withJdk(j);
    await trusted(f);
    trustExecutables.length = 0; // the config no longer names the JDK (javaHome removed): no resolver names its files
    const io = ioFor(f);
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(1);
    expect(io.stdout.join('')).toBe(
      `izzy-ds trust: ${f.root} is not trusted:\n` +
        `  30 files under ${j.home}${path.sep} are no longer there since it was trusted\n` +
        `a folder of more than 10 of one kind is one line; ${await printed(f)} trust --status --all lists each\n` +
        `next: ask the developer to run ${await printed(f)} trust in a terminal\n`,
    );
    const all = ioFor(f);
    expect(await trustCommand({ status: true, all: true }, all, noTerminal)).toBe(1);
    const lines = all.stdout.join('').split('\n').filter((l) => l.endsWith('is no longer there since it was trusted'));
    expect(lines).toHaveLength(30);
  });

  it('--status keeps a path a launch starts now on its own line', async () => {
    const f = fixture();
    const j = jdk();
    withJdk(j);
    await trusted(f);
    for (const p of j.files) fs.writeFileSync(p, 'test input: changed\n');
    const io = ioFor(f);
    expect(await trustCommand({ status: true }, io, noTerminal)).toBe(1);
    const out = io.stdout.join('');
    expect(out).toContain(`  29 files under ${j.home}${path.sep} changed since it was trusted\n`);
    expect(out).toContain(`  ${j.java} changed since it was trusted\n`);
  });

  // review 2 S1: the size is what the snapshot hashed, so a link counts its target's bytes; a size not read is said
  it("a grouped folder's size follows a link to a file inside it, as the snapshot does", async () => {
    const f = fixture();
    const j = jdk();
    const link = j.files.find((p) => p.endsWith('part-00.so'))!;
    fs.rmSync(link);
    fs.symlinkSync(path.join('..', 'release'), link); // test input: lib/part-00.so -> ../release (100 bytes)
    withJdk(j);
    const io = ioFor(f);
    expect(await trustCommand({}, io, terminal('no'))).toBe(1);
    expect(io.stdout.join('').split('\n')).toContain(`  ${j.home}${path.sep} 29 files, 2.8 KiB`);
  });

  it('a size that cannot be read is said, not counted as 0', async () => {
    const j = jdk();
    const gone = path.join(j.home, 'lib', 'removed-after-the-snapshot.so'); // test input: not there
    expect(await groupSizeText(j.files.slice(0, 3))).toBe('300 B');
    expect(await groupSizeText([...j.files.slice(0, 3), gone])).toBe("300 B, and 1 file's size can't be read");
    expect(await groupSizeText([gone, `${gone}.2`])).toBe("0 B, and 2 files' sizes can't be read");
  });

  // review 2 S3: nothing was recorded, and a first attempt has no record a second run could compare with, so every
  // difference found after the answer is printed, none grouped, and no --all hint
  it('what changed while the developer answered is printed in full, never grouped', async () => {
    const f = fixture();
    const j = jdk();
    withJdk(j);
    const io = ioFor(f);
    const answering: TrustDeps = {
      isTTY: true,
      prompt: async () => {
        for (const p of j.files) fs.writeFileSync(p, 'test input: changed while answering\n');
        return 'trust';
      },
    };
    expect(await trustCommand({}, io, answering)).toBe(1);
    const err = io.stderr.join('');
    expect(err.startsWith('izzy-ds trust: the repository changed while you answered, so nothing was recorded; run it again to see the change:\n')).toBe(true);
    for (const p of j.files) expect(err).toContain(`  ${p} changed since it was trusted\n`);
    expect(err).not.toContain('files under');
    expect(err).not.toContain('--all');
    expect(fs.existsSync(trustFilePath(f.env))).toBe(false);
  });

  it('--all with --revoke is a usage error', async () => {
    const f = fixture();
    const io = ioFor(f);
    expect(await trustCommand({ all: true, revoke: true }, io, noTerminal)).toBe(2);
    expect(io.stderr.join('')).toBe("izzy-ds trust: --all and --revoke can't be used together\n");
  });
});

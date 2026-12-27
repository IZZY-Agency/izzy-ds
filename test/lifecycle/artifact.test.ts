// Every repo, token, spec, product text, commit id and pin in this suite is a test input: the fixture under
// test/fixtures/tokens/basic (prefix fx), the specs under test/fixtures/specs, the two stub generators below and the
// strings written into the temp repos. None is real.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkFreshness } from '../../src/build/freshness.js';
import { runBuild } from '../../src/build/run-build.js';
import { buildCommand } from '../../src/cli/commands/build.js';
import { generators } from '../../src/build/generators.js';
import { coreChecks } from '../../src/check/core-checks.js';
import { loadConfig, parseConfig, type Config } from '../../src/core/config.js';
import { loadCompat } from '../../src/core/compat.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import type { CoreCheckContext, GeneratedFile, Generator } from '../../src/core/seams.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import {
  ALLOWED_EXTENSIONS,
  ARTIFACT_PATH,
  ArtifactError,
  homeArtifactCheck,
  homeArtifactGenerator,
  isAllowedArtifactPath,
  parseArtifact,
  type HomeArtifact,
} from '../../src/lifecycle/home/artifact.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, initRepo, isolateGit } from '../support/git.js';

const stubA: Generator = { name: 'stub-a', generate: async () => [{ path: 'tokens-dist/stub-a.json', contents: '{"a":1}\n' }] };
const stubB: Generator = { name: 'stub-b', generate: async () => [{ path: 'tokens-dist/stub-b.css', contents: ':root{--b:1}\n' }] };

let root: string;
let config: Config;
const extra: Generator[] = [];
const dirs: string[] = [];

beforeEach(async () => {
  isolateGit(); // no GIT_* variable of a hook, no global config: the same on every machine
  root = await copyFixture('basic');
  dirs.push(root);
  config = await loadConfig(root);
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
  fs.cpSync(path.resolve('test/fixtures/specs'), path.join(root, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product (test input)\n');
  generators.push(stubA, stubB);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const g of [stubA, stubB, ...extra]) {
    const i = generators.indexOf(g);
    if (i !== -1) generators.splice(i, 1);
  }
  extra.length = 0;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const textOf = (f: GeneratedFile) => (typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('utf8'));
async function generate(cfg: Config = config, at: string = root): Promise<HomeArtifact> {
  const out = await homeArtifactGenerator.generate(at, cfg);
  expect(out.map((f) => f.path)).toEqual([ARTIFACT_PATH]);
  return parseArtifact(textOf(out[0]!));
}

describe('isAllowedArtifactPath', () => {
  it('allows data paths, the one dot-path and nothing else', () => {
    expect(ALLOWED_EXTENSIONS).toEqual(['.json', '.md', '.css', '.swift', '.kt', '.xml']);
    expect(isAllowedArtifactPath('tokens-dist/registry.json')).toBe(true);
    expect(isAllowedArtifactPath('.impeccable/design.json')).toBe(true);
    expect(isAllowedArtifactPath('tokens-dist/android/tokens.kt')).toBe(true);
    for (const bad of ['../x.json', 'tokens-dist/x.sh', 'tokens-dist/.hidden.json', 'tokens-dist\\a.json', 'tokens-dist//a.json', '.impeccable/other.json', '.hidden/x.json', 'tokens-dist/a\u0001.json', '/abs.json', 'tokens-dist/noext', 'tokens-dist/x.JSON']) {
      expect(isAllowedArtifactPath(bad), bad).toBe(false);
    }
  });
});

describe('homeArtifactGenerator', () => {
  it('is named home-artifact and returns nothing for a consumer', async () => {
    expect(homeArtifactGenerator.name).toBe('home-artifact');
    expect(await homeArtifactGenerator.generate(root, { ...config, role: 'consumer', outputs: [] })).toEqual([]);
  });

  it('lists the stubs, the token sources, specs and PRODUCT.md, sorted, without itself', async () => {
    const artifact = await generate();
    const source = await loadTokenSource(root);
    const keys = Object.keys(artifact.files);
    expect(keys).toEqual([...keys].sort(byCodePoint));
    expect(keys).toEqual(expect.arrayContaining(['tokens-dist/stub-a.json', 'tokens-dist/stub-b.css', 'tokens-dist/registry.json', 'DESIGN.md', '.impeccable/design.json', 'specs/index.md', 'specs/components/button.md', 'PRODUCT.md', ...source.files]));
    expect(keys).not.toContain(ARTIFACT_PATH);
    expect(artifact.generators).toEqual(expect.arrayContaining(['stub-a', 'stub-b']));
    expect(artifact.generators).not.toContain('home-artifact');
    expect(artifact.generators).not.toContain('codeowners');
    expect(artifact.version).toBe(1);
    expect(artifact.kit).toBe(kitVersion());
    expect(artifact.tools).toEqual({ 'style-dictionary': (await loadCompat()).tools['style-dictionary'] });
    expect(artifact.files['tokens-dist/stub-a.json']).toBe(sha256('{"a":1}\n'));
    expect(artifact.files['PRODUCT.md']).toBe(sha256('# Product (test input)\n'));
    expect(artifact.inputsDigest).toBe(sha256(prettyJson(artifact.files)));
  });

  it('is byte-identical across two runs', async () => {
    const a = await homeArtifactGenerator.generate(root, config);
    const b = await homeArtifactGenerator.generate(root, config);
    expect(textOf(a[0]!)).toBe(textOf(b[0]!));
    expect(textOf(a[0]!)).toBe(prettyJson(JSON.parse(textOf(a[0]!))));
  });

  it('uses the generated outputs in memory, never what is on disk', async () => {
    fs.mkdirSync(path.join(root, 'tokens-dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tokens-dist/stub-a.json'), 'stale on disk\n');
    fs.writeFileSync(path.join(root, 'specs/index.md'), 'stale index\n');
    const artifact = await generate();
    expect(artifact.files['tokens-dist/stub-a.json']).toBe(sha256('{"a":1}\n'));
    expect(artifact.files['specs/index.md']).not.toBe(sha256('stale index\n'));
  });

  it('refuses an output that is not data, naming the generator and the path', async () => {
    const bad: Generator = { name: 'bad-gen', generate: async () => [{ path: 'tokens-dist/run.js', contents: 'x\n' }] };
    generators.push(bad);
    extra.push(bad);
    const err = await homeArtifactGenerator.generate(root, config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect((err as ArtifactError).path).toBe('tokens-dist/run.js');
    expect((err as ArtifactError).message).toContain('bad-gen');
    expect((err as ArtifactError).message).toContain('tokens-dist/run.js');
  });

  it('keeps the committed sourceCommit when the files are equal, otherwise uses HEAD, or null outside git', async () => {
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root)); // an enclosing repository can't be found
    const first = await generate();
    expect(first.sourceCommit).toBeNull(); // the temp folder is no git repository
    const kept = { ...first, sourceCommit: 'a'.repeat(40) };
    fs.mkdirSync(path.join(root, 'tokens-dist'), { recursive: true });
    fs.writeFileSync(path.join(root, ARTIFACT_PATH), prettyJson(kept));
    expect((await generate()).sourceCommit).toBe('a'.repeat(40));
    // the files change: the old commit no longer describes them
    fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product changed (test input)\n');
    expect((await generate()).sourceCommit).toBeNull();
  });

  it('records git rev-parse HEAD when the files changed inside a repository', async () => {
    fs.rmSync(path.join(root, ARTIFACT_PATH), { force: true });
    initRepo(root);
    const head = git(root, 'rev-parse', 'HEAD').trim();
    expect((await generate()).sourceCommit).toBe(head);
  });

  // review P3: a SHA-256 repository names a 64-hex commit; that is a commit too, not "no git"
  it('records the 64-hex HEAD of a SHA-256 repository', async () => {
    fs.rmSync(path.join(root, ARTIFACT_PATH), { force: true });
    try {
      git(root, 'init', '-q', '-b', 'main', '--object-format=sha256');
    } catch {
      return; // this git can't make a SHA-256 repository
    }
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');
    const head = git(root, 'rev-parse', 'HEAD').trim();
    expect(head).toMatch(/^[0-9a-f]{64}$/);
    expect((await generate()).sourceCommit).toBe(head);
  });

  it('is rejected by parseArtifact when malformed', async () => {
    const artifact = await generate();
    expect(() => parseArtifact('not json')).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, version: 2 }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { ...artifact.files, 'tokens-dist/x.sh': sha256('x') } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { ...artifact.files, [ARTIFACT_PATH]: sha256('x') } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { 'tokens-dist/a.json': 'sha256:zz' } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, extra: 1 }))).toThrow(ArtifactError);
    expect(() => parseArtifact('{"__proto__":{},"version":1}')).toThrow(ArtifactError);
  });

  // review P3: each refusal is tested from an otherwise valid artifact, so removing it breaks a test
  it('refuses an inputsDigest that is not the digest of the files', async () => {
    const artifact = await generate();
    expect(() => parseArtifact(JSON.stringify({ ...artifact, inputsDigest: sha256('x') }))).toThrow(/inputsDigest/);
  });

  it('refuses a forbidden key inside files or tools in an otherwise valid artifact', async () => {
    const text = prettyJson(await generate());
    expect(() => parseArtifact(text)).not.toThrow();
    for (const member of ['files', 'tools']) {
      const poisoned = text.replace(`"${member}": {`, `"${member}": {\n  "__proto__": {},`);
      expect(poisoned).not.toBe(text);
      expect(() => parseArtifact(poisoned), member).toThrow(/forbidden key|not readable/);
    }
  });

  it('refuses a repeated key in an otherwise valid artifact', async () => {
    const text = prettyJson(await generate());
    const repeated = text.replace('"kit":', '"kit": "other",\n  "kit":');
    expect(repeated).not.toBe(text);
    expect(() => parseArtifact(repeated)).toThrow(ArtifactError);
  });

  it('in a home repo, leaves out a generator whose roles include consumer (the consumer rebuilds it)', async () => {
    const built: Generator = { name: 'consumer-built', roles: ['home', 'consumer'], generate: async () => [{ path: '.i18n/en-XA.json', contents: '{}\n' }] };
    generators.push(built);
    extra.push(built);
    const artifact = await generate({ ...config, role: 'home' });
    expect(Object.keys(artifact.files).some((p) => p.includes('en-XA'))).toBe(false);
    expect(artifact.generators).not.toContain('consumer-built');
    expect(artifact.generators).toEqual(expect.arrayContaining(['stub-a', 'stub-b']));
  });

  it('leaves a consumer-built generator out in a both repo too (never a dot path refusal)', async () => {
    const built: Generator = { name: 'consumer-built', roles: ['home', 'consumer'], generate: async () => [{ path: 'tokens-dist/consumer-built.json', contents: '{}\n' }] };
    generators.push(built);
    extra.push(built);
    const artifact = await generate();
    expect(artifact.files['tokens-dist/consumer-built.json']).toBeUndefined();
  });

  // review P1: the registry on disk lists the orphans the build kept; the artifact hashes those bytes
  it('hashes tokens-dist/registry.json as runBuild writes it, with an unowned orphan listed', async () => {
    await runBuild(root, config, generators);
    const registryPath = path.join(root, 'tokens-dist/registry.json');
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as { generated: { web: string[] } };
    registry.generated.web.push('tokens-dist/css/legacy.css');
    fs.writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
    fs.mkdirSync(path.join(root, 'tokens-dist/css'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tokens-dist/css/legacy.css'), '/* test input: no kit marker */\n');
    const result = await runBuild(root, config, generators);
    expect(result.unowned).toEqual(['tokens-dist/css/legacy.css']);
    const onDisk = fs.readFileSync(registryPath);
    expect((JSON.parse(onDisk.toString('utf8')) as { orphans?: string[] }).orphans).toEqual(['tokens-dist/css/legacy.css']);
    const artifact = parseArtifact(fs.readFileSync(path.join(root, ARTIFACT_PATH), 'utf8'));
    expect(artifact.files['tokens-dist/registry.json']).toBe(sha256(onDisk));
    const fresh = (await checkFreshness(root, config, generators)).filter((u) => u.unit.endsWith('tokens-dist/registry.json') || u.unit.endsWith('tokens-dist/artifact.json'));
    expect(fresh.map((u) => u.outcome)).toEqual(fresh.map(() => 'pass'));
    expect(fresh).not.toHaveLength(0);
  });

  // review P2: inputs read from disk are regular, non-executable files at plain paths
  describe.skipIf(process.platform === 'win32')('disk inputs', () => {
    const refused = async (rel: string, why: RegExp) => {
      const err = await homeArtifactGenerator.generate(root, config).catch((e: unknown) => e);
      expect(err, rel).toBeInstanceOf(ArtifactError);
      expect((err as ArtifactError).path).toBe(rel);
      expect((err as ArtifactError).message).toContain(rel);
      expect((err as ArtifactError).message).toMatch(why);
    };

    it('refuses a symlinked PRODUCT.md', async () => {
      fs.writeFileSync(path.join(root, 'real-product.md'), '# Product (test input)\n');
      fs.rmSync(path.join(root, 'PRODUCT.md'));
      fs.symlinkSync('real-product.md', path.join(root, 'PRODUCT.md'));
      await refused('PRODUCT.md', /symlink/);
    });

    it('refuses a symlinked token file', async () => {
      const source = await loadTokenSource(root);
      const rel = source.files.find((f) => f !== 'tokens/izzy-ds.resolver.json' && f.endsWith('.json'))!;
      // the link stays inside the tokens folder, where the loader itself accepts it
      fs.copyFileSync(path.join(root, rel), path.join(root, `${rel}.copy`));
      fs.rmSync(path.join(root, rel));
      fs.symlinkSync(`${path.basename(rel)}.copy`, path.join(root, rel));
      await refused(rel, /symlink/);
    });

    it('refuses a symlinked spec, never leaving it silently out', async () => {
      fs.writeFileSync(path.join(root, 'real-spec.md'), '# spec (test input)\n');
      fs.symlinkSync('../real-spec.md', path.join(root, 'specs/linked.md'));
      await refused('specs/linked.md', /symlink/);
    });

    // issue #121: a release that leaves a spec out in silence is not the design system it says it is
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('refuses a specs folder that cannot be listed when the generator is run alone', async () => {
      fs.chmodSync(path.join(root, 'specs/components'), 0o000);
      try {
        await refused('specs/components', /^specs\/components can't be listed \(EACCES\), and a home artifact carries every spec; make the folder readable .*, then build again$/);
      } finally {
        fs.chmodSync(path.join(root, 'specs/components'), 0o755);
      }
    });

    // through the public build, whose first generator (the spec index) reads the specs before the artifact's does (review 1 of #260)
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('refuses a build whose specs folder cannot be listed or entered, saying what to do', async () => {
      for (const [mode, what] of [[0o000, 'listed'], [0o600, 'entered']] as const) {
        fs.mkdirSync(path.join(root, 'specs/components/more'), { recursive: true });
        fs.chmodSync(path.join(root, 'specs/components'), mode);
        try {
          const err: string[] = [];
          expect(await buildCommand({ root, out: () => {}, err: (s) => void err.push(s) })).toBe(2);
          expect(err).toEqual([
            `izzy-ds build: specs/components can't be ${what} (EACCES), and a home artifact carries every spec; make the folder readable (run chmod u+rx specs/components from the repository root), then build again\n`,
          ]);
        } finally {
          fs.chmodSync(path.join(root, 'specs/components'), 0o755);
        }
      }
    });

    it('refuses a spec whose name no path can hold, never leaving it silently out', async () => {
      fs.writeFileSync(path.join(root, 'specs/components/o\\dd.md'), '# spec (test input)\n');
      const err = await homeArtifactGenerator.generate(root, config).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ArtifactError);
      expect((err as ArtifactError).message).toBe('"specs/components/o\\\\dd.md" has a backslash in its name, and a home artifact carries every spec; rename it, then build again');
    });

    // review 1 of #260: the list is taken after the check for links, so what that check saw is what the artifact holds
    it('lists a spec saved while the other generators run', async () => {
      const rel = 'specs/archive/late.md';
      const saves: Generator = {
        name: 'saves',
        generate: async () => {
          fs.mkdirSync(path.join(root, 'specs/archive'), { recursive: true });
          fs.writeFileSync(path.join(root, rel), '# spec (test input)\n');
          return [];
        },
      };
      generators.push(saves);
      extra.push(saves);
      const out = await homeArtifactGenerator.generate(root, config);
      const made = out.find((f) => f.path === ARTIFACT_PATH)!;
      expect(Object.keys((JSON.parse(made.contents as string) as { files: Record<string, string> }).files)).toContain(rel);
    });

    it('refuses a symlinked specs folder', async () => {
      fs.renameSync(path.join(root, 'specs'), path.join(root, 'real-specs'));
      fs.symlinkSync('real-specs', path.join(root, 'specs'));
      await refused('specs', /symlink/);
    });

    it('refuses a spec, a PRODUCT.md and a token file with an executable bit git would record', async () => {
      initRepo(root);
      git(root, 'config', 'core.fileMode', 'true');
      fs.chmodSync(path.join(root, 'specs/components/button.md'), 0o755);
      await refused('specs/components/button.md', /executable/);
      fs.chmodSync(path.join(root, 'specs/components/button.md'), 0o644);
      fs.chmodSync(path.join(root, 'PRODUCT.md'), 0o744);
      await refused('PRODUCT.md', /executable/);
      fs.chmodSync(path.join(root, 'PRODUCT.md'), 0o644);
      const rel = (await loadTokenSource(root)).files[0]!;
      fs.chmodSync(path.join(root, rel), 0o700);
      await refused(rel, /executable/);
    });
  });

  // review P3: two paths a macOS or Windows consumer would hold as one
  it('refuses two paths that differ only by case, naming both', async () => {
    const clash: Generator = { name: 'clash', generate: async () => [{ path: 'Product.md', contents: 'x\n' }] };
    generators.push(clash);
    extra.push(clash);
    const err = await homeArtifactGenerator.generate(root, config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect((err as ArtifactError).message).toContain('Product.md');
    expect((err as ArtifactError).message).toContain('PRODUCT.md');
  });
});

// A consumer: the home's files mirrored under HOME_DIR, the artifact pinned by config.home.digest, and the root copies.
describe('homeArtifactCheck', () => {
  let consumer: string;
  let consumerConfig: Config;
  let artifactText: string;
  let listed: string[];

  const ctxOf = (cfg: Config = consumerConfig, at: string = consumer): CoreCheckContext => ({ root: at, config: cfg, registry: null, specs: [], tier: 'pr', scope: { all: true } });
  const pin = (digest: string) =>
    parseConfig(
      JSON.stringify({
        version: 1,
        role: 'consumer',
        prefix: 'fx',
        sourceLocale: 'en',
        locales: ['en'],
        a11yLevel: 'AA',
        core: { level: 'strict' },
        home: { url: 'https://example.invalid/home.git', ref: 'main', commit: 'b'.repeat(40), digest },
      }),
    );
  const at = (rel: string) => path.join(consumer, rel);

  beforeEach(async () => {
    await runBuild(root, config, generators);
    artifactText = fs.readFileSync(path.join(root, ARTIFACT_PATH), 'utf8');
    const artifact = parseArtifact(artifactText);
    listed = Object.keys(artifact.files);
    consumer = tempDir('izzy-consumer-');
    dirs.push(consumer);
    for (const rel of [...listed, ARTIFACT_PATH]) {
      fs.mkdirSync(path.dirname(at(`${HOME_DIR}/${rel}`)), { recursive: true });
      fs.copyFileSync(path.join(root, rel), at(`${HOME_DIR}/${rel}`));
    }
    for (const rel of ['PRODUCT.md', 'DESIGN.md', '.impeccable/design.json']) {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.copyFileSync(path.join(root, rel), at(rel));
    }
    consumerConfig = pin(sha256(artifactText));
  });

  it('is the freshness check named home-artifact, registered once', () => {
    expect(homeArtifactCheck.name).toBe('home-artifact');
    expect(homeArtifactCheck.stage).toBe('freshness');
    expect(coreChecks).toContain(homeArtifactCheck);
    expect(generators).toContain(homeArtifactGenerator);
  });

  it('returns nothing for a home or both repo', async () => {
    expect(await homeArtifactCheck.run(ctxOf(config, root))).toEqual([]);
    expect(await homeArtifactCheck.run(ctxOf({ ...config, role: 'home' }, root))).toEqual([]);
  });

  // review P2: a link on the way to a listed file is never a pass (sync can't restore it: writeFileSafe refuses a link)
  describe.skipIf(process.platform === 'win32')('links in the mirror', () => {
    it('errors for a listed file that is a symlink to a file with the same bytes', async () => {
      fs.copyFileSync(at(`${HOME_DIR}/tokens-dist/stub-a.json`), at('same-bytes.json'));
      fs.rmSync(at(`${HOME_DIR}/tokens-dist/stub-a.json`));
      fs.symlinkSync('../../../same-bytes.json', at(`${HOME_DIR}/tokens-dist/stub-a.json`));
      await failing(`${HOME_DIR}/tokens-dist/stub-a.json`);
    });

    it('errors for a root DESIGN.md that is a symlink to the mirrored one', async () => {
      fs.rmSync(at('DESIGN.md'));
      fs.symlinkSync(`${HOME_DIR}/DESIGN.md`, at('DESIGN.md'));
      await failing('DESIGN.md');
    });

    it('errors for a root sidecar reached through a symlinked .impeccable folder', async () => {
      fs.renameSync(at('.impeccable'), at('real-impeccable'));
      fs.symlinkSync('real-impeccable', at('.impeccable'));
      await failing('.impeccable/design.json');
    });

    it('errors for a home folder that is a symlink to a copy of the same files', async () => {
      fs.renameSync(at(HOME_DIR), at('.izzy-ds-copy'));
      fs.symlinkSync('../.izzy-ds-copy', at(HOME_DIR));
      expect((await failing(HOME_DIR)).detail).toMatch(/^\.izzy-ds\/home is a symlink/); // the link itself is named
    });

    it('errors for a folder inside the home that is a symlink', async () => {
      fs.renameSync(at(`${HOME_DIR}/tokens-dist`), at('dist-copy'));
      fs.symlinkSync('../../dist-copy', at(`${HOME_DIR}/tokens-dist`));
      expect((await failing(`${HOME_DIR}/tokens-dist`)).detail).toMatch(/^\.izzy-ds\/home\/tokens-dist is a symlink/);
    });

    it('errors for a mirrored artifact that is a symlink to a file with the same bytes', async () => {
      fs.copyFileSync(at(`${HOME_DIR}/${ARTIFACT_PATH}`), at('artifact-copy.json'));
      fs.rmSync(at(`${HOME_DIR}/${ARTIFACT_PATH}`));
      fs.symlinkSync('../../../artifact-copy.json', at(`${HOME_DIR}/${ARTIFACT_PATH}`));
      await failing(`${HOME_DIR}/${ARTIFACT_PATH}`);
    });
  });

  // review P3: the unit keeps its name when the folder can't be listed
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports an unreadable folder under the one unit name', async () => {
    fs.mkdirSync(at(`${HOME_DIR}/locked`));
    fs.chmodSync(at(`${HOME_DIR}/locked`), 0o000);
    try {
      const units = await homeArtifactCheck.run(ctxOf());
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ unit: 'core:freshness:home-artifact', outcome: 'error' });
    } finally {
      fs.chmodSync(at(`${HOME_DIR}/locked`), 0o755);
    }
  });

  it('passes for a healthy mirror', async () => {
    const units = await homeArtifactCheck.run(ctxOf());
    expect(units).toEqual([{ unit: 'core:freshness:home-artifact', scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] }]);
  });

  const failing = async (expected: string) => {
    const units = await homeArtifactCheck.run(ctxOf());
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:freshness:home-artifact', outcome: 'error' });
    expect(units[0]!.detail).toContain(expected);
    return units[0]!;
  };

  it('errors after one byte of a listed file changes', async () => {
    fs.appendFileSync(at(`${HOME_DIR}/tokens-dist/stub-a.json`), ' ');
    await failing(`${HOME_DIR}/tokens-dist/stub-a.json`);
  });

  it('errors for a listed file that is missing', async () => {
    fs.rmSync(at(`${HOME_DIR}/tokens-dist/stub-b.css`));
    await failing(`${HOME_DIR}/tokens-dist/stub-b.css`);
  });

  it('errors for a file the artifact does not list', async () => {
    fs.writeFileSync(at(`${HOME_DIR}/tokens-dist/extra.json`), '{}\n');
    await failing(`${HOME_DIR}/tokens-dist/extra.json`);
  });

  it('errors for an unlisted dot-file and for a symlink in the home folder', async () => {
    fs.mkdirSync(at(`${HOME_DIR}/.hidden`), { recursive: true });
    fs.writeFileSync(at(`${HOME_DIR}/.hidden/x.json`), '{}\n');
    await failing(`${HOME_DIR}/.hidden/x.json`);
    fs.rmSync(at(`${HOME_DIR}/.hidden`), { recursive: true });
    if (process.platform !== 'win32') {
      fs.symlinkSync('PRODUCT.md', at(`${HOME_DIR}/link.md`));
      await failing(`${HOME_DIR}/link.md`);
    }
  });

  it('errors after the pinned digest changes', async () => {
    consumerConfig = pin(`sha256:${'0'.repeat(64)}`);
    await failing(`${HOME_DIR}/${ARTIFACT_PATH}`);
  });

  it('errors after one byte of the mirrored artifact changes', async () => {
    fs.appendFileSync(at(`${HOME_DIR}/${ARTIFACT_PATH}`), ' ');
    await failing(`${HOME_DIR}/${ARTIFACT_PATH}`);
  });

  it('errors when the mirrored artifact is missing', async () => {
    fs.rmSync(at(`${HOME_DIR}/${ARTIFACT_PATH}`));
    await failing(`${HOME_DIR}/${ARTIFACT_PATH}`);
  });

  it('errors after the root DESIGN.md copy is edited, or a root copy is missing', async () => {
    fs.appendFileSync(at('DESIGN.md'), 'hand edit\n');
    await failing('DESIGN.md');
    fs.writeFileSync(at('DESIGN.md'), fs.readFileSync(path.join(root, 'DESIGN.md')));
    fs.rmSync(at('.impeccable/design.json'));
    await failing('.impeccable/design.json');
  });

  it('names at most 20 paths', async () => {
    for (let i = 0; i < 30; i++) fs.writeFileSync(at(`${HOME_DIR}/tokens-dist/extra-${String(i).padStart(2, '0')}.json`), '{}\n');
    const unit = await failing('extra-00.json');
    expect(unit.detail!.match(/extra-\d\d\.json/g)).toHaveLength(20);
  });
});

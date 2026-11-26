// Every repo, token, spec, product text, commit id and pin in this suite is a test input: the fixture under
// test/fixtures/tokens/basic (prefix fx), the specs under test/fixtures/specs, the two stub generators below and the
// strings written into the temp repos. None is real.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBuild } from '../../src/build/run-build.js';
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

const stubA: Generator = { name: 'stub-a', generate: async () => [{ path: 'dist/stub-a.json', contents: '{"a":1}\n' }] };
const stubB: Generator = { name: 'stub-b', generate: async () => [{ path: 'dist/stub-b.css', contents: ':root{--b:1}\n' }] };

let root: string;
let config: Config;
const extra: Generator[] = [];
const dirs: string[] = [];

beforeEach(async () => {
  root = await copyFixture('basic');
  dirs.push(root);
  config = await loadConfig(root);
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
  fs.cpSync(path.resolve('test/fixtures/specs'), path.join(root, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product (test input)\n');
  generators.push(stubA, stubB);
});
afterEach(() => {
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
    expect(isAllowedArtifactPath('dist/registry.json')).toBe(true);
    expect(isAllowedArtifactPath('.impeccable/design.json')).toBe(true);
    expect(isAllowedArtifactPath('dist/android/tokens.kt')).toBe(true);
    for (const bad of ['../x.json', 'dist/x.sh', 'dist/.hidden.json', 'dist\\a.json', 'dist//a.json', '.impeccable/other.json', '.hidden/x.json', 'dist/a\u0001.json', '/abs.json', 'dist/noext', 'dist/x.JSON']) {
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
    expect(keys).toEqual(expect.arrayContaining(['dist/stub-a.json', 'dist/stub-b.css', 'dist/registry.json', 'DESIGN.md', '.impeccable/design.json', 'specs/index.md', 'specs/components/button.md', 'PRODUCT.md', ...source.files]));
    expect(keys).not.toContain(ARTIFACT_PATH);
    expect(artifact.generators).toEqual(expect.arrayContaining(['stub-a', 'stub-b']));
    expect(artifact.generators).not.toContain('home-artifact');
    expect(artifact.generators).not.toContain('codeowners');
    expect(artifact.version).toBe(1);
    expect(artifact.kit).toBe(kitVersion());
    expect(artifact.tools).toEqual({ 'style-dictionary': (await loadCompat()).tools['style-dictionary'] });
    expect(artifact.files['dist/stub-a.json']).toBe(sha256('{"a":1}\n'));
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
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist/stub-a.json'), 'stale on disk\n');
    fs.writeFileSync(path.join(root, 'specs/index.md'), 'stale index\n');
    const artifact = await generate();
    expect(artifact.files['dist/stub-a.json']).toBe(sha256('{"a":1}\n'));
    expect(artifact.files['specs/index.md']).not.toBe(sha256('stale index\n'));
  });

  it('refuses an output that is not data, naming the generator and the path', async () => {
    const bad: Generator = { name: 'bad-gen', generate: async () => [{ path: 'dist/run.js', contents: 'x\n' }] };
    generators.push(bad);
    extra.push(bad);
    const err = await homeArtifactGenerator.generate(root, config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect((err as ArtifactError).path).toBe('dist/run.js');
    expect((err as ArtifactError).message).toContain('bad-gen');
    expect((err as ArtifactError).message).toContain('dist/run.js');
  });

  it('keeps the committed sourceCommit when the files are equal, otherwise uses HEAD, or null outside git', async () => {
    const first = await generate();
    expect(first.sourceCommit).toBeNull(); // the temp folder is no git repository
    const kept = { ...first, sourceCommit: 'a'.repeat(40) };
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, ARTIFACT_PATH), prettyJson(kept));
    expect((await generate()).sourceCommit).toBe('a'.repeat(40));
    // the files change: the old commit no longer describes them
    fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product changed (test input)\n');
    expect((await generate()).sourceCommit).toBeNull();
  });

  it('records git rev-parse HEAD when the files changed inside a repository', async () => {
    isolateGit();
    fs.rmSync(path.join(root, ARTIFACT_PATH), { force: true });
    initRepo(root);
    const head = git(root, 'rev-parse', 'HEAD').trim();
    expect((await generate()).sourceCommit).toBe(head);
  });

  it('is rejected by parseArtifact when malformed', async () => {
    const artifact = await generate();
    expect(() => parseArtifact('not json')).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, version: 2 }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { ...artifact.files, 'dist/x.sh': sha256('x') } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { ...artifact.files, [ARTIFACT_PATH]: sha256('x') } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, files: { 'dist/a.json': 'sha256:zz' } }))).toThrow(ArtifactError);
    expect(() => parseArtifact(JSON.stringify({ ...artifact, extra: 1 }))).toThrow(ArtifactError);
    expect(() => parseArtifact('{"__proto__":{},"version":1}')).toThrow(ArtifactError);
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
    fs.appendFileSync(at(`${HOME_DIR}/dist/stub-a.json`), ' ');
    await failing(`${HOME_DIR}/dist/stub-a.json`);
  });

  it('errors for a listed file that is missing', async () => {
    fs.rmSync(at(`${HOME_DIR}/dist/stub-b.css`));
    await failing(`${HOME_DIR}/dist/stub-b.css`);
  });

  it('errors for a file the artifact does not list', async () => {
    fs.writeFileSync(at(`${HOME_DIR}/dist/extra.json`), '{}\n');
    await failing(`${HOME_DIR}/dist/extra.json`);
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
    for (let i = 0; i < 30; i++) fs.writeFileSync(at(`${HOME_DIR}/dist/extra-${String(i).padStart(2, '0')}.json`), '{}\n');
    const unit = await failing('extra-00.json');
    expect(unit.detail!.match(/extra-\d\d\.json/g)).toHaveLength(20);
  });
});

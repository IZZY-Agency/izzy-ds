// Token documents, names, config and generator stubs in this suite are test inputs: the fixture under
// test/fixtures/tokens/basic (prefix fx, brands fixture-a and fixture-b) and the stubs below. None is a real brand.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generators } from '../../src/build/generators.js';
import { BuildError, findOrphans, runBuild } from '../../src/build/run-build.js';
import { ConfigError, loadConfig, type Config } from '../../src/core/config.js';
import { UnsafePathError } from '../../src/core/safe-fs.js';
import { NameCollisionError } from '../../src/core/names.js';
import { loadRegistry, REGISTRY_PATH } from '../../src/core/registry.js';
import type { Generator } from '../../src/core/seams.js';
import { DesignMdError } from '../../src/tokens/design-md/files.js';
import { createTokensGenerator, tokensGenerator, type TokenOutputAdapter } from '../../src/tokens/generator.js';
import { fixtureAdapter, fixtureOutput } from '../fixtures/tokens/fixture-output.js';
import { mkfifo, noFifos, releaseFifos } from '../helpers/fifo.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, initRepo, isolateGit } from '../support/git.js';

const FIXTURE_CSS = [
  'dist/fixture/fixture-a-dark.css',
  'dist/fixture/fixture-a-light.css',
  'dist/fixture/fixture-b-dark.css',
  'dist/fixture/fixture-b-light.css',
];
const EIGHT = [...FIXTURE_CSS, 'dist/css/aliases.css', 'dist/registry.json', 'DESIGN.md', '.impeccable/design.json'];

const roots: string[] = [];
async function copy(): Promise<string> {
  const root = await copyFixture('basic');
  roots.push(root);
  return root;
}
afterEach(() => {
  vi.restoreAllMocks();
  releaseFifos();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

let root: string;
let config: Config;
beforeEach(async () => {
  root = await copy();
  config = await loadConfig(root);
});

const gens = (...adapters: TokenOutputAdapter[]): Generator[] => [createTokensGenerator(() => (adapters.length ? adapters : [fixtureAdapter]))];
const file = (r: string, rel: string) => path.join(r, rel);
const readJson = (r: string, rel: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file(r, rel), 'utf8'));
const writeJson = (r: string, rel: string, v: unknown) => fs.writeFileSync(file(r, rel), `${JSON.stringify(v, null, 2)}\n`);

// Every entry under `r`, recursively: directories as `<path>/`, files as `<path> <sha256>`, symlinks as `<path> -> <target>`.
function listing(r: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const name of fs.readdirSync(path.join(r, rel)).sort()) {
      const child = rel === '' ? name : `${rel}/${name}`;
      const st = fs.lstatSync(path.join(r, child));
      if (st.isSymbolicLink()) out.push(`${child} -> ${fs.readlinkSync(path.join(r, child))}`);
      else if (st.isDirectory()) {
        out.push(`${child}/`);
        walk(child);
      } else if (st.isFile()) out.push(`${child} ${createHash('sha256').update(fs.readFileSync(path.join(r, child))).digest('hex')}`);
      else out.push(`${child} (not a file: never read)`); // a FIFO would block the read
    }
  };
  walk('');
  return out;
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (e) {
    return e;
  }
  throw new Error('did not throw');
}

// A semantic colour group added to both appearance files, so it is in every permutation.
function addToAppearances(r: string, add: (doc: Record<string, any>) => void): void {
  for (const a of ['light', 'dark']) {
    const rel = `tokens/appearance/${a}.tokens.json`;
    const doc = readJson(r, rel);
    add(doc);
    writeJson(r, rel, doc);
  }
}

// Every object's keys in reverse order, recursively; arrays keep their order.
function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (typeof v !== 'object' || v === null) return v;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(v).reverse()) out[key] = reverseKeys((v as Record<string, unknown>)[key]);
  return out;
}

describe('runBuild', () => {
  it('writes every output in order', async () => {
    const result = await runBuild(root, config, gens());
    expect(result.written).toEqual(EIGHT);
    expect(result.removed).toEqual([]);
    for (const rel of EIGHT) expect(fs.existsSync(file(root, rel))).toBe(true);
    expect((await loadRegistry(root)).generated.web).toEqual(['dist/css/aliases.css', ...FIXTURE_CSS].sort());
  });

  describe('keys aliases.css on outputs, not platforms.web', () => {
    it('ships it from a tokens-only home that builds web output', async () => {
      const { written } = await runBuild(root, { ...config, role: 'home', platforms: {}, outputs: ['web'] }, gens());
      expect(written).toEqual(EIGHT);
      expect(written).toContain('dist/css/aliases.css');
    });

    it('omits it, and every platform file, without a web output', async () => {
      const { written } = await runBuild(root, { ...config, role: 'home', platforms: {}, outputs: [] }, gens());
      expect(written).toEqual(['dist/registry.json', 'DESIGN.md', '.impeccable/design.json']);
      expect((await loadRegistry(root)).generated.web).toEqual([]);
    });
  });

  // W1 Next.js run (M3): impeccable's DESIGN.md lookup stops at the nearest package.json, so from a web packageDir
  // below the root it never reaches the root DESIGN.md. The build mirrors it there, as a generated file. Ownership
  // (PR #14 Codex, P1, and its re-review): from facts a pull request can't forge, never from a committed record. A
  // mirror is written only over an absent file, the bytes it is about to write, or the home's file as committed at
  // HEAD; the build never deletes one.
  describe('the DESIGN.md mirror in a web packageDir', () => {
    const APP = () => ({ ...config, packageDir: 'app' });
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(file(root, rel)), { recursive: true });
      fs.writeFileSync(file(root, rel), text);
    };
    const editSpace3 = (value: number) => {
      const scale = file(root, 'tokens/foundation/scale.tokens.json');
      fs.writeFileSync(scale, fs.readFileSync(scale, 'utf8').replace(/"3": \{ "\$value": \{ "value": \d+, "unit": "px" \} \}/, `"3": { "$value": { "value": ${value}, "unit": "px" } }`));
    };
    const refusal = (mirror: string) =>
      `${mirror} exists and isn't izzy-ds's mirror; move what you need into ${mirror.endsWith('DESIGN.md') ? 'DESIGN.md' : '.impeccable/design.json'}, delete ${mirror}, then run izzy-ds build`;

    it('writes <packageDir>/DESIGN.md and <packageDir>/.impeccable/design.json with the root bytes, each sidecar after its DESIGN.md, and no record', async () => {
      const { written } = await runBuild(root, APP(), gens());
      expect(written).toEqual([...EIGHT.slice(0, -2), 'DESIGN.md', 'app/DESIGN.md', '.impeccable/design.json', 'app/.impeccable/design.json']);
      expect(fs.readFileSync(file(root, 'app/DESIGN.md'))).toEqual(fs.readFileSync(file(root, 'DESIGN.md')));
      // impeccable reads the sidecar beside the DESIGN.md it finds (`--no-design-system`: "local DESIGN.md / .impeccable/design.json")
      expect(fs.readFileSync(file(root, 'app/.impeccable/design.json'))).toEqual(fs.readFileSync(file(root, '.impeccable/design.json')));
      expect(fs.existsSync(file(root, '.izzy-ds/mirrors.json'))).toBe(false);
    });

    it.each(['app/DESIGN.md', 'app/.impeccable/design.json'])('refuses a pre-existing team %s, writes nothing, and leaves it byte-identical', async (team) => {
      write(team, '# The team\'s own design notes: test input\n');
      const before = listing(root);
      const err = await runBuild(root, APP(), gens()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toBe(refusal(team));
      expect(listing(root)).toEqual(before);
    });

    // Outside a git work tree there is no committed home: an existing mirror is rewritten only while it already holds
    // the bytes the build writes.
    it('outside git, writes an absent mirror and rewrites one only when it already holds the bytes', async () => {
      await runBuild(root, APP(), gens());
      await runBuild(root, APP(), gens()); // the same bytes: nothing to refuse
      editSpace3(13);
      const before = listing(root);
      const err = await runBuild(root, APP(), gens()).catch((e: unknown) => e);
      expect((err as Error).message).toBe(refusal('app/DESIGN.md'));
      expect(listing(root)).toEqual(before);
    });

    it("writes none when packageDir is '.'", async () => {
      const { written } = await runBuild(root, config, gens());
      expect(written.filter((p) => p.endsWith('DESIGN.md') || p.endsWith('design.json') || p.endsWith('mirrors.json'))).toEqual(['DESIGN.md', '.impeccable/design.json']);
    });

    it('writes none for a home with no web app of its own (no platforms.web)', async () => {
      const { written } = await runBuild(root, { ...config, role: 'home', packageDir: 'app', platforms: {}, outputs: ['web'] }, gens());
      expect(written.filter((p) => p.endsWith('DESIGN.md'))).toEqual(['DESIGN.md']);
    });

    describe('in a git work tree', () => {
      beforeEach(() => isolateGit());
      afterEach(() => vi.unstubAllEnvs());
      const commit = (r = root) => {
        git(r, 'add', '-A');
        git(r, 'commit', '-q', '--allow-empty', '-m', 'test input');
      };

      it("overwrites the mirror after a home change, while it equals the home's file as committed at HEAD", async () => {
        initRepo(root);
        await runBuild(root, APP(), gens());
        commit();
        const first = fs.readFileSync(file(root, 'app/DESIGN.md'), 'utf8');
        editSpace3(13);
        await runBuild(root, APP(), gens());
        const second = fs.readFileSync(file(root, 'app/DESIGN.md'), 'utf8');
        expect(second).not.toBe(first);
        expect(second).toBe(fs.readFileSync(file(root, 'DESIGN.md'), 'utf8'));
        expect(fs.readFileSync(file(root, 'app/.impeccable/design.json'))).toEqual(fs.readFileSync(file(root, '.impeccable/design.json')));
      });

      it('refuses a hand-edited mirror (neither the committed home nor the output), and writes nothing', async () => {
        initRepo(root);
        await runBuild(root, APP(), gens());
        commit();
        fs.appendFileSync(file(root, 'app/DESIGN.md'), '\nEdited by hand: test input.\n');
        editSpace3(13);
        const before = listing(root);
        const err = await runBuild(root, APP(), gens()).catch((e: unknown) => e);
        expect((err as Error).message).toBe(refusal('app/DESIGN.md'));
        expect(listing(root)).toEqual(before);
      });

      // PR #14 Codex re-review (P1): a pull request can edit any committed record, so a forged entry made the build
      // delete an unrelated file as an orphan, or authorised overwriting a team file. No record is read any more.
      it("never deletes a file a forged record names, and refuses a forged overwrite: Codex's repro", async () => {
        initRepo(root);
        await runBuild(root, APP(), gens());
        const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
        const team = '# The team\'s design notes: test input\n';
        write('docs/team/DESIGN.md', team);
        fs.rmSync(file(root, 'app/DESIGN.md'));
        write('app/DESIGN.md', team);
        // test input: the record a pull request could commit, naming both with their hashes
        write('.izzy-ds/mirrors.json', `${JSON.stringify({ version: 1, mirrors: { 'app/DESIGN.md': sha(team), 'docs/team/DESIGN.md': sha(team) } }, null, 2)}\n`);
        commit();
        const err = await runBuild(root, APP(), gens()).catch((e: unknown) => e);
        expect((err as Error).message).toBe(refusal('app/DESIGN.md'));
        expect(fs.readFileSync(file(root, 'app/DESIGN.md'), 'utf8')).toBe(team);
        fs.rmSync(file(root, 'app/DESIGN.md'));
        const { removed } = await runBuild(root, APP(), gens());
        expect(removed).toEqual([]);
        expect(fs.readFileSync(file(root, 'docs/team/DESIGN.md'), 'utf8')).toBe(team);
      });

      it('never deletes a mirror it no longer generates, even one identical to the home', async () => {
        initRepo(root);
        await runBuild(root, APP(), gens());
        commit();
        const { removed } = await runBuild(root, { ...config, packageDir: 'web' }, gens());
        expect(removed).toEqual([]);
        expect(fs.readFileSync(file(root, 'app/DESIGN.md'))).toEqual(fs.readFileSync(file(root, 'DESIGN.md')));
        expect(fs.existsSync(file(root, 'app/.impeccable/design.json'))).toBe(true);
      });

      it('rebuilds cleanly in a fresh clone of the committed home and mirror', async () => {
        initRepo(root);
        await runBuild(root, APP(), gens());
        commit();
        const clone = path.join(await copy(), 'clone');
        git(path.dirname(clone), 'clone', '-q', root, clone);
        const before = fs.readFileSync(file(clone, 'app/DESIGN.md'));
        await runBuild(clone, APP(), gens());
        expect(fs.readFileSync(file(clone, 'app/DESIGN.md'))).toEqual(before);
      });
    });
  });

  it('is byte-identical across runs and key orders', async () => {
    const snapshot = (r: string, paths: string[]) => paths.map((rel) => fs.readFileSync(file(r, rel)));
    const first = await runBuild(root, config, gens());
    const once = snapshot(root, first.written);
    const second = await runBuild(root, config, gens());
    const twice = snapshot(root, second.written);

    const reversed = await copy();
    const tokenFiles = (fs.readdirSync(file(reversed, 'tokens'), { recursive: true, encoding: 'utf8' }) as string[])
      .map((f) => f.split(path.sep).join('/'))
      .filter((f) => f.endsWith('.tokens.json'));
    expect(tokenFiles.length).toBe(7);
    for (const f of tokenFiles) writeJson(reversed, `tokens/${f}`, reverseKeys(readJson(reversed, `tokens/${f}`)));
    const third = await runBuild(reversed, config, gens());
    const other = snapshot(reversed, third.written);

    expect(second.written).toEqual(first.written);
    expect(third.written).toEqual(first.written);
    first.written.forEach((rel, i) => {
      expect(Buffer.compare(once[i]!, twice[i]!), rel).toBe(0);
      expect(Buffer.compare(once[i]!, other[i]!), rel).toBe(0);
    });
  });

  it('keeps DESIGN.md prose', async () => {
    fs.writeFileSync(file(root, 'DESIGN.md'), '## Overview\n\nOur prose.\n');
    await runBuild(root, config, gens());
    const text = fs.readFileSync(file(root, 'DESIGN.md'), 'utf8');
    expect(text.startsWith('---\n')).toBe(true);
    expect(text.endsWith('---\n## Overview\n\nOur prose.\n')).toBe(true);
  });

  it('keeps the sidecar components and narrative', async () => {
    fs.mkdirSync(file(root, '.impeccable'));
    writeJson(root, '.impeccable/design.json', { components: [{ name: 'Button' }], narrative: 'Ours.', zeta: 1 });
    await runBuild(root, config, gens());
    const sidecar = readJson(root, '.impeccable/design.json');
    expect(Object.keys(sidecar)).toEqual(['schemaVersion', 'title', 'extensions', 'components', 'narrative', 'zeta']);
    expect(sidecar.title).toBe('Design System: Fixture System');
    expect(sidecar.components).toEqual([{ name: 'Button' }]);
    expect(sidecar.narrative).toBe('Ours.');
  });

  it('keeps sidecar numbers JSON.parse would change', async () => {
    fs.mkdirSync(file(root, '.impeccable'));
    // test input: an asset id past 2^53 and an exponent out of double range
    const components = '[{ "assetId": 9007199254740993 }]';
    const narrative = '{ "scale": 1e400 }';
    fs.writeFileSync(file(root, '.impeccable/design.json'), `{ "components": ${components}, "narrative": ${narrative} }\n`);
    await runBuild(root, config, gens());
    const text = fs.readFileSync(file(root, '.impeccable/design.json'), 'utf8');
    expect(text).toContain(`"components": ${components}`);
    expect(text).toContain(`"narrative": ${narrative}`);
  });

  describe('refuses before writing anything', () => {
    // The tokens generator runs first in every case, so valid output exists and is still never written.
    async function refuses(run: () => Promise<unknown>): Promise<unknown> {
      const before = listing(root);
      const err = await failure(run);
      expect(listing(root)).toEqual(before);
      return err;
    }
    const stub = (name: string, rel: string): Generator => ({ name, generate: async () => [{ path: rel, contents: 'x\n' }] });

    it('a generator returning ../escape.txt', async () => {
      const err = await refuses(() => runBuild(root, config, [...gens(), stub('escaper', '../escape.txt')]));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).generator).toBe('escaper');
      expect(fs.existsSync(path.join(root, '..', 'escape.txt'))).toBe(false);
    });

    it('a generator path that leaves the repo through a symlink', async () => {
      const outside = await copy();
      fs.symlinkSync(outside, file(root, 'linked'));
      const err = await refuses(() => runBuild(root, config, [...gens(), stub('linker', 'linked/x.txt')]));
      expect(err).toBeInstanceOf(BuildError);
      expect(fs.existsSync(file(outside, 'x.txt'))).toBe(false);
    });

    it('two generators returning dist/x.txt', async () => {
      const err = await refuses(() => runBuild(root, config, [...gens(), stub('first-stub', 'dist/x.txt'), stub('second-stub', 'dist/x.txt')]));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toContain('first-stub');
      expect((err as Error).message).toContain('second-stub');
    });

    it('a generator returning one path twice', async () => {
      const twice: Generator = {
        name: 'twice',
        generate: async () => [
          { path: 'dist/x.txt', contents: 'a\n' },
          { path: 'dist/x.txt', contents: 'b\n' },
        ],
      };
      const err = await refuses(() => runBuild(root, config, [...gens(), twice]));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toContain('twice');
    });

    it('an output path src/x.css', async () => {
      const leaky: TokenOutputAdapter = {
        ...fixtureAdapter,
        tokenOutput: {
          platform: 'web',
          generate: async (set, c) => [...(await fixtureOutput.generate(set, c)), { path: 'src/x.css', contents: '' }],
        },
      };
      const err = await refuses(() => runBuild(root, config, gens(leaky)));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toContain('src/x.css');
    });

    it('an output path izzy-ds build writes itself', async () => {
      const clash: TokenOutputAdapter = {
        ...fixtureAdapter,
        tokenOutput: { platform: 'web', generate: async () => [{ path: 'dist/registry.json', contents: '{}\n' }] },
      };
      const err = await refuses(() => runBuild(root, config, gens(clash)));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toContain('dist/registry.json');
    });

    it('a DESIGN.md name collision', async () => {
      addToAppearances(root, (doc) => {
        doc.focus = {
          $type: 'color',
          $extensions: { 'agency.izzy.ds': { tier: 'semantic' } },
          text: { default: { $value: '{palette.neutral.950}' } },
        };
      });
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(NameCollisionError);
      expect((err as NameCollisionError).platform).toBe('design-md');
      expect([...(err as NameCollisionError).names].sort()).toEqual(['color.text.default', 'focus.text.default']);
    });

    it('a platform name collision', async () => {
      addToAppearances(root, (doc) => {
        doc.color['text-default'] = { $value: '{palette.neutral.950}' };
      });
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(NameCollisionError);
      expect([...(err as NameCollisionError).names].sort()).toEqual(['color.text-default', 'color.text.default']);
    });

    it("outputs: ['web', 'ios'] with no ios output registered", async () => {
      const err = await refuses(() => runBuild(root, { ...config, outputs: ['web', 'ios'] }, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toBe('no token output registered for platform ios');
    });

    it('a symlink where an output goes', async () => {
      fs.writeFileSync(file(root, 'notes.md'), 'ours\n');
      fs.symlinkSync('notes.md', file(root, 'DESIGN.md'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('DESIGN.md');
    });

    it('a directory where an output goes', async () => {
      fs.mkdirSync(file(root, 'DESIGN.md'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(UnsafePathError);
      expect((err as UnsafePathError).path).toBe('DESIGN.md');
      expect((err as Error).message).toBe('"DESIGN.md" is a directory, not a regular file');
    });

    // A FIFO's open waits for a writer, so reading one would hang the build. Each case has a short timeout.
    it.skipIf(noFifos)('a FIFO at DESIGN.md, without blocking', { timeout: 3000 }, async () => {
      mkfifo(file(root, 'DESIGN.md'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(UnsafePathError);
      expect((err as UnsafePathError).path).toBe('DESIGN.md');
      expect((err as Error).message).toBe('"DESIGN.md" is not a regular file (a FIFO, socket or device)');
    });

    it.skipIf(noFifos)('a FIFO at the sidecar, without blocking', { timeout: 3000 }, async () => {
      fs.mkdirSync(file(root, '.impeccable'));
      mkfifo(file(root, '.impeccable/design.json'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(UnsafePathError);
      expect((err as UnsafePathError).path).toBe('.impeccable/design.json');
    });

    it.skipIf(noFifos)('a FIFO at dist/registry.json, without blocking', { timeout: 3000 }, async () => {
      fs.mkdirSync(file(root, 'dist'));
      mkfifo(file(root, REGISTRY_PATH));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toBe(
        'dist/registry.json is invalid: "dist/registry.json" is not a regular file (a FIFO, socket or device); fix it or delete it',
      );
    });

    it('a file where an output directory goes', async () => {
      fs.writeFileSync(file(root, 'dist'), 'not a directory\n');
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as Error).message).toContain('dist');
    });

    it('an orphan that is a symlink', async () => {
      await runBuild(root, config, gens());
      const registry = readJson(root, REGISTRY_PATH) as { generated: { web: string[] } };
      registry.generated.web.push('dist/fixture/fixture-c-light.css');
      writeJson(root, REGISTRY_PATH, registry);
      fs.symlinkSync('fixture-a-light.css', file(root, 'dist/fixture/fixture-c-light.css'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('dist/fixture/fixture-c-light.css');
      expect((err as Error).message).toContain('remove it by hand');
    });

    // A project-owned file the registry lists through a symlinked directory: removing the "orphan" would delete it.
    const projectFile = (r: string) => {
      fs.mkdirSync(file(r, 'src'), { recursive: true });
      fs.writeFileSync(file(r, 'src/app.tsx'), 'export {};\n'); // test input: a stand-in for app source
    };
    const registryListing = (web: string[]) => ({ version: 1, prefix: 'fx', tokens: [], generated: { web, ios: [], android: [] } });

    it('an orphan under a symlinked dist (dist -> src)', async () => {
      projectFile(root);
      fs.symlinkSync('src', file(root, 'dist'));
      writeJson(root, REGISTRY_PATH, registryListing(['dist/app.tsx'])); // lands in src/registry.json
      const home = { ...config, role: 'home' as const };
      const err = await refuses(() => runBuild(root, home, [stub('stub', 'out.txt')]));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('dist/app.tsx');
      expect(fs.existsSync(file(root, 'src/app.tsx'))).toBe(true);
    });

    it('a write under a symlinked dist (dist -> src)', async () => {
      projectFile(root);
      fs.symlinkSync('src', file(root, 'dist'));
      writeJson(root, REGISTRY_PATH, registryListing(['dist/app.tsx']));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toMatch(/^dist\//);
      expect(fs.existsSync(file(root, 'src/app.tsx'))).toBe(true);
    });

    it('an orphan under a nested symlink (dist/fixture/sub -> ../../src)', async () => {
      await runBuild(root, config, gens());
      projectFile(root);
      fs.symlinkSync('../../src', file(root, 'dist/fixture/sub'));
      const registry = readJson(root, REGISTRY_PATH) as { generated: { web: string[] } };
      registry.generated.web.push('dist/fixture/sub/app.tsx');
      writeJson(root, REGISTRY_PATH, registry);
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('dist/fixture/sub/app.tsx');
      expect((err as Error).message).toContain('replace the symlink "dist/fixture/sub" with a real directory');
      expect((err as Error).message).not.toContain('remove it by hand');
      expect(fs.existsSync(file(root, 'src/app.tsx'))).toBe(true);
    });

    it('a write through a symlinked directory inside the repo', async () => {
      fs.mkdirSync(file(root, 'dist'));
      fs.mkdirSync(file(root, 'elsewhere'));
      fs.symlinkSync('../elsewhere', file(root, 'dist/fixture'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('dist/fixture/fixture-a-dark.css');
      expect((err as Error).message).toContain('replace the symlink "dist/fixture" with a real directory');
      expect((err as Error).message).not.toContain('remove it by hand');
    });

    it('a sidecar write through a symlinked .impeccable', async () => {
      fs.mkdirSync(file(root, 'docs'));
      fs.symlinkSync('docs', file(root, '.impeccable'));
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('.impeccable/design.json');
    });

    it('one path a directory prefix of another', async () => {
      for (const [a, b] of [['dist/x', 'dist/x/y'], ['dist/x/y', 'dist/x']] as const) {
        const err = await refuses(() => runBuild(root, config, [...gens(), stub('first-stub', a), stub('second-stub', b)]));
        expect(err).toBeInstanceOf(BuildError);
        expect((err as Error).message).toContain('first-stub');
        expect((err as Error).message).toContain('second-stub');
      }
    });

    // On a case-insensitive or normalising filesystem (APFS, NTFS by default) each pair names one file, or one path as
    // both a file and a directory. test inputs: case variants, an NFC and an NFD spelling, and a full case fold
    // (U+00DF folds to "ss").
    it('two paths that name one file after case folding or NFC', async () => {
      const pairs = [
        ['dist/x.css', 'dist/X.css'],
        ['dist/caf\u00e9.css', 'dist/cafe\u0301.css'],
        ['dist/stra\u00dfe.css', 'dist/STRASSE.css'],
      ] as const;
      for (const [a, b] of pairs) {
        const err = await refuses(() => runBuild(root, config, [...gens(), stub('first-stub', a), stub('second-stub', b)]));
        expect(err, `${a} / ${b}`).toBeInstanceOf(BuildError);
        expect((err as Error).message).toContain('first-stub');
        expect((err as Error).message).toContain('second-stub');
        expect((err as BuildError).generator).toBe('second-stub');
      }
    });

    it('a path whose folded form is a folded directory of another', async () => {
      for (const [a, b] of [['dist/x', 'dist/X/y'], ['dist/X/y', 'dist/x'], ['dist/caf\u00e9', 'dist/cafe\u0301/y']] as const) {
        const err = await refuses(() => runBuild(root, config, [...gens(), stub('first-stub', a), stub('second-stub', b)]));
        expect(err, `${a} / ${b}`).toBeInstanceOf(BuildError);
        expect((err as Error).message).toContain('first-stub');
        expect((err as Error).message).toContain('second-stub');
      }
    });

    it('a spacing dimension too long for DESIGN.md readers', async () => {
      const scale = readJson(root, 'tokens/foundation/scale.tokens.json') as Record<string, any>;
      // test input: 1e-61px renders as a 65-character dimension, over @google/design.md's 64
      scale.space.edge = { $extensions: { 'agency.izzy.ds': { tier: 'semantic' } }, tiny: { $value: { value: 1e-61, unit: 'px' } } };
      writeJson(root, 'tokens/foundation/scale.tokens.json', scale);
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(DesignMdError);
      expect((err as Error).message).toContain('token space.edge.tiny renders as a 65-character dimension');
    });

    it('a sidecar that is not a JSON object', async () => {
      fs.mkdirSync(file(root, '.impeccable'));
      // test input: a sidecar left with git merge-conflict markers
      const conflicted = '{\n<<<<<<< HEAD\n  "components": [],\n=======\n  "components": [{ "name": "Button" }],\n>>>>>>> theirs\n}\n';
      for (const text of [conflicted, '[]\n']) {
        fs.writeFileSync(file(root, '.impeccable/design.json'), text);
        const err = await refuses(() => runBuild(root, config, gens()));
        expect(err).toBeInstanceOf(BuildError);
        expect((err as BuildError).path).toBe('.impeccable/design.json');
        expect((err as Error).message).toContain('fix the file or delete it');
      }
    });

    it('a sidecar that starts with a byte order mark', async () => {
      fs.mkdirSync(file(root, '.impeccable'));
      fs.writeFileSync(file(root, '.impeccable/design.json'), '\uFEFF{ "components": [] }\n'); // test input: an editor-added BOM
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('.impeccable/design.json');
      expect((err as Error).message).toBe('.impeccable/design.json starts with a byte order mark; save it as UTF-8 without a BOM');
    });

    it('an invalid on-disk registry', async () => {
      await runBuild(root, config, gens());
      for (const text of ['{', '{}\n']) {
        fs.writeFileSync(file(root, REGISTRY_PATH), text);
        const err = await refuses(() => runBuild(root, config, gens()));
        expect(err).toBeInstanceOf(BuildError);
        expect((err as Error).message).toMatch(/^dist\/registry\.json is invalid: .+; fix it or delete it$/);
      }
    });

    it('a DESIGN.md that is not UTF-8', async () => {
      fs.writeFileSync(file(root, 'DESIGN.md'), Buffer.from([0x23, 0x20, 0x4f, 0x6b, 0x0a, 0xff, 0xfe, 0x0a])); // test input: "# Ok\n" then invalid bytes
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('DESIGN.md');
    });

    it('a sidecar that is not UTF-8', async () => {
      fs.mkdirSync(file(root, '.impeccable'));
      fs.writeFileSync(file(root, '.impeccable/design.json'), Buffer.from([0x7b, 0x22, 0x6e, 0x22, 0x3a, 0x22, 0xc3, 0x22, 0x7d])); // test input: {"n":"<lone 0xc3>"}
      const err = await refuses(() => runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).path).toBe('.impeccable/design.json');
    });
  });

  it('keeps a DESIGN.md byte order mark ahead of the frontmatter', async () => {
    fs.writeFileSync(file(root, 'DESIGN.md'), '\uFEFF## Overview\n');
    await runBuild(root, config, gens());
    const text = fs.readFileSync(file(root, 'DESIGN.md'), 'utf8');
    expect(text.startsWith('\uFEFF---\n')).toBe(true);
    expect(text.endsWith('---\n## Overview\n')).toBe(true);
  });

  describe('re-checks each path right before acting on it', () => {
    // run-build.ts with writeFileSafe wrapped: once the first write has landed, `swap` runs. It stands in for a change
    // made between the up-front checks and the writes (another process, an editor, a sync tool).
    async function buildWithSwapAfterFirstWrite(swap: () => void): Promise<typeof import('../../src/build/run-build.js')> {
      vi.resetModules();
      vi.doMock('../../src/core/safe-fs.js', async (importOriginal) => {
        const real = await importOriginal<typeof import('../../src/core/safe-fs.js')>();
        let swapped = false;
        return {
          ...real,
          writeFileSafe: async (r: string, rel: string, data: string | Uint8Array) => {
            await real.writeFileSafe(r, rel, data);
            if (!swapped) {
              swapped = true;
              swap();
            }
          },
        };
      });
      try {
        return await import('../../src/build/run-build.js');
      } finally {
        vi.doUnmock('../../src/core/safe-fs.js');
      }
    }
    afterEach(() => vi.resetModules());
    const srcFiles = () => fs.readdirSync(file(root, 'src')).sort();

    it('a symlink swapped into dist/fixture before the second write', async () => {
      fs.mkdirSync(file(root, 'src'));
      fs.writeFileSync(file(root, 'src/app.tsx'), 'export {};\n'); // test input: a stand-in for app source
      const build = await buildWithSwapAfterFirstWrite(() => {
        fs.renameSync(file(root, 'dist/fixture'), file(root, 'dist/fixture-moved'));
        fs.symlinkSync('../src', file(root, 'dist/fixture'));
      });
      const err = await failure(() => build.runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(build.BuildError);
      expect((err as BuildError).path).toBe('dist/fixture/fixture-a-light.css');
      expect(srcFiles()).toEqual(['app.tsx']);
    });

    it('a symlink swapped above an orphan before its removal', async () => {
      await runBuild(root, config, gens());
      const registry = readJson(root, REGISTRY_PATH) as { generated: { web: string[] } };
      registry.generated.web.push('dist/old/x.css');
      writeJson(root, REGISTRY_PATH, registry);
      fs.mkdirSync(file(root, 'dist/old'));
      fs.writeFileSync(file(root, 'dist/old/x.css'), ':root {}\n');
      fs.mkdirSync(file(root, 'src'));
      fs.writeFileSync(file(root, 'src/x.css'), 'a {}\n'); // test input: a project stylesheet that shares the orphan's name
      const build = await buildWithSwapAfterFirstWrite(() => {
        fs.renameSync(file(root, 'dist/old'), file(root, 'dist/old-moved'));
        fs.symlinkSync('../src', file(root, 'dist/old'));
      });
      const err = await failure(() => build.runBuild(root, config, gens()));
      expect(err).toBeInstanceOf(build.BuildError);
      expect((err as BuildError).path).toBe('dist/old/x.css');
      expect(srcFiles()).toEqual(['x.css']);
      expect(fs.readFileSync(file(root, 'src/x.css'), 'utf8')).toBe('a {}\n');
    });
  });

  describe('orphans', () => {
    async function listOrphan(rel: string): Promise<void> {
      await runBuild(root, config, gens());
      const registry = readJson(root, REGISTRY_PATH) as { generated: { web: string[] } };
      registry.generated.web.push(rel);
      writeJson(root, REGISTRY_PATH, registry);
    }

    it('removes orphans', async () => {
      await listOrphan('dist/fixture/fixture-c-light.css');
      fs.writeFileSync(file(root, 'dist/fixture/fixture-c-light.css'), ':root {}\n');
      const result = await runBuild(root, config, gens());
      expect(result.removed).toEqual(['dist/fixture/fixture-c-light.css']);
      expect(fs.existsSync(file(root, 'dist/fixture/fixture-c-light.css'))).toBe(false);
      expect((await loadRegistry(root)).generated.web).not.toContain('dist/fixture/fixture-c-light.css');
    });

    it('skips a listed path that is already gone', async () => {
      await listOrphan('dist/fixture/fixture-c-light.css');
      expect((await runBuild(root, config, gens())).removed).toEqual([]);
    });

    it('never removes a listed path outside dist/', async () => {
      await listOrphan('src/app.css');
      fs.mkdirSync(file(root, 'src'));
      fs.writeFileSync(file(root, 'src/app.css'), 'a {}\n');
      expect((await runBuild(root, config, gens())).removed).toEqual([]);
      expect(fs.existsSync(file(root, 'src/app.css'))).toBe(true);
    });

    it('findOrphans finds none when the on-disk registry is unreadable', async () => {
      await listOrphan('dist/fixture/fixture-c-light.css');
      fs.writeFileSync(file(root, 'dist/fixture/fixture-c-light.css'), ':root {}\n');
      fs.writeFileSync(file(root, REGISTRY_PATH), '{');
      expect(await findOrphans(root, [])).toEqual([]);
    });

    // Only meaningful where the filesystem folds case (APFS's default, as on the development Mac): there the listed
    // variant names the very file the build just wrote. On a case-sensitive volume the variant is a different (absent)
    // file, so the test is skipped.
    it('never removes a case alias of a file it wrote', async (ctx) => {
      await listOrphan('dist/fixture/Fixture-A-Light.css');
      if (!fs.existsSync(file(root, 'dist/fixture/Fixture-A-Light.css'))) ctx.skip();
      const result = await runBuild(root, config, gens());
      expect(result.removed).toEqual([]);
      expect(fs.existsSync(file(root, 'dist/fixture/fixture-a-light.css'))).toBe(true);
    });
  });

  describe('runs only the generators for the role', () => {
    const consumerStub: Generator = {
      name: 'consumer-stub',
      roles: ['consumer'],
      generate: async () => [{ path: 'dist/consumer.txt', contents: 'x\n' }],
    };
    const both = () => [...gens(), consumerStub];

    it('consumer: only consumer generators, and no orphans removed', async () => {
      await runBuild(root, config, gens()); // a root registry listing files the consumer build doesn't produce
      fs.rmSync(file(root, 'tokens'), { recursive: true });
      const result = await runBuild(root, { ...config, role: 'consumer', outputs: [] }, both());
      expect(result.written).toEqual(['dist/consumer.txt']);
      expect(result.removed).toEqual([]);
      for (const rel of FIXTURE_CSS) expect(fs.existsSync(file(root, rel))).toBe(true);
    });

    it('home: not the consumer-only generator', async () => {
      const { written } = await runBuild(root, { ...config, role: 'home' }, both());
      expect(written).not.toContain('dist/consumer.txt');
    });

    it('both: every generator, in array order', async () => {
      const { written } = await runBuild(root, { ...config, role: 'both' }, both());
      expect(written).toEqual([...EIGHT, 'dist/consumer.txt']);
    });
  });

  it('validates outputOptions before generating', async () => {
    const generate = vi.spyOn(fixtureOutput, 'generate');
    const before = listing(root);
    const err = await failure(() => runBuild(root, { ...config, outputOptions: { web: { extra: 1 } } }, gens()));
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('outputOptions.web');
    expect((err as Error).message).toContain('outputOptions.web');
    expect(generate).not.toHaveBeenCalled();
    expect(listing(root)).toEqual(before);
  });

  it('names the option path in an outputOptions error', async () => {
    const strict: TokenOutputAdapter = { ...fixtureAdapter, outputOptionsSchema: z.strictObject({ n: z.number() }) };
    const err = await failure(() => runBuild(root, { ...config, outputOptions: { web: { n: 'one' } } }, gens(strict)));
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('outputOptions.web.n');
    expect((err as Error).message.startsWith('outputOptions.web.n')).toBe(true);
  });

  it('passes the parsed outputOptions to generate', async () => {
    const seen: unknown[] = [];
    const stub: TokenOutputAdapter = {
      platform: 'web',
      outputOptionsSchema: z.strictObject({ n: z.number().default(1) }),
      tokenOutput: {
        platform: 'web',
        generate: async (_set, c) => {
          seen.push(c.outputOptions.web);
          return [];
        },
      },
    };
    await runBuild(root, config, gens(stub));
    expect(seen).toEqual([{ n: 1 }]);
  });

  it('names that collide only across DESIGN.md sections build', async () => {
    const components = readJson(root, 'tokens/foundation/components.tokens.json') as Record<string, any>;
    components.typography.label = structuredClone(components.typography.body);
    writeJson(root, 'tokens/foundation/components.tokens.json', components);
    const scale = readJson(root, 'tokens/foundation/scale.tokens.json');
    scale['letter-spacing'] = {
      $type: 'dimension',
      $extensions: { 'agency.izzy.ds': { tier: 'semantic' } },
      label: { $value: { value: 0.5, unit: 'px' } },
    };
    writeJson(root, 'tokens/foundation/scale.tokens.json', scale);
    const { written } = await runBuild(root, config, gens());
    expect(written).toEqual(EIGHT);
    const names = (await loadRegistry(root)).tokens.map((t) => t.name);
    expect(names).toContain('typography.label');
    expect(names).toContain('letter-spacing.label');
  });

  it('omits aliases.css when the web alias map is empty', async () => {
    writeJson(root, 'tokens/aliases.json', { version: 1, web: {} });
    const { written } = await runBuild(root, config, gens());
    expect(written).not.toContain('dist/css/aliases.css');
    expect(written).toEqual([...FIXTURE_CSS, 'dist/registry.json', 'DESIGN.md', '.impeccable/design.json']);
  });

  it('refuses, writing nothing, when the token tools differ from compat.json', async () => {
    // Test input: an installed Style Dictionary version that compat.json doesn't pin.
    const issue = { tool: 'style-dictionary', expected: '5.7.1', installed: '5.7.0' };
    vi.resetModules();
    vi.doMock('../../src/tokens/tool-versions.js', () => ({ tokenToolIssues: async () => [issue] }));
    try {
      const fresh = await import('../../src/tokens/generator.js');
      const build = await import('../../src/build/run-build.js');
      const generate = vi.spyOn(fixtureOutput, 'generate');
      const before = listing(root);
      const err = await failure(() => build.runBuild(root, config, [fresh.createTokensGenerator(() => [fixtureAdapter])]));
      expect(err).toBeInstanceOf(build.BuildError);
      expect((err as Error).message).toContain('style-dictionary is 5.7.0, expected 5.7.1');
      expect(generate).not.toHaveBeenCalled();
      expect(listing(root)).toEqual(before);
    } finally {
      vi.doUnmock('../../src/tokens/tool-versions.js');
      vi.resetModules();
    }
  });

  it('is listed in generators', () => {
    expect(generators).toContain(tokensGenerator);
    expect(tokensGenerator.name).toBe('tokens');
    expect(tokensGenerator.roles).toBeUndefined();
  });
});

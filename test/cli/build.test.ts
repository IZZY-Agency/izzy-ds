// The config, token documents and generators in this suite are test inputs: the fixture under
// test/fixtures/tokens/basic (prefix fx) and the test-only fixture adapter. None is a real brand.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCommand } from '../../src/cli/commands/build.js';
import { buildProgram } from '../../src/cli/program.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import type { Generator } from '../../src/core/seams.js';
import { createTokensGenerator } from '../../src/tokens/generator.js';
import { fixtureAdapter } from '../fixtures/tokens/fixture-output.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const generators: Generator[] = [createTokensGenerator(() => [fixtureAdapter])];

async function run(): Promise<{ code: 0 | 2; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await buildCommand({ root, out: (s) => void out.push(s), err: (s) => void err.push(s), generators });
  return { code, out, err };
}

function editConfig(edit: (c: Record<string, unknown>) => void): void {
  const file = path.join(root, CONFIG_PATH);
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(config);
  fs.writeFileSync(file, JSON.stringify(config));
}

describe('izzy-ds build', () => {
  it('reports what it wrote and removed', async () => {
    const first = await run();
    expect(first).toEqual({ code: 0, out: ['izzy-ds build: wrote 8 files\n'], err: [] });

    const registry = JSON.parse(fs.readFileSync(path.join(root, REGISTRY_PATH), 'utf8'));
    registry.generated.web.push('dist/fixture/fixture-c-light.css');
    fs.writeFileSync(path.join(root, REGISTRY_PATH), JSON.stringify(registry));
    fs.writeFileSync(path.join(root, 'dist/fixture/fixture-c-light.css'), ':root {}\n');
    const second = await run();
    expect(second).toEqual({ code: 0, out: ['izzy-ds build: wrote 8 files, removed 1\n'], err: [] });
  });

  // PR #14 Codex re-review (P1): the build never deletes a mirror; one no longer generated stays, and izzy-ds check
  // reports it (web/design-md-copy).
  it('removes no mirror when packageDir moves, and says nothing of it', async () => {
    editConfig((c) => void (c.packageDir = 'app'));
    expect((await run()).out).toEqual(['izzy-ds build: wrote 10 files\n']);
    fs.appendFileSync(path.join(root, 'app/DESIGN.md'), '\nEdited by hand: test input.\n');
    const edited = fs.readFileSync(path.join(root, 'app/DESIGN.md'));
    editConfig((c) => void (c.packageDir = 'web'));
    const second = await run();
    expect(second).toEqual({ code: 0, out: ['izzy-ds build: wrote 10 files\n'], err: [] });
    expect(fs.readFileSync(path.join(root, 'app/DESIGN.md'))).toEqual(edited);
    expect(fs.existsSync(path.join(root, 'app/.impeccable/design.json'))).toBe(true);
  });

  it('exits 2 with one line naming an unknown config key', async () => {
    editConfig((c) => {
      c.lvl = 1;
    });
    const { code, out, err } = await run();
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^izzy-ds build: .*lvl/);
    expect(err[0]!.endsWith('\n')).toBe(true);
    expect(err.join('').split('\n').filter((l) => l.startsWith('    at '))).toEqual([]);
  });

  it('exits 2 naming an invalid outputOptions entry', async () => {
    editConfig((c) => {
      c.outputOptions = { web: { extra: 1 } };
    });
    const { code, err } = await run();
    expect(code).toBe(2);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('outputOptions.web');
    expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);
  });

  it('exits 2 with the message of an unexpected error, never its stack', async () => {
    const boom: Generator = {
      name: 'boom',
      generate: async () => {
        throw new TypeError('unexpected failure');
      },
    };
    const err: string[] = [];
    const code = await buildCommand({ root, out: () => undefined, err: (s) => void err.push(s), generators: [boom] });
    expect(code).toBe(2);
    expect(err).toEqual(['izzy-ds build: unexpected failure\n']);
  });

  it('keeps a message to one line', async () => {
    const boom: Generator = {
      name: 'boom',
      generate: async () => {
        throw new Error('first\nsecond\u001b[31m');
      },
    };
    const err: string[] = [];
    await buildCommand({ root, out: () => undefined, err: (s) => void err.push(s), generators: [boom] });
    expect(err).toHaveLength(1);
    expect(err[0]!.slice(0, -1)).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  it('escapes C1 controls, bidi controls and line separators as \\u{XXXX}', async () => {
    const boom: Generator = {
      name: 'boom',
      generate: async () => {
        // test input: an RTL override, a line and paragraph separator, a C1 control and an isolate
        throw new Error('a\u202Eb\u2028c\u2029d\u0085e\u2066f');
      },
    };
    const err: string[] = [];
    await buildCommand({ root, out: () => undefined, err: (s) => void err.push(s), generators: [boom] });
    expect(err).toEqual(['izzy-ds build: a\\u{202E}b\\u{2028}c\\u{2029}d\\u{0085}e\\u{2066}f\n']);
  });

  it('is registered on the program', () => {
    const build = buildProgram().commands.find((c) => c.name() === 'build');
    expect(build).toBeDefined();
    expect(build!.options.map((o) => o.long)).toEqual(['--root']);
  });
});

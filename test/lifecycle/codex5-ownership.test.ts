// Codex pass 5, U1-2. Invariant: the build replaces or removes a file in tokens-dist/ only when izzy-ds can tell it made it, and
// when tokens-dist/artifact.json records a digest for the path, the file's current digest must match it; the kit's header
// (KIT_OUTPUT_MARKER) is evidence only for a path the artifact has no digest for. tokens-dist/css/aliases.css is the one output
// that carries the header. The token fixture is the labelled basic fixture (test/fixtures/tokens/basic); every other file
// and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { findOrphans, kitEvidence, madeByKit, runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import type { Registry } from '../../src/core/registry.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import { KIT_OUTPUT_MARKER } from '../../src/tokens/aliases.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

const SLOW = 120_000;
const ALIASES = 'tokens-dist/css/aliases.css';
const EDIT = '.hand-made { color: red; } /* test input: a rule the team added by hand */\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

async function built() {
  const root = fs.realpathSync.native(await copyFixture('basic'));
  write(root, 'package.json', '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
  const config = await loadConfig(root);
  await runBuild(root, config, generators);
  return { root, config };
}

describe('U1-2: a hand edit that keeps the kit header is no evidence where the artifact recorded a digest', { timeout: SLOW }, () => {
  it('the approved setup build refuses to replace an edited aliases.css and keeps the edit', async () => {
    const { root, config } = await built();
    expect(read(root, ALIASES).startsWith(KIT_OUTPUT_MARKER)).toBe(true);
    expect((JSON.parse(read(root, ARTIFACT_PATH)) as { files: Record<string, string> }).files[ALIASES]).toBeDefined();
    fs.appendFileSync(path.join(root, ALIASES), EDIT);
    const edited = read(root, ALIASES);
    await expect(runBuild(root, config, generators, { allowDeletes: [] })).rejects.toThrow(/^"tokens-dist\/css\/aliases.css" is already there, and izzy-ds can't tell it made it/);
    expect(read(root, ALIASES)).toBe(edited);
  });

  it('an unedited aliases.css is still the kit’s to replace (its digest is the recorded one)', async () => {
    const { root } = await built();
    const registry = JSON.parse(read(root, 'tokens-dist/registry.json')) as Registry;
    expect(await madeByKit(root, ALIASES, await kitEvidence(root, registry))).toBe(true);
  });

  it('the header alone still counts for a listed path the artifact has no digest for', async () => {
    const { root } = await built();
    const registry = JSON.parse(read(root, 'tokens-dist/registry.json')) as Registry;
    const rel = 'tokens-dist/css/extra.css';
    write(root, rel, `${KIT_OUTPUT_MARKER}test input */\n`);
    const evidence = await kitEvidence(root, { ...registry, generated: { ...registry.generated, web: [...registry.generated.web, rel] } });
    expect(evidence.recorded.has(rel)).toBe(false);
    expect(await madeByKit(root, rel, evidence)).toBe(true);
  });

  it('an orphaned aliases.css edited under its header is reported, never removed; an unedited one is removable', async () => {
    const { root } = await built();
    // nothing produced: every listed path is an orphan
    expect((await findOrphans(root, [])).deletable).toContain(ALIASES);
    fs.appendFileSync(path.join(root, ALIASES), EDIT);
    const orphans = await findOrphans(root, []);
    expect(orphans.deletable).not.toContain(ALIASES);
    expect(orphans.unowned).toContain(ALIASES);
  });
});

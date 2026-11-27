// Codex review A4-13, A4-14, A4-16: the DTCG writer and the names it is given.
// - A4-13: no name the registry refuses is suggested (a `typography.*` name for a font size or family, from the checked-in
//   test/fixtures/web-source/DESIGN.md), and a proposal approved with one is refused by writeTokenSource, naming the cluster.
// - A4-14: an alias is left out only for a name the generated CSS defines (semantic and component tokens); a primitive's
//   would-be name is free, so `--ds-palette-accent` keeps working through color.action.primary.
// - A4-16: the palette slot -> semantic name lookup is one map, so the writer stays linear in the approved palette.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { platformNames, type DtcgType } from '../../src/core/names.js';
import type { GeneratedFile } from '../../src/core/seams.js';
import { writeTokenSource } from '../../src/lifecycle/adopt/dtcg.js';
import { clusterValues, scanMembers, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { runScan } from '../../src/lifecycle/adopt/scan.js';
import { ALIASES_PATH, type ProjectAliases } from '../../src/tokens/aliases.js';
import { buildRegistry } from '../../src/tokens/registry-build.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});
const repo = async (tree: Record<string, string>) => {
  const r = await makeRepo(tree);
  roots.push(r);
  return r;
};
const CONFIG = JSON.stringify({ version: 1, role: 'home', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }); // test input
async function build(files: GeneratedFile[], prefix: string) {
  const tree: Record<string, string> = { [CONFIG_PATH]: CONFIG };
  for (const f of files) tree[f.path] = f.contents as string;
  const source = await loadTokenSource(await repo(tree));
  const aliases = JSON.parse(files.find((f) => f.path === ALIASES_PATH)!.contents as string) as ProjectAliases;
  return buildRegistry(source.set, prefix, aliases, { web: [], ios: [], android: [] });
}
const fits = (name: string, type: DtcgType) => {
  try {
    platformNames(name, type, 'izzy');
    return true;
  } catch {
    return false;
  }
};
const web = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });

describe('names the registry refuses (A4-13)', () => {
  const designMd = fs.readFileSync(path.resolve('test/fixtures/web-source/DESIGN.md'), 'utf8');

  it('suggests no name for a DESIGN.md value that its type rules out', async () => {
    const p = clusterValues(scanMembers(await runScan(await repo({ 'DESIGN.md': designMd }), [])));
    const typography = p.clusters.filter((c) => c.members.some((m) => m.name?.startsWith('typography.')));
    expect(typography.length).toBeGreaterThan(0);
    for (const c of p.clusters) if (c.proposedName !== null) expect([c.proposedName, fits(c.proposedName, c.members[0]!.type)]).toEqual([c.proposedName, true]);
  });

  it('refuses an approved name the registry refuses, naming the cluster, and builds once it is renamed', async () => {
    const p = clusterValues([web('color', '#101219', '--color-ink'), web('color', '#ffffff', '--color-card'), web('dimension', '16px', '--font-size-body')]);
    p.name = 'IZZY';
    p.brand = 'izzy';
    for (const c of p.clusters) c.approved = true;
    p.appearances = { light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card' } };
    const size = p.clusters.find((c) => c.members[0]!.type === 'dimension')!;
    size.proposedName = 'typography.body.font-size'; // the developer's name (test input): a dimension under typography.*
    expect(() => writeTokenSource(p, { prefix: 'izzy' })).toThrow(
      expect.objectContaining({ name: 'PlanError', message: expect.stringContaining(`${size.id}: typography.body.font-size`) }),
    );
    size.proposedName = 'font-size.body';
    await expect(build(writeTokenSource(p, { prefix: 'izzy' }).files, 'izzy')).resolves.toBeDefined();
  });
});

describe('an alias for a primitive\'s would-be CSS name (A4-14)', () => {
  it('aliases --ds-palette-accent to the semantic token its slot maps to', async () => {
    const p = clusterValues([web('color', '#f5c542', '--ds-palette-accent'), web('color', '#101219', '--ds-palette-ink'), web('color', '#ffffff', '--ds-palette-card')]);
    p.name = 'IZZY';
    p.brand = 'izzy';
    for (const c of p.clusters) {
      c.approved = true;
      c.proposedName = `palette.${c.members[0]!.name!.slice('--ds-palette-'.length)}`; // the developer's names (test input)
    }
    expect(p.clusters.map((c) => c.proposedName).sort()).toEqual(['palette.accent', 'palette.card', 'palette.ink']);
    p.appearances = { light: { 'color.action.primary': 'palette.accent', 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card' } };
    const { files, notes } = writeTokenSource(p, { prefix: 'ds' });
    const aliases = JSON.parse(files.find((f) => f.path === ALIASES_PATH)!.contents as string) as ProjectAliases;
    expect(aliases.web['--ds-palette-accent']).toBe('color.action.primary');
    expect(notes.filter((n) => n.includes('already defined'))).toEqual([]);
    const registry = await build(files, 'ds');
    expect(registry.tokens.find((t) => t.name === 'color.action.primary')!.aliases).toEqual(['--ds-palette-accent']);
  });
});

describe('the writer is linear in the approved palette (A4-16)', () => {
  // test inputs: n distinct greys, each its own palette slot, each mapped to one semantic surface and named by one property
  function palette(n: number): Proposal {
    const members = Array.from({ length: n }, (_, i) => web('color', `#${(i * 997 % 0xffffff).toString(16).padStart(6, '0')}`, `--color-s${i}`));
    const p = clusterValues(members, { colorRadius: 1e-6 });
    p.name = 'IZZY';
    p.brand = 'izzy';
    for (const c of p.clusters) c.approved = true;
    p.appearances = { light: Object.fromEntries(p.clusters.map((c, i) => [`color.surface.s${i}`, c.proposedName!])) };
    p.appearances.light!['color.text.default'] = p.clusters[0]!.proposedName!;
    return p;
  }
  const time = (p: Proposal) => {
    const t = performance.now();
    writeTokenSource(p, { prefix: 'izzy' });
    return performance.now() - t;
  };
  it('takes about 4x, not 16x, for 4x the slots', { timeout: 120_000 }, () => {
    const small = palette(1500);
    const large = palette(6000);
    expect(large.clusters).toHaveLength(6000);
    time(small); // warm up
    const a = Math.min(time(small), time(small), time(small));
    const b = Math.min(time(large), time(large), time(large));
    expect(b / a).toBeLessThan(9);
  });
});

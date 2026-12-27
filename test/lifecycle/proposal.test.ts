// Task 11: clustering raw values into a proposal, and the visual approval page.
// Every value, name and file below is a test input. The colours #0a0b10 and #f5c542 are IZZY's real colours (spec §10);
// #0b0b11 is a test input next to #0a0b10.
import { describe, expect, it } from 'vitest';
import { Parser } from 'htmlparser2';
import type { ImportedValue } from '../../src/core/seams.js';
import type { ScanResult } from '../../src/lifecycle/adopt/scan.js';
import {
  CLUSTER_KEYS,
  MEMBER_KEYS,
  PROPOSAL_KEYS,
  clusterValues,
  mergeProposal,
  parseProposal,
  proposeAgain,
  scanMembers,
  segmentsOf,
  standardNameFor,
  suggestName,
  unmappedRequired,
  type Proposal,
  type ProposalCluster,
  type ProposalMember,
} from '../../src/lifecycle/adopt/proposal.js';
import { renderApprovalPage } from '../../src/lifecycle/adopt/page.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { dimensionPx, fontFamilies } from '../../src/lifecycle/adopt/values.js';
import { leastOf, logCost } from '../helpers/cpu.js';
import { limit } from '../helpers/limits.js';

const web = (type: ImportedValue['type'], value: string, name?: string, line?: number): ProposalMember => ({
  type,
  value,
  file: 'src/styles.css',
  ...(line !== undefined ? { line } : {}),
  ...(name !== undefined ? { name } : {}),
  platform: 'web',
});

const only = (p: Proposal, kind: ProposalCluster['kind']): ProposalCluster[] => p.clusters.filter((c) => c.kind === kind);

describe('scanMembers', () => {
  it('turns every scanned value into a member, sections first, then DESIGN.md', () => {
    const scan: ScanResult = {
      platforms: ['web', 'ios'],
      gaps: [],
      sections: [
        {
          platform: 'web',
          markdown: '',
          unsupported: [],
          values: [
            { type: 'color', value: '#0a0b10', name: '--color-bg', file: 'src/a.css', line: 2 },
            { type: 'dimension', value: '16px', name: '--space-md', file: 'src/a.css', line: 3 },
          ],
        },
        { platform: 'ios', markdown: '', unsupported: [], values: [{ type: 'fontFamily', value: 'Inter', file: 'ios/Theme.swift', line: 9 }] },
      ],
      product: false,
      design: { present: true, values: [{ type: 'color', value: '#f5c542', name: 'colors.primary', file: 'DESIGN.md', line: 4 }] },
    };
    const members = scanMembers(scan);
    expect(members.map((m) => [m.type, m.platform])).toEqual([
      ['color', 'web'],
      ['dimension', 'web'],
      ['fontFamily', 'ios'],
      ['color', 'design-md'],
    ]);
    expect(members[0]).toEqual({ type: 'color', value: '#0a0b10', name: '--color-bg', file: 'src/a.css', line: 2, platform: 'web' });
    expect('name' in members[2]!).toBe(false);

    const p = clusterValues(members.slice(0, 3));
    expect(p.clusters.map((c) => c.kind).sort()).toEqual(['color', 'dimension', 'fontFamily']);
  });
});

describe('clusterValues', () => {
  it('puts near colours together and keeps a distant one apart', () => {
    const p = clusterValues([web('color', '#0a0b10', '--a'), web('color', '#0a0b10', '--b'), web('color', '#0b0b11', '--c'), web('color', '#f5c542', '--d')]);
    const colors = only(p, 'color');
    expect(colors).toHaveLength(2);
    const dark = colors.find((c) => c.representative === '#0a0b10')!;
    expect(dark.id).toBe('color:#0a0b10');
    expect(dark.members.map((m) => m.value)).toEqual(['#0a0b10', '#0a0b10', '#0b0b11']);
    expect(dark.section).toBe('palette');
    expect(dark.tier).toBe('primitive');
    expect(dark.approved).toBe(false);
    expect(dark.skip).toBe(false);
    expect(colors.find((c) => c.representative === '#f5c542')!.members).toHaveLength(1);
  });

  it('a tiny colorRadius keeps every distinct colour apart', () => {
    const p = clusterValues([web('color', '#0a0b10'), web('color', '#0b0b11')], { colorRadius: 1e-6 });
    expect(only(p, 'color')).toHaveLength(2);
  });

  it('refuses a colorRadius that is not finite and above 0', () => {
    for (const colorRadius of [0, -0.02, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      let err: unknown;
      try {
        clusterValues([web('color', '#0a0b10')], { colorRadius });
      } catch (e) {
        err = e;
      }
      expect(err, String(colorRadius)).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as PlanError).message).toContain('colorRadius');
    }
  });

  it('gives clusters whose representatives format to the same hex one id, and the proposal parses back', () => {
    // Near black one 8-bit step covers more than the radius: #000000, oklch(0.04 0 0) (L 0.04) and rgb(0.3 0.3 0.3) all format to #000000.
    const p = clusterValues([web('color', '#000000', '--a'), web('color', 'oklch(0.04 0 0)', '--b'), web('color', 'rgb(0.3 0.3 0.3)', '--c')]);
    expect(only(p, 'color').map((c) => c.id)).toEqual(['color:#000000']);
    expect(only(p, 'color')[0]!.members.map((m) => m.name)).toEqual(['--a', '--b', '--c']);
    expect(parseProposal(JSON.stringify(p))).toEqual(p);
    // Many sub-radius steps near black: every id still appears once.
    const many = clusterValues(Array.from({ length: 60 }, (_, i) => web('color', `oklch(${(i * 0.0025).toFixed(4)} 0 0)`)), { colorRadius: 0.001 });
    const ids = only(many, 'color').map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeLessThan(60);
    expect(parseProposal(JSON.stringify(many))).toEqual(many);
  });

  it('keeps colours that differ only in alpha apart', () => {
    const p = clusterValues([web('color', '#000000'), web('color', 'rgb(0 0 0 / 0.5)')]);
    expect(only(p, 'color').map((c) => c.representative).sort()).toEqual(['#000000', '#00000080']);
  });

  it('normalises dimensions to px; an unknown unit is unparsed', () => {
    const p = clusterValues([web('dimension', '1rem'), web('dimension', '16px'), web('dimension', '12dp'), web('dimension', '50%')]);
    expect(only(p, 'dimension').map((c) => c.id).sort()).toEqual(['dimension:12px', 'dimension:16px']);
    expect(p.clusters.find((c) => c.id === 'dimension:16px')!.members.map((m) => m.value)).toEqual(['1rem', '16px']);
    expect(p.unparsed.map((m) => m.value)).toEqual(['50%']);
  });

  it('reads a quoted font family whole, and sends an unbalanced quote to unparsed', () => {
    expect(fontFamilies('"Foo, Bar", serif')).toEqual(['Foo, Bar', 'serif']);
    expect(fontFamilies("'Foo, Bar' , Baz")).toEqual(['Foo, Bar', 'Baz']);
    expect(fontFamilies('"Foo \\"Quoted\\" Bar"')).toEqual(['Foo "Quoted" Bar']);
    expect(fontFamilies('"Foo, serif')).toBeNull();
    expect(fontFamilies('Foo", serif')).toBeNull();
    expect(fontFamilies('"Foo"bar')).toBeNull();
    const p = clusterValues([web('fontFamily', '"Foo, Bar", serif', '--font-a'), web('fontFamily', '"foo, bar",SERIF', '--font-b'), web('fontFamily', '"Foo, serif', '--font-c')]);
    expect(p.clusters.map((c) => [c.id, c.members.length])).toEqual([['fontFamily:"foo, bar", serif', 2]]); // A4-15: the family boundary kept
    expect(p.unparsed.map((m) => m.value)).toEqual(['"Foo, serif']);
  });

  it('sends a dimension that is not a finite number of px to unparsed', () => {
    const huge = `${'9'.repeat(310)}px`;
    const past = `1${'0'.repeat(305)}px`; // finite as a number, but not after the 1e6 rounding
    expect(dimensionPx(huge)).toBeNull();
    expect(dimensionPx(past)).toBeNull();
    const p = clusterValues([web('dimension', huge), web('dimension', past), web('dimension', '2px')]);
    expect(p.clusters.map((c) => c.id)).toEqual(['dimension:2px']);
    expect(p.unparsed.map((m) => m.value)).toEqual([huge, past]);
  });

  it('sends what culori cannot parse to unparsed', () => {
    const p = clusterValues([web('color', 'var(--x)'), web('color', 'not-a-colour')]);
    expect(p.clusters).toEqual([]);
    expect(p.unparsed).toHaveLength(2);
  });

  it('clusters font families on their lowercase unquoted name, weights on exact values, never mixing types', () => {
    const p = clusterValues([
      web('fontFamily', '"Inter"', '--font-body'),
      web('fontFamily', 'inter'),
      web('fontWeight', '600', '--font-weight-strong'),
      web('fontWeight', '700'),
      web('dimension', '600px'),
    ]);
    expect(only(p, 'fontFamily')).toHaveLength(1);
    expect(only(p, 'fontFamily')[0]!.section).toBe('type');
    expect(only(p, 'fontWeight').map((c) => c.id).sort()).toEqual(['fontWeight:600', 'fontWeight:700']);
    for (const c of p.clusters) expect(new Set(c.members.map((m) => m.type)).size).toBe(1);
  });

  it('assigns sections from member names', () => {
    const p = clusterValues([
      web('dimension', '4px', '--radius-sm'),
      web('dimension', '8px', '--space-inline-md'),
      web('dimension', '14px', '--font-size-body'),
      web('dimension', '99px', '--z-elevation'),
    ]);
    const section = (id: string) => p.clusters.find((c) => c.id === id)!.section;
    expect(section('dimension:4px')).toBe('radius');
    expect(section('dimension:8px')).toBe('spacing');
    expect(section('dimension:14px')).toBe('type');
    expect(section('dimension:99px')).toBe('unclassified');
  });

  it('gives the same ids and order on a second run', () => {
    const input = [web('color', '#f5c542', '--color-accent'), web('dimension', '1rem'), web('color', '#0a0b10', '--color-bg')];
    const ids = (p: Proposal) => p.clusters.map((c) => [c.id, c.proposedName]);
    expect(ids(clusterValues(input))).toEqual(ids(clusterValues([...input].reverse())));
    expect(clusterValues(input)).toEqual(clusterValues(input));
  });

  it('stays near-linear on 40 000 distinct colours (CPU time, not wall clock)', async () => {
    const make = (n: number) => {
      const out: ProposalMember[] = [];
      for (let i = 0; i < n; i++) out.push(web('color', `#${(i * 397).toString(16).padStart(6, '0').slice(-6)}`));
      return out;
    };
    const small = make(5000);
    const large = make(40000);
    const a = await leastOf(() => clusterValues(small), 2, 1);
    const b = await leastOf(() => clusterValues(large), 2, 1);
    logCost('clusterValues colours 5k vs 40k', { small: a.cpu, large: b.cpu });
    // 8x the input: a linear pass costs about 8x, a quadratic one about 64x.
    expect(b.cpu).toBeLessThan(a.cpu * 24 + 20);
  }, 120_000);

  it('stays near-linear on translucent colours that differ only in alpha, at a tiny radius (CPU time)', async () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => web('color', `rgb(0 0 0 / ${((i + 1) / 50000).toFixed(6)})`));
    const small = make(5000);
    const large = make(40000);
    const a = await leastOf(() => clusterValues(small, { colorRadius: 1e-6 }), 2, 1);
    const b = await leastOf(() => clusterValues(large, { colorRadius: 1e-6 }), 2, 1);
    logCost('clusterValues translucent 5k vs 40k', { small: a.cpu, large: b.cpu });
    expect(b.cpu).toBeLessThan(a.cpu * 24 + 20);
  }, 120_000);

  it('names that come from the repository cost linear time and get no suggestion past 256 characters', async () => {
    const capitals = 'A'.repeat(100_000);
    const split = await leastOf(() => segmentsOf(capitals), 2, 1);
    logCost('segmentsOf 100k capitals', { cpu: split.cpu });
    expect(split.value).toEqual([capitals.toLowerCase()]);
    expect(split.cpu).toBeLessThan(500);
    const p = await leastOf(() => clusterValues([web('color', '#0a0b10', `colors.${capitals}`), web('dimension', '4px', capitals)]), 1, 0);
    logCost('clusterValues 100k-capital names', { cpu: p.cpu });
    expect(p.cpu).toBeLessThan(500);
    expect(p.value.clusters.map((c) => [c.proposedName, c.standardName])).toEqual([
      [null, null],
      [null, null],
    ]);
    // A name past the cap that would match a standard name is not matched: the cap also bounds standardNameFor.
    expect(standardNameFor([web('dimension', '4px', `${'-'.repeat(300)}radius-control`)], 'dimension')).toBeNull();
    expect(standardNameFor([web('dimension', '4px', '--radius-control')], 'dimension')).toBe('radius.control');
    const atCap = `--x-${'a'.repeat(252)}`; // 256 characters
    expect(atCap).toHaveLength(256);
    expect(suggestName(web('dimension', '4px', atCap), 'dimension')).toBe(`x.${'a'.repeat(252)}`);
    expect(suggestName(web('dimension', '4px', `${atCap}a`), 'dimension')).toBeNull();
  }, 120_000);
});

describe('suggestName', () => {
  it('names colours as palette slots and other kinds as dotted paths', () => {
    expect(suggestName(web('color', '#f5c542', '--color-accent'), 'color')).toBe('palette.accent');
    expect(suggestName(web('dimension', '8px', '--space-inline-md'), 'dimension')).toBe('space.inline-md');
    expect(suggestName(web('dimension', '8px', 'space/inline/md'), 'dimension')).toBe('space.inline.md');
    expect(suggestName(web('dimension', '8px', 'spacingLarge'), 'dimension')).toBe('dimension.spacing-large');
    expect(suggestName(web('dimension', '8px', '--x'), 'dimension')).toBeNull();
    expect(suggestName(web('color', '#000000', '--color'), 'color')).toBeNull();
    expect(suggestName(web('dimension', '8px', '--constructor-x'), 'dimension')).toBeNull();
    expect(suggestName(web('dimension', '8px'), 'dimension')).toBeNull();
  });

  it('drops the colors or colours group of a DESIGN.md name', () => {
    expect(suggestName({ ...web('color', '#f5c542', 'colors.accent'), platform: 'design-md' }, 'color')).toBe('palette.accent');
    expect(suggestName(web('color', '#f5c542', 'colours.accent-strong'), 'color')).toBe('palette.accent-strong');
    expect(suggestName(web('color', '#f5c542', 'colors'), 'color')).toBeNull();
  });
});

describe('standard names', () => {
  const named = (type: ImportedValue['type'], ...names: string[]) => names.map((n) => web(type, type === 'color' ? '#0a0b10' : '4px', n));

  it('matches a token name, and a non-colour cluster proposes it', () => {
    const p = clusterValues(named('dimension', '--radius-control'));
    expect(p.clusters[0]!.standardName).toBe('radius.control');
    expect(p.clusters[0]!.proposedName).toBe('radius.control');
  });

  it('a colour cluster shows the standard name but keeps a palette slot', () => {
    const p = clusterValues(named('color', '--izzy-color-text-default', 'Color.textDefault'));
    expect(p.clusters[0]!.standardName).toBe('color.text.default');
    expect(p.clusters[0]!.proposedName).toMatch(/^palette\./);
  });

  it('is null when ambiguous, unmatched, or the type does not fit', () => {
    expect(standardNameFor(named('color', '--color-text-default', '--color-focus-ring'), 'color')).toBeNull();
    expect(standardNameFor(named('color', '--brand-teal'), 'color')).toBeNull();
    expect(standardNameFor(named('dimension', '--color-text-default'), 'dimension')).toBeNull();
    expect(standardNameFor(named('fontFamily', '--typography-body'), 'fontFamily')).toBeNull();
  });

  it('matches groups by their separator, dropping one project prefix', () => {
    expect(standardNameFor(named('dimension', '--space-inline-md'), 'dimension')).toBe('space.inline.md');
    expect(standardNameFor(named('typography', '--izzy-typography-body-lg'), 'typography')).toBe('typography.body-lg');
    expect(standardNameFor(named('typography', '--izzy-typography-body'), 'typography')).toBe('typography.body');
    expect(standardNameFor(named('dimension', '--space-inline-md-x'), 'dimension')).toBeNull();
    expect(standardNameFor(named('color', 'DsColor.textDefault'), 'color')).toBe('color.text.default');
  });

  it('never matches a suffix', () => {
    expect(standardNameFor(named('color', '--app-izzy-color-text-default'), 'color')).toBeNull();
  });
});

describe('mergeProposal', () => {
  it('keeps names, tiers, approvals and appearances; standardName comes from the fresh run', () => {
    const fresh = clusterValues([web('dimension', '6px', '--radius-control'), web('color', '#f5c542', '--color-accent')]);
    const existing = structuredClone(fresh);
    const dim = existing.clusters.find((c) => c.kind === 'dimension')!;
    dim.proposedName = 'radius.button';
    dim.tier = 'primitive';
    dim.approved = true;
    dim.standardName = 'radius.sm';
    existing.name = 'IZZY';
    existing.brand = 'izzy';
    existing.appearances = { light: { 'color.action.primary': 'palette.accent' } };
    const merged = mergeProposal(fresh, existing);
    const out = merged.clusters.find((c) => c.kind === 'dimension')!;
    expect(out).toMatchObject({ proposedName: 'radius.button', tier: 'primitive', approved: true, standardName: 'radius.control' });
    expect(merged.appearances).toEqual({ light: { 'color.action.primary': 'palette.accent' } });
    expect([merged.name, merged.brand]).toEqual(['IZZY', 'izzy']);
    expect(mergeProposal(fresh, null)).toEqual(fresh);
  });

  // issue #97 finding 3: a cluster the developer added by hand (its id no fresh cluster has, none of its members a value
  // the scan finds: init.md's colour with a design-md member) is kept as it was saved, its decisions with it
  it('keeps a cluster added by hand, every field as saved, and drops a saved one whose values the scan still finds', () => {
    const fresh = clusterValues([web('dimension', '6px', '--radius-control'), web('color', '#f5c542', '--color-accent')]);
    const existing = structuredClone(fresh);
    const byHand: ProposalCluster = {
      id: 'color:#0a0b10',
      kind: 'color',
      section: 'palette',
      representative: '#0a0b10',
      members: [{ type: 'color', value: '#0a0b10', file: 'docs/brand.md', platform: 'design-md' }],
      proposedName: 'palette.ink',
      standardName: null,
      tier: 'primitive',
      approved: true,
      skip: false,
    };
    const skipped: ProposalCluster = { ...structuredClone(byHand), id: 'color:#0b0b11', representative: '#0b0b11', members: [{ ...byHand.members[0]!, value: '#0b0b11' }], proposedName: null, approved: false, skip: true };
    // a saved cluster under an id no fresh cluster has, but holding a value the scan finds: the scan's, not the developer's
    const regrouped: ProposalCluster = { ...structuredClone(fresh.clusters.find((c) => c.kind === 'color')!), id: 'color:#f5c543', representative: '#f5c543', approved: true };
    existing.clusters.push(byHand, skipped, regrouped);
    const merged = mergeProposal(fresh, existing);
    expect(merged.clusters.find((c) => c.id === byHand.id)).toEqual(byHand);
    expect(merged.clusters.find((c) => c.id === skipped.id)).toEqual(skipped);
    expect(merged.clusters.map((c) => c.id)).not.toContain(regrouped.id);
    expect(merged.clusters.map((c) => c.id).sort()).toEqual([...fresh.clusters.map((c) => c.id), byHand.id, skipped.id].sort());
    expect(() => parseProposal(JSON.stringify(merged))).not.toThrow(); // still one cluster per id
  });
});

// Review codex-1 F07: a cluster records where it came from ("origin": "scan" or "hand"); a version-1 proposal written
// before the key existed reads as unknown: kept like a hand-added one, reported like a scanned one. Values are test inputs.
describe('proposeAgain and provenance (F07)', () => {
  const ink: ProposalCluster = {
    id: 'color:#0a0b10',
    kind: 'color',
    section: 'palette',
    representative: '#0a0b10',
    members: [{ type: 'color', value: '#0a0b10', file: 'docs/brand.md', platform: 'design-md' }],
    proposedName: 'palette.ink',
    standardName: null,
    tier: 'primitive',
    approved: true,
    skip: false,
    origin: 'hand',
  };

  it('a fresh scan marks every cluster as scanned, and the reader takes the key or its absence', () => {
    const fresh = clusterValues([web('color', '#f5c542', '--color-accent')]);
    expect(fresh.clusters.map((c) => c.origin)).toEqual(['scan']);
    const { origin: _gone, ...older } = fresh.clusters[0]!;
    expect(parseProposal(JSON.stringify({ ...fresh, clusters: [older] })).clusters[0]!.origin).toBeUndefined();
    expect(() => parseProposal(JSON.stringify({ ...fresh, clusters: [{ ...older, origin: 'agent' }] }))).toThrow(PlanError);
  });

  it('a hand-added cluster keeps its members and origin when the scan now finds the same id', () => {
    const fresh = clusterValues([web('color', '#0a0b10', '--color-ink', 4)]);
    expect(fresh.clusters[0]!.id).toBe(ink.id);
    const { proposal, review } = proposeAgain(fresh, { ...fresh, clusters: [ink] });
    expect(proposal.clusters).toEqual([ink]);
    expect(review).toEqual([]);
  });

  it('an approved scanned cluster whose value left the code is surfaced, not kept approved', () => {
    const was = clusterValues([web('color', '#f5c542', '--color-accent')]);
    Object.assign(was.clusters[0]!, { approved: true, proposedName: 'palette.accent' });
    const { proposal, review } = proposeAgain(clusterValues([]), was);
    expect(proposal.clusters).toEqual([{ ...was.clusters[0]!, approved: false }]);
    expect(review).toEqual([expect.stringContaining('color:#f5c542')]);
    expect(review[0]).toContain('no longer finds');
    // an undecided or skipped one whose value left the code holds no decision to import: it goes
    for (const decided of [{ approved: false }, { approved: false, skip: true }]) {
      const gone = structuredClone(was);
      Object.assign(gone.clusters[0]!, decided);
      expect(proposeAgain(clusterValues([]), gone)).toEqual({ proposal: clusterValues([]), review: [] });
    }
  });

  it('a scanned cluster the developer deleted comes back as a new, undecided one', () => {
    const fresh = clusterValues([web('color', '#f5c542', '--color-accent')]);
    const { proposal } = proposeAgain(fresh, { ...fresh, clusters: [] });
    expect(proposal.clusters).toEqual(fresh.clusters);
    expect(proposal.clusters[0]).toMatchObject({ approved: false, skip: false, origin: 'scan' });
  });

  it('a name a hand-added cluster shares with a scanned one is reported at the propose step', () => {
    const fresh = clusterValues([web('color', '#f5c542', '--color-ink')]);
    expect(fresh.clusters[0]!.proposedName).toBe('palette.ink');
    const { review } = proposeAgain(fresh, { ...fresh, clusters: [ink] });
    expect(review).toEqual([expect.stringContaining('"palette.ink"')]);
    expect(review[0]).toContain('color:#0a0b10');
    expect(review[0]).toContain('color:#f5c542');
    // a token and a group holding another name collide too
    const group = { ...ink, proposedName: 'palette.ink.dark' };
    expect(proposeAgain(fresh, { ...fresh, clusters: [group] }).review).toEqual([expect.stringContaining('is a token and also a group')]);
  });

  it('a version-1 cluster without an origin keeps every member and decision, and is reported when the scan no longer finds it', () => {
    const { origin: _o, ...older } = ink;
    // the scan finds the same id: the saved members stay beside the scanned one, the decisions with them
    const fresh = clusterValues([web('color', '#0a0b10', '--color-ink', 4)]);
    const same = proposeAgain(fresh, { ...fresh, clusters: [older] });
    expect(same.proposal.clusters).toHaveLength(1);
    expect(same.proposal.clusters[0]).toMatchObject({ members: [...older.members, ...fresh.clusters[0]!.members], proposedName: 'palette.ink', approved: true });
    expect('origin' in same.proposal.clusters[0]!).toBe(false); // still unknown: izzy-ds doesn't guess it
    expect(same.review).toEqual([]);
    // the scan doesn't find it: kept as saved, approval included, and reported
    const gone = proposeAgain(clusterValues([]), { ...fresh, clusters: [older] });
    expect(gone.proposal.clusters).toEqual([older]);
    expect(gone.review).toEqual([expect.stringContaining('color:#0a0b10')]);
    // its values regrouped under another id: still kept, and reported
    const moved = { ...older, id: 'color:#0a0b11', representative: '#0a0b11', members: fresh.clusters[0]!.members };
    const regrouped = proposeAgain(fresh, { ...fresh, clusters: [moved] });
    expect(regrouped.proposal.clusters.map((c) => c.id).sort()).toEqual(['color:#0a0b10', 'color:#0a0b11']);
    // the fresh cluster suggests the same name from --color-ink, so the clash is reported too
    expect(regrouped.review).toEqual([expect.stringContaining('finds its values under another cluster'), expect.stringContaining('"palette.ink" is proposed by')]);
  });
});

describe('parseProposal', () => {
  const p = clusterValues([web('color', '#0a0b10', '--color-bg', 3), web('dimension', '1rem'), web('dimension', '5vw')]);

  it('round-trips', () => {
    expect(parseProposal(JSON.stringify(p))).toEqual(p);
  });

  it('refuses an unknown key, a cluster without kind, bad JSON and a poisoned key', () => {
    const expectInvalid = (text: string) => {
      let err: unknown;
      try {
        parseProposal(text);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
    };
    expectInvalid(JSON.stringify({ ...p, extra: 1 }));
    const noKind = structuredClone(p) as unknown as { clusters: Record<string, unknown>[] };
    delete noKind.clusters[0]!.kind;
    expectInvalid(JSON.stringify(noKind));
    expectInvalid('{');
    expectInvalid(JSON.stringify(p).replace('"appearances":{}', '"appearances":{"__proto__":{}}'));
  });

  it('refuses a deeply nested proposal.json as invalid, quickly', async () => {
    const depth = 100_000;
    const deep = `{"version":1,"x":${'['.repeat(depth)}${']'.repeat(depth)}}`;
    JSON.parse(deep); // valid JSON that V8 reads
    let err: unknown;
    const run = await leastOf(() => {
      try {
        parseProposal(deep);
      } catch (e) {
        err = e;
      }
    }, 1, 0);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    expect((err as PlanError).message).toContain('.izzy-ds/adoption/proposal.json');
    expect(run.cpu).toBeLessThan(500);
  }, limit(60_000));

  it('declares every key of each type', () => {
    expect([...PROPOSAL_KEYS].sort()).toEqual(Object.keys(p).sort());
    expect([...CLUSTER_KEYS].sort()).toEqual(Object.keys(p.clusters[0]!).sort());
    expect([...MEMBER_KEYS].sort()).toEqual(['file', 'line', 'name', 'platform', 'type', 'value']);
  });
});

describe('unmappedRequired', () => {
  it('lists the required standard names nothing maps yet', () => {
    const p = clusterValues([web('dimension', '6px', '--radius-control'), web('color', '#0a0b10', '--color-text')]);
    p.appearances = { light: { 'color.text.default': 'palette.text' } };
    const expected = [
      'color.action.primary',
      'color.border.control',
      'color.focus.ring',
      'color.status.error',
      'color.surface.page',
      'color.text.on-action',
      'size.target.web',
      'typography.body',
    ];
    expect(unmappedRequired(p, ['web'])).toEqual(expected);
    p.clusters.find((c) => c.id === 'dimension:6px')!.skip = true;
    expect(unmappedRequired(p, ['web'])).toEqual([...expected.slice(0, 6), 'radius.control', ...expected.slice(6)]);
  });
});

// Every attribute the page may carry, and what its value may hold.
function pageProblems(html: string): string[] {
  const problems: string[] = [];
  const allowedStyle = [/^background:#[0-9a-f]{6}$/, /^width:\d+(\.\d+)?px$/, /^font-family: (("(?:[^"\\<]|\\.)*"|serif|sans-serif|monospace|system-ui)(, )?)+$/];
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (['script', 'link', 'img', 'iframe', 'object', 'embed', 'base', 'form', 'a', 'svg'].includes(tag)) problems.push(`tag ${tag}`);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'style') {
          if (!allowedStyle.some((re) => re.test(v))) problems.push(`style ${v}`);
          // Inside a CSS string `url(` is only text (a font name); outside one it would load.
          const outsideStrings = v.replace(/"(?:[^"\\]|\\.)*"/g, '""');
          if (/url\(|@import|expression|image-set|\\/i.test(outsideStrings)) problems.push(`style loads ${v}`);
        } else if (!['class', 'lang', 'charset', 'name', 'content'].includes(k)) problems.push(`attribute ${k}`);
      }
    },
  });
  parser.write(html);
  parser.end();
  return problems;
}

describe('renderApprovalPage', () => {
  const members = [
    web('color', '#0a0b10', '--color-text-default', 1),
    web('color', '#f5c542', '--color-accent', 2),
    web('dimension', '6px', '--radius-control', 3),
    web('fontFamily', 'Inter', '--font-body', 4),
    web('dimension', '50%', '--width-half', 5),
  ];

  it('is static, shows standard names and the required names not mapped yet', () => {
    const p = clusterValues(members);
    const html = renderApprovalPage(p, ['web']);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/http/i);
    expect(pageProblems(html)).toEqual([]);
    const [clusterRows, required] = html.split('Required standard names not mapped yet') as [string, string];
    const rowOf = (id: string) => clusterRows.split('<li class="cluster">').find((r) => r.includes(`<code>${id}</code>`))!;
    expect(rowOf('color:#0a0b10')).toContain('<span class="standard">standard: color.text.default</span>');
    expect(rowOf('dimension:6px')).toContain('<span class="standard">standard: radius.control</span>');
    expect(rowOf('color:#f5c542')).not.toContain('class="standard"'); // no standard name, so no span
    expect([...required.matchAll(/<li><code>([^<]*)<\/code>/g)].map((m) => m[1])).toEqual(unmappedRequired(p, ['web']));
    expect(required).toContain('Running text'); // typography.body's purpose
    expect(html).not.toContain('All required standard names are mapped.');
    for (const bg of html.matchAll(/style="background:([^"]*)"/g)) expect(bg[1]).toMatch(/^#[0-9a-f]{6}$/);
    for (const s of ['Palette', 'Type', 'Spacing', 'Radius', 'Unclassified', 'Appearances', 'Unparsed']) expect(html).toContain(`<h2>${s}`);
    expect(html).toContain('src/styles.css');
    const font = clusterValues([web('fontFamily', '"Inter", sans-serif', '--font-body')]);
    expect(renderApprovalPage(font, ['web'])).toContain('style="font-family: &quot;Inter&quot;, sans-serif"');
  });

  it('says so when every required name is mapped', () => {
    const p = clusterValues([
      web('dimension', '6px', '--radius-control'),
      web('dimension', '24px', '--size-target-web'),
      web('typography', '{"fontFamily":"Inter","fontSize":{"value":16,"unit":"px"},"fontWeight":400,"letterSpacing":{"value":0,"unit":"px"},"lineHeight":1.5}', '--typography-body'),
    ]);
    const light: Record<string, string> = {};
    for (const n of ['color.text.default', 'color.text.on-action', 'color.surface.page', 'color.action.primary', 'color.border.control', 'color.focus.ring', 'color.status.error'])
      light[n] = 'palette.x';
    p.appearances = { light };
    expect(unmappedRequired(p, ['web'])).toEqual([]);
    expect(renderApprovalPage(p, ['web'])).toContain('All required standard names are mapped.');
  });

  it('escapes hostile names, values and files, and never lets them reach markup, a URL or CSS', () => {
    const hostile = '</style><script>alert(1)</script>"\'<x url(https://e.test/a) \u0000\u0007\u001b\u007f‮\ud800\u061c\u200b\u200d\u2060\u2064\ufeff\u00ad\u180e';
    const p = clusterValues([
      { type: 'color', value: '#0a0b10', name: hostile, file: `src/${hostile}.css`, line: 1, platform: 'web' },
      { type: 'fontFamily', value: `"Inter", ${hostile}`, name: '--font-body', file: 'a.css', platform: 'web' },
      { type: 'fontFamily', value: 'Evil</style>"; background: url(https://e.test/x)', name: '--font-x', file: 'a.css', platform: 'web' },
      { type: 'dimension', value: `url(https://e.test/${hostile})`, name: hostile, file: 'a.css', platform: 'web' },
      { type: 'color', value: `url(${hostile})`, name: 'x', file: 'a.css', platform: 'web' },
    ]);
    p.name = hostile;
    p.brand = hostile;
    p.appearances = { light: { [hostile]: hostile } };
    p.clusters[0]!.proposedName = hostile;
    const html = renderApprovalPage(p, ['web']);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;/style&gt;&lt;script&gt;');
    expect(pageProblems(html)).toEqual([]);
    expect(html).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‮\u061c\u200b-\u200f\u2060-\u206f\ufeff\u00ad\u180b-\u180f]/);
    for (const cp of ['061C', '200B', '200D', '2060', '2064', 'FEFF', '00AD', '180E']) expect(html).toContain(`[U+${cp}]`);
    expect(html).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    // Exactly one <style> element: ours.
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html.match(/<\/style>/g)).toHaveLength(1);
  });
});

// Review codex-2 H11: name clashes are found on the final cluster list of every proposal, the first one included.
describe('proposeAgain on a first proposal (H11)', () => {
  it('reports two fresh clusters that suggest one name', () => {
    // test inputs: one custom property name holding two colours in two files
    const fresh = clusterValues([
      { ...web('color', '#3366ff', '--brand', 1), file: 'src/a.css' },
      { ...web('color', '#ff3366', '--brand', 1), file: 'src/b.css' },
    ]);
    const named = fresh.clusters.filter((c) => c.proposedName !== null);
    expect(named.map((c) => c.proposedName)).toEqual([named[0]!.proposedName, named[0]!.proposedName]);
    const { review } = proposeAgain(fresh, null);
    expect(review).toEqual([`the name ${JSON.stringify(named[0]!.proposedName)} is proposed by ${named.map((c) => `cluster ${JSON.stringify(c.id)}`).join(' and ')}; rename or skip one`]);
  });
});

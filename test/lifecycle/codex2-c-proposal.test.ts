// Codex re-check, round 2, group c (R4-14): a saved font cluster carries its choices to the stack its members hold, never
// to whichever fresh cluster now has its old id. Every value below is a test input.
import { describe, expect, it } from 'vitest';
import { clusterValues, mergeProposal, parseProposal, proposeAgain, type Proposal, type ProposalCluster, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';

const font = (value: string, line: number): ProposalMember => ({ type: 'fontFamily', value, file: 'src/styles.css', line, platform: 'web' });
const TWO = '"Foo, Bar", serif'; // two families
const THREE = 'Foo, Bar, serif'; // three families
const LEGACY_ID = 'fontFamily:foo, bar, serif'; // the id both stacks shared before A4-15

// a saved cluster, approved and named, as a proposal written before A4-15 held it
function saved(id: string, members: ProposalMember[], name: string): ProposalCluster {
  return {
    id,
    kind: 'fontFamily',
    section: 'type',
    representative: id.slice('fontFamily:'.length),
    members,
    proposedName: name,
    standardName: null,
    tier: 'semantic',
    approved: true,
    skip: false,
  };
}
const proposal = (clusters: ProposalCluster[]): Proposal => ({ version: 1, name: null, brand: null, clusters, unparsed: [], appearances: {} });
const byStack = (p: Proposal, stack: string) => p.clusters.find((c) => c.members.some((m) => m.value === stack))!;
// the scanned cluster of a stack, beside a legacy one kept under `<id> (saved)` (H09)
const scannedStack = (p: Proposal, stack: string) => p.clusters.find((c) => !c.id.includes(' (saved') && c.members.some((m) => m.value === stack))!;

describe('mergeProposal and font stacks (R4-14)', () => {
  it('the approval of the quoted two-family stack stays with it, not with the three-family stack that now has the legacy id', () => {
    const existing = proposal([saved(LEGACY_ID, [font(TWO, 1)], 'font.body')]);
    const fresh = clusterValues([font(TWO, 1), font(THREE, 2)]);
    expect(byStack(fresh, THREE).id).toBe(LEGACY_ID); // the case the finding names
    const merged = mergeProposal(fresh, existing);
    expect(byStack(merged, TWO)).toMatchObject({ approved: true, proposedName: 'font.body' });
    expect(byStack(merged, THREE)).toMatchObject({ approved: false });
    expect(byStack(merged, THREE).proposedName).not.toBe('font.body');
  });

  it('a saved cluster whose members now split over two stacks carries its approval to neither', () => {
    const existing = proposal([saved(LEGACY_ID, [font(TWO, 1), font(THREE, 2)], 'font.body')]);
    const merged = mergeProposal(clusterValues([font(TWO, 1), font(THREE, 2)]), existing);
    expect(scannedStack(merged, TWO).approved).toBe(false);
    expect(scannedStack(merged, THREE).approved).toBe(false);
    expect(merged.clusters.find((c) => c.id === `${LEGACY_ID} (saved)`)).toMatchObject({ approved: true, proposedName: 'font.body' }); // H09: kept
  });

  it('a split cluster and a whole one claiming one stack: that stack asks again', () => {
    const existing = proposal([
      saved(LEGACY_ID, [font(TWO, 1), font(THREE, 2)], 'font.body'),
      saved('fontFamily:"foo, bar", serif', [font(TWO, 3)], 'font.heading'),
    ]);
    const merged = mergeProposal(clusterValues([font(TWO, 1), font(THREE, 2)]), existing);
    expect(scannedStack(merged, TWO).approved).toBe(false);
  });

  it('a cluster saved with today’s id still carries its choices', () => {
    const fresh = clusterValues([font(TWO, 1), font(THREE, 2)]);
    const existing = structuredClone(fresh);
    for (const c of existing.clusters) Object.assign(c, { approved: true, proposedName: `font.${c.members[0]!.line}` });
    const merged = mergeProposal(fresh, existing);
    expect(byStack(merged, TWO)).toMatchObject({ approved: true, proposedName: 'font.1' });
    expect(byStack(merged, THREE)).toMatchObject({ approved: true, proposedName: 'font.2' });
  });

  // Review codex-2 H09: a cluster of an older proposal (no origin) is never dropped. When the scan now gives its id to a
  // cluster of other values and its decisions don't carry over, it is kept under `<its id> (saved)` (then ` (saved 2)`,
  // … while that is taken too), with its values, name and approval, and the review names both ids.
  it('keeps a legacy cluster whose id the scan now gives another stack, under a distinct id, and lists both', () => {
    const existing = proposal([saved(LEGACY_ID, [font(TWO, 1)], 'font.body')]);
    const fresh = clusterValues([font(THREE, 2)]);
    expect(fresh.clusters.map((c) => c.id)).toEqual([LEGACY_ID]);
    const { proposal: merged, review } = proposeAgain(fresh, existing);
    const kept = byStack(merged, TWO);
    expect(kept).toMatchObject({ id: `${LEGACY_ID} (saved)`, approved: true, proposedName: 'font.body', members: [font(TWO, 1)] });
    expect(kept.origin).toBeUndefined();
    expect(byStack(merged, THREE)).toMatchObject({ id: LEGACY_ID, approved: false });
    expect(review.join('\n')).toContain(`cluster ${JSON.stringify(`${LEGACY_ID} (saved)`)}`);
    expect(review.join('\n')).toContain(`cluster ${JSON.stringify(LEGACY_ID)}`);
    // the result is a valid proposal file (ids unique), and proposing again keeps it as it is
    const written = JSON.stringify(merged);
    expect(() => parseProposal(written)).not.toThrow();
    const again = proposeAgain(fresh, parseProposal(written)).proposal;
    expect(again.clusters.map((c) => [c.id, c.approved, c.proposedName])).toEqual(merged.clusters.map((c) => [c.id, c.approved, c.proposedName]));
  });

  it('keeps a split legacy cluster too, and takes the next suffix when "(saved)" is taken', () => {
    const existing = proposal([saved(LEGACY_ID, [font(TWO, 1), font(THREE, 2)], 'font.body'), saved(`${LEGACY_ID} (saved)`, [font('Baz, serif', 3)], 'font.mono')]);
    const { proposal: merged } = proposeAgain(clusterValues([font(TWO, 1), font(THREE, 2), font('Baz, serif', 3)]), existing);
    const kept = merged.clusters.find((c) => c.id === `${LEGACY_ID} (saved 2)`);
    expect(kept).toMatchObject({ approved: true, proposedName: 'font.body' });
    expect(new Set(merged.clusters.map((c) => c.id)).size).toBe(merged.clusters.length);
  });
});

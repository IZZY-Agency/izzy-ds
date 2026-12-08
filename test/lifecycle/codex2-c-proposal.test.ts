// Codex re-check, round 2, group c (R4-14): a saved font cluster carries its choices to the stack its members hold, never
// to whichever fresh cluster now has its old id. Every value below is a test input.
import { describe, expect, it } from 'vitest';
import { clusterValues, mergeProposal, type Proposal, type ProposalCluster, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';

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
    expect(byStack(merged, TWO).approved).toBe(false);
    expect(byStack(merged, THREE).approved).toBe(false);
  });

  it('a split cluster and a whole one claiming one stack: that stack asks again', () => {
    const existing = proposal([
      saved(LEGACY_ID, [font(TWO, 1), font(THREE, 2)], 'font.body'),
      saved('fontFamily:"foo, bar", serif', [font(TWO, 3)], 'font.heading'),
    ]);
    const merged = mergeProposal(clusterValues([font(TWO, 1), font(THREE, 2)]), existing);
    expect(byStack(merged, TWO).approved).toBe(false);
  });

  it('a cluster saved with today’s id still carries its choices', () => {
    const fresh = clusterValues([font(TWO, 1), font(THREE, 2)]);
    const existing = structuredClone(fresh);
    for (const c of existing.clusters) Object.assign(c, { approved: true, proposedName: `font.${c.members[0]!.line}` });
    const merged = mergeProposal(fresh, existing);
    expect(byStack(merged, TWO)).toMatchObject({ approved: true, proposedName: 'font.1' });
    expect(byStack(merged, THREE)).toMatchObject({ approved: true, proposedName: 'font.2' });
  });
});

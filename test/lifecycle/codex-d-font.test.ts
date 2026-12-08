// Codex review A4-15: a font stack's cluster keeps its family boundaries. `"Foo, Bar", serif` (two families) and
// `Foo, Bar, serif` (three) are two clusters with two ids; a stack with no comma or quote in a family keeps its plain id.
import { describe, expect, it } from 'vitest';
import { clusterValues, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';

// test inputs: font stacks as a stylesheet writes them
const font = (value: string, name: string): ProposalMember => ({ type: 'fontFamily', value, name, file: 'src/styles.css', platform: 'web' });

describe('font clusters keep family boundaries (A4-15)', () => {
  it('puts a quoted family holding a comma and the same text unquoted in two clusters', () => {
    const p = clusterValues([font('"Foo, Bar", serif', '--font-a'), font('Foo, Bar, serif', '--font-b')]);
    const fonts = p.clusters.filter((c) => c.members[0]!.type === 'fontFamily');
    expect(fonts).toHaveLength(2);
    expect(new Set(fonts.map((c) => c.id)).size).toBe(2);
    expect(fonts.map((c) => c.members.map((m) => m.name))).toEqual(expect.arrayContaining([['--font-a'], ['--font-b']]));
  });

  it('keeps the plain id of a stack whose families hold no comma or quote, and still merges spellings of it', () => {
    const p = clusterValues([font('Inter, system-ui, sans-serif', '--font-a'), font("'Inter', system-ui, sans-serif", '--font-b')]);
    const fonts = p.clusters.filter((c) => c.members[0]!.type === 'fontFamily');
    expect(fonts).toHaveLength(1);
    expect(fonts[0]!.representative).toBe('inter, system-ui, sans-serif');
  });
});

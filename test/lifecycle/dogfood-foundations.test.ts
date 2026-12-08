// Example finding 4 (the IZZY example app, 2026-12-04). The scaffold writes the seven foundation specs the design lists
// (docs/design/2026-10-26-izzy-ds-design.md, section 5: color, typography, spacing, motion, elevation, accessibility,
// i18n). Their token lines held escaped backticks ("on a \`color.action.primary\` fill"): a kit-authored purpose's code
// span was escaped as untrusted text. Invariant: a purpose's code spans render as code spans, and every other character
// is still escaped as markdownInline escapes it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STANDARD_TOKENS } from '../../src/core/standard-tokens.js';
import { FOUNDATIONS, renderFoundation, purposeMarkdown } from '../../src/lifecycle/foundations.js';

const TEMPLATES = path.join(import.meta.dirname, '../../templates/foundations');

describe('example finding 4: foundation specs', () => {
  it('are the seven the design lists', () => {
    expect([...FOUNDATIONS]).toEqual(['color', 'typography', 'spacing', 'motion', 'elevation', 'accessibility', 'i18n']);
  });

  it('render a purpose code span as a code span, never as an escaped backtick', () => {
    for (const f of FOUNDATIONS) {
      const text = renderFoundation(fs.readFileSync(path.join(TEMPLATES, `${f}.md`), 'utf8'), f, ['web', 'ios', 'android']);
      expect(text, f).not.toContain('\\`');
    }
    const withCode = STANDARD_TOKENS.filter((t) => t.purpose.includes('`'));
    expect(withCode.length).toBeGreaterThan(0);
  });

  it('keeps escaping every other Markdown character outside the code spans', () => {
    expect(purposeMarkdown('Text on a `color.action.primary` fill')).toBe('Text on a `color.action.primary` fill');
    expect(purposeMarkdown('a *b* `c*d` [e]')).toBe('a \\*b\\* `c*d` \\[e\\]');
    expect(purposeMarkdown('an odd ` backtick')).toBe('an odd \\` backtick');
    expect(purposeMarkdown('- `x` first')).toBe('\\- `x` first');
  });
});

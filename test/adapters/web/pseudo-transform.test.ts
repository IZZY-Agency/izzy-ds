// Inputs are test inputs except where noted.
import { describe, expect, it } from 'vitest';
import { CLOSE, OPEN, pseudoString } from '../../../src/adapters/web/pseudo/transform.js';

describe('pseudoString', () => {
  it('brackets, maps letters and pads by 40%', () => {
    expect(pseudoString('Name')).toBe('⟦Ñåɱé Ñ⟧');
    expect(OPEN).toBe('⟦');
    expect(CLOSE).toBe('⟧');
  });
  it('keeps placeholders and does not count them', () => {
    // real string: izzy.agency footer.copyright; the pad takes letters only
    expect(pseudoString('© {year} izzy.agency')).toBe('⟦© {year} îžžý.åĝéñçý îžžýå⟧');
  });
  it('transforms ICU plural branches and protects keywords and #', () => {
    expect(pseudoString('{count, plural, one {# day} other {# days}}')).toBe('⟦{count, plural, one {# ðåý} other {# ðåýš}} ðåý⟧');
  });
  it('keeps markup', () => {
    expect(pseudoString('Hello <strong>world</strong>')).toMatch(/^⟦Ĥéļļö <strong>ŵöŕļð<\/strong> .+⟧$/);
  });
  it('keeps {{}}, printf and entities', () => {
    const mixed = pseudoString('{{name}} joined, %s items, Tom &amp; Jerry');
    expect(mixed).toContain('{{name}}');
    expect(mixed).toContain('%s');
    expect(mixed).toContain('&amp;');
  });
  it('keeps positional printf, %% and typed ICU arguments', () => {
    const s = pseudoString('%1$s of 100%% on {when, date, short}');
    expect(s).toContain('%1$s');
    expect(s).toContain('100%%');
    expect(s).toContain('{when, date, short}');
  });
  it('keeps select keywords and selectors', () => {
    const s = pseudoString('{g, select, male {He} other {They}}');
    expect(s).toContain('{g, select, male {Ĥé} other {Ţĥéý}}');
  });
  it('leaves the empty string empty', () => {
    expect(pseudoString('')).toBe('');
  });
  it('is deterministic', () => {
    expect(pseudoString('Save changes')).toBe(pseudoString('Save changes'));
  });
  it('treats an unmatched brace as text', () => {
    expect(pseudoString('a { b')).toMatch(/^⟦å \{ ƀ .*⟧$/);
  });
  it('builds the pad from letters only', () => {
    const out = pseudoString("Use '{' or # : \"x\" here");
    const pad = out.slice(out.lastIndexOf(' ') + 1, -1);
    expect(pad).toMatch(/^\p{L}+$/u);
  });
  it('copies an apostrophe-quoted brace verbatim', () => {
    const out = pseudoString("Use '{' to open");
    expect(out).toContain("'{'");
    expect(out.startsWith("⟦Ûšé '{' ")).toBe(true);
    expect(out.endsWith('⟧')).toBe(true);
    expect(out.slice(out.lastIndexOf("'") + 1)).not.toContain("'");
    expect(pseudoString("Use '{' or '}' here")).toContain("'{' ö");
    expect(pseudoString("Use '{' or '}' here")).toContain("'}' ĥéŕé");
  });
  it('copies a quoted span and a doubled apostrophe verbatim, and transforms a plain apostrophe', () => {
    expect(pseudoString("a '{x}' b")).toContain("'{x}'");
    expect(pseudoString("it''s")).toContain("''");
    expect(pseudoString("don't")).toMatch(/^⟦ðöñ'ţ /);
  });
  it('expands by 40% of the unprotected characters', () => {
    const src = 'Hello <b>world</b> and {x} more text here, long enough to expand';
    const protectedLen = '<b>'.length + '</b>'.length + '{x}'.length;
    const n = [...src].length - protectedLen;
    const out = pseudoString(src);
    // brackets (2) + the pad's space (1) + k - 1 pad letters = k + 2
    expect([...out].length).toBe([...src].length + Math.ceil(0.4 * n) + 2);
  });
});

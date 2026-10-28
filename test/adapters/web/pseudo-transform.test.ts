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
    expect(pseudoString('© {year} izzy.agency')).toBe('⟦© {year} îžžý.åĝéñçý ©îžžý⟧'); // real string: izzy.agency footer.copyright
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
});

// Every string below is a test input: UI copy written for these tests, not taken from any project. Invisible code
// points (U+FE0F, U+200D, U+20E3) are written as escapes.
import { describe, expect, it } from 'vitest';
import { COPY_RULE, copyTellMessage, copyTells, type CopyTell } from '../../src/check/copy-tells.js';

const kinds = (text: string) => copyTells(text).map((t) => t.kind);
const bang = (index: number, match: string): CopyTell => ({ kind: 'exclamation', index, match });

describe('copyTells: emoji', () => {
  it('finds an emoji at its UTF-16 offset', () => {
    expect(copyTells('🏠 Home')).toEqual([{ kind: 'emoji', index: 0, match: '🏠' }]);
  });

  it('gives one emoji tell for a sparkle, a variation-selector sign, a keycap and a flag', () => {
    expect(copyTells('New ✨')).toEqual([{ kind: 'emoji', index: 4, match: '✨' }]);
    expect(copyTells('\u26A0\uFE0F Error')).toEqual([{ kind: 'emoji', index: 0, match: '\u26A0\uFE0F' }]);
    expect(copyTells('Press 1\uFE0F\u20E3')).toEqual([{ kind: 'emoji', index: 6, match: '1\uFE0F\u20E3' }]);
    expect(copyTells('🇫🇷 Français')).toEqual([{ kind: 'emoji', index: 0, match: '🇫🇷' }]);
  });

  it('gives a ZWJ sequence one tell, whose match is the whole sequence', () => {
    expect(copyTells('👩\u200D💻 Dev')).toEqual([{ kind: 'emoji', index: 0, match: '👩\u200D💻' }]);
  });

  it('passes symbols that are not emoji', () => {
    for (const text of ['© 2026', 'Terms®', 'Pro™', 'A → B', '✓ Saved', '• item', '\u26A0 bare']) {
      expect(copyTells(text), text).toEqual([]);
    }
  });
});

describe('copyTells: exclamation marks', () => {
  it('finds one mark at its offset', () => {
    expect(copyTells('Done!')).toEqual([bang(4, '!')]);
  });

  it('gives a run of the same mark one tell', () => {
    expect(copyTells('Wow!!')).toEqual([bang(3, '!!')]);
  });

  it('gives an inverted mark and a closing mark a tell each', () => {
    expect(copyTells('¡Hola!')).toEqual([bang(0, '¡'), bang(5, '!')]);
  });

  it('splits a run where the mark changes', () => {
    expect(copyTells('No!\u203C')).toEqual([bang(2, '!'), bang(3, '\u203C')]);
  });

  it('counts the fullwidth mark and a bare double mark as exclamations, not emoji', () => {
    expect(copyTells('Ｈｉ\uFF01')).toEqual([bang(2, '\uFF01')]);
    expect(copyTells('Really\u203C')).toEqual([bang(6, '\u203C')]);
  });

  it('counts the small, vertical and question-exclamation marks', () => {
    expect(copyTells('Hi\uFE57')).toEqual([bang(2, '\uFE57')]);
    expect(copyTells('Hi\uFE15')).toEqual([bang(2, '\uFE15')]);
    expect(copyTells('Why\u2048')).toEqual([bang(3, '\u2048')]);
    expect(copyTells('Hi\uFE57\uFE57')).toEqual([bang(2, '\uFE57\uFE57')]);
  });

  it('counts \u203C\uFE0F and \u2049\uFE0F (with U+FE0F), which are RGI emoji, as one exclamation tell and no emoji tell', () => {
    expect(copyTells('Really\u203C\uFE0F')).toEqual([bang(6, '\u203C\uFE0F')]);
    expect(kinds('What\u2049\uFE0F')).toEqual(['exclamation']);
  });

  it('keeps a U+FE0F after each mark inside its run', () => {
    expect(copyTells('No\u203C\uFE0F\u203C\uFE0F')).toEqual([bang(2, '\u203C\uFE0F\u203C\uFE0F')]);
    expect(copyTells('No\u203C\u203C\uFE0F')).toEqual([bang(2, '\u203C\u203C\uFE0F')]);
    expect(copyTells('No\u203C\uFE0F!')).toEqual([bang(2, '\u203C\uFE0F'), bang(4, '!')]);
  });

  it('passes a ! that is markup: a Markdown image and an HTML comment or doctype', () => {
    expect(copyTells('![Logo](/logo.png)')).toEqual([]);
    expect(copyTells('<!-- note -->')).toEqual([]);
    expect(copyTells('<!DOCTYPE html>')).toEqual([]);
  });

  it('still finds the marks of the copy around markup', () => {
    expect(copyTells('Look!![Logo](/logo.png)')).toEqual([bang(4, '!')]);
    expect(copyTells('Hi! <!-- note -->')).toEqual([bang(2, '!')]);
  });
});

describe('copyTells: order', () => {
  it('gives the tells in text order', () => {
    expect(copyTells('🚀 Launch now!!')).toEqual([
      { kind: 'emoji', index: 0, match: '🚀' },
      bang(13, '!!'),
    ]);
    expect(kinds('Go! 🎉')).toEqual(['exclamation', 'emoji']);
  });

  it('gives plain copy no tell', () => {
    expect(copyTells('Save changes')).toEqual([]);
    expect(copyTells('')).toEqual([]);
  });
});

describe('COPY_RULE and copyTellMessage', () => {
  const where = '"/nav/home" (en)';

  it('names each kind without a platform prefix', () => {
    expect(COPY_RULE).toEqual({ emoji: 'copy-emoji', exclamation: 'copy-exclamation' });
  });

  it('words one tell', () => {
    expect(copyTellMessage([{ kind: 'emoji', index: 0, match: '🚀' }], where)).toBe(
      `"/nav/home" (en) has an emoji ("🚀"): say it in words, or use an icon from the project's icon set`,
    );
    expect(copyTellMessage([bang(4, '!')], where)).toBe('"/nav/home" (en) has an exclamation mark ("!"): state it plainly');
  });

  it('words several tells of one kind, each match quoted', () => {
    expect(copyTellMessage(copyTells('🚀 Go 🎉'), where)).toBe(
      `"/nav/home" (en) has 2 emoji ("🚀", "🎉"): say them in words, or use icons from the project's icon set`,
    );
    expect(copyTellMessage(copyTells('Done! Thanks!'), where)).toBe(
      '"/nav/home" (en) has 2 exclamation marks ("!", "!"): state them plainly',
    );
  });

  it('refuses no tells, and tells of two kinds', () => {
    expect(() => copyTellMessage([], where)).toThrow('copyTellMessage needs at least one tell, all of one kind');
    expect(() => copyTellMessage(copyTells('🚀 Go!'), where)).toThrow('copyTellMessage needs at least one tell, all of one kind');
  });
});

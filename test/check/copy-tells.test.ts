// Every string below is a test input: UI copy written for these tests, not taken from any project.
import { describe, expect, it } from 'vitest';
import { COPY_RULE, copyTellMessage, copyTells } from '../../src/check/copy-tells.js';

const kinds = (text: string) => copyTells(text).map((t) => t.kind);

describe('copyTells: emoji', () => {
  it('finds an emoji at its UTF-16 offset', () => {
    expect(copyTells('🏠 Home')).toEqual([{ kind: 'emoji', index: 0, match: '🏠' }]);
  });

  it('gives one emoji tell for a sparkle, a variation-selector sign, a keycap and a flag', () => {
    expect(copyTells('New ✨')).toEqual([{ kind: 'emoji', index: 4, match: '✨' }]);
    expect(copyTells('⚠️ Error')).toEqual([{ kind: 'emoji', index: 0, match: '⚠️' }]);
    expect(copyTells('Press 1️⃣')).toEqual([{ kind: 'emoji', index: 6, match: '1️⃣' }]);
    expect(copyTells('🇫🇷 Français')).toEqual([{ kind: 'emoji', index: 0, match: '🇫🇷' }]);
  });

  it('gives a ZWJ sequence one tell, whose match is the whole sequence', () => {
    expect(copyTells('👩‍💻 Dev')).toEqual([{ kind: 'emoji', index: 0, match: '👩‍💻' }]);
  });

  it('passes symbols that are not emoji', () => {
    for (const text of ['© 2026', 'Terms®', 'Pro™', 'A → B', '✓ Saved', '• item', '⚠ bare']) {
      expect(copyTells(text), text).toEqual([]);
    }
  });
});

describe('copyTells: exclamation marks', () => {
  it('finds one mark at its offset', () => {
    expect(copyTells('Done!')).toEqual([{ kind: 'exclamation', index: 4, match: '!' }]);
  });

  it('gives a run of the same mark one tell', () => {
    expect(copyTells('Wow!!')).toEqual([{ kind: 'exclamation', index: 3, match: '!!' }]);
  });

  it('gives an inverted mark and a closing mark a tell each', () => {
    expect(copyTells('¡Hola!')).toEqual([
      { kind: 'exclamation', index: 0, match: '¡' },
      { kind: 'exclamation', index: 5, match: '!' },
    ]);
  });

  it('splits a run where the mark changes', () => {
    expect(copyTells('No!‼')).toEqual([
      { kind: 'exclamation', index: 2, match: '!' },
      { kind: 'exclamation', index: 3, match: '‼' },
    ]);
  });

  it('counts the fullwidth mark and a bare double mark as exclamations, not emoji', () => {
    expect(copyTells('Ｈｉ！')).toEqual([{ kind: 'exclamation', index: 2, match: '！' }]);
    expect(copyTells('Really‼')).toEqual([{ kind: 'exclamation', index: 6, match: '‼' }]);
  });

  it('counts ‼️ and ⁉️ (with U+FE0F), which are RGI emoji, as one exclamation tell and no emoji tell', () => {
    expect(kinds('Really‼️')).toEqual(['exclamation']);
    expect(copyTells('Really‼️')).toEqual([{ kind: 'exclamation', index: 6, match: '‼' }]);
    expect(kinds('What⁉️')).toEqual(['exclamation']);
  });
});

describe('copyTells: order', () => {
  it('gives the tells in text order', () => {
    expect(copyTells('🚀 Launch now!!')).toEqual([
      { kind: 'emoji', index: 0, match: '🚀' },
      { kind: 'exclamation', index: 13, match: '!!' },
    ]);
    expect(kinds('Go! 🎉')).toEqual(['exclamation', 'emoji']);
  });

  it('gives plain copy no tell', () => {
    expect(copyTells('Save changes')).toEqual([]);
    expect(copyTells('')).toEqual([]);
  });
});

describe('COPY_RULE and copyTellMessage', () => {
  it('names each kind without a platform prefix', () => {
    expect(COPY_RULE).toEqual({ emoji: 'copy-emoji', exclamation: 'copy-exclamation' });
  });

  it('gives the two messages', () => {
    const where = '"/nav/home" (en)';
    expect(copyTellMessage({ kind: 'emoji', index: 0, match: '🏠' }, where)).toBe(
      `"/nav/home" (en) has an emoji ("🏠"): say it in words, or use an icon from the project's icon set`,
    );
    expect(copyTellMessage({ kind: 'exclamation', index: 4, match: '!!' }, where)).toBe(
      '"/nav/home" (en) has an exclamation mark ("!!"): state it plainly',
    );
  });
});

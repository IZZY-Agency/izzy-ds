// Inputs are test inputs.
import { describe, expect, it } from 'vitest';
import { hardCoded, pseudoPresent, type TextItem } from '../../../src/adapters/web/pseudo/classify.js';

const t = (text: string, where = 'p'): TextItem => ({ kind: 'text', text, where });
const a = (text: string): TextItem => ({ kind: 'attr', text, where: 'attr:alt@img' });

describe('hardCoded', () => {
  it('passes pseudo text', () => expect(hardCoded([t('⟦Ñåɱé Ñ⟧')])).toEqual([]));
  it('flags plain text', () => expect(hardCoded([t('Save')])).toHaveLength(1));
  it('ignores numbers and symbols', () => expect(hardCoded([t('2026 — 99.97%')])).toEqual([]));
  it('flags text outside brackets', () => expect(hardCoded([t('⟦Ñåɱé Ñ⟧ Save')])).toHaveLength(1));
  it('follows a pseudo string split across nodes', () => {
    expect(hardCoded([t('⟦Ĥéļļö '), t('ŵöŕļð⟧')])).toEqual([]);
  });
  it('flags text after a closed span', () => {
    expect(hardCoded([t('⟦Ĥéļļö '), t('ŵöŕļð⟧'), t('Save')]).map((i) => i.text)).toEqual(['Save']);
  });
  it('an attr never opens or closes the text state', () => {
    expect(hardCoded([t('⟦Ĥéļļö '), a('⟦Ñ⟧'), t('ŵöŕļð⟧')])).toEqual([]);
    expect(hardCoded([t('⟦Ĥéļļö '), a('plain'), t('ŵöŕļð⟧')]).map((i) => i.text)).toEqual(['plain']);
    expect(hardCoded([a('⟦Ĥéļļö '), t('Save')]).map((i) => i.text)).toEqual(['Save']);
  });
});

describe('pseudoPresent', () => {
  it('is false without any bracket', () => expect(pseudoPresent([t('Save')])).toBe(false));
  it('is true when one item has one', () => expect(pseudoPresent([t('Save'), t('⟦Ñåɱé Ñ⟧')])).toBe(true));
});

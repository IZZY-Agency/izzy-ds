import { describe, expect, it } from 'vitest';
import { kotlinSymbolKey, splitKotlin } from '../../../src/adapters/android/kotlin-text.js';

// All sources below are test inputs.
describe('splitKotlin', () => {
  it('blanks comments and keeps offsets and newlines', () => {
    const src = 'val a = 1 // DsColor.x\n/* DsSpace.y\n/* nested */ still */ val b = 2\n';
    const { code, comments } = splitKotlin(src);
    expect(code).toHaveLength(src.length);
    expect(code.split('\n')).toHaveLength(src.split('\n').length);
    expect(code).not.toContain('DsColor');
    expect(code).not.toContain('DsSpace');
    expect(code).toContain('val b = 2');
    expect(comments).toEqual([
      { text: '// DsColor.x', line: 1 },
      { text: '/* DsSpace.y\n/* nested */ still */', line: 2 },
    ]);
  });
  it('blanks string, raw string and char contents but keeps ${} code', () => {
    const code = splitKotlin('val a = "DsColor.x ${DsSpace.y} \\" DsRadius.z"\nval c = \'"\'\nval d = DsOk.v').code;
    expect(code).not.toContain('DsColor');
    expect(code).not.toContain('DsRadius');
    expect(code).toContain('DsSpace.y');
    expect(code).toContain('DsOk.v');
    const raw = splitKotlin('val r = """\nDsColor.q "quoted" ${DsSpace.w}\n"""\nval e = DsEnd.v').code;
    expect(raw).not.toContain('DsColor');
    expect(raw).toContain('DsSpace.w');
    expect(raw).toContain('DsEnd.v');
  });
  it('handles braces and strings nested inside templates', () => {
    const code = splitKotlin('val a = "x ${ f { DsA.b } + "inner DsHidden.c" } DsAlso.d"\nval z = DsZ.z').code;
    expect(code).toContain('DsA.b');
    expect(code).not.toContain('DsHidden');
    expect(code).not.toContain('DsAlso');
    expect(code).toContain('DsZ.z');
  });
  it('keeps backticked identifiers as code', () => {
    expect(splitKotlin('val a = DsColor.`is`\n').code).toContain('DsColor.`is`');
  });
});

describe('kotlinSymbolKey', () => {
  it('removes every backtick', () => {
    expect(kotlinSymbolKey('DsColor.`is`')).toBe('DsColor.is');
    expect(kotlinSymbolKey('DsSpace.inlineMd')).toBe('DsSpace.inlineMd');
    expect(kotlinSymbolKey('`a`.`b`')).toBe('a.b');
  });
});

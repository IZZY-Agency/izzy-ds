// The scanner of the example's Swift sources (swift-strings.ts). Every source here is a test input.
import { describe, expect, it } from 'vitest';
import { scanSwift } from './swift-strings.js';

const values = (text: string) => scanSwift(text, 'Test.swift').literals.map((l) => l.value);

describe('scanSwift', () => {
  it.each([
    ['a label holding " //"', 'Text("BLOG // all of it")', ['BLOG // all of it']],
    ['a label holding "/*"', 'Text("a /* b") + Text("c */ d")', ['a /* b', 'c */ d']],
    ['a comment holding a quote', '// say "hi\nText("BLOG") // it\'s "here"', ['BLOG']],
    ['a block comment holding a quote', '/* "one */ Text("BLOG")', ['BLOG']],
    ['a nested block comment', '/* a /* "b" */ "c" */ Text("BLOG")', ['BLOG']],
    ['an escaped quote', 'Text("a \\"b\\" c")', ['a "b" c']],
    ['escapes', 'Text("a\\\\")\nText("\\u{e9}\\t\\n")', ['a\\', '\u00e9\t\n']],
    ['an empty literal', 'let email = ""\nText("BLOG")', ['', 'BLOG']],
  ])('%s', (_what, text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps every position: comments become spaces, and the masked text has no literal content', () => {
    const text = 'a /* x\ny */ Text("table: 1") // z\nb';
    const { code, masked, literals } = scanSwift(text, 'Test.swift');
    expect(code).toBe('a     \n     Text("table: 1")     \nb');
    expect(masked).toBe('a     \n     Text("        ")     \nb');
    expect(literals).toEqual([{ value: 'table: 1', start: 17, line: 2 }]);
  });

  it.each([
    ['a multi-line literal', 'let x = 1\nText("""\n    Everything\n    """)', 'Test.swift:2: a multi-line string literal'],
    ['a raw literal', 'Text(#"Everything"#)', 'Test.swift:1: a raw string literal'],
    ['a raw multi-line literal', 'Text(##"""\nEverything\n"""##)', 'Test.swift:1: a raw string literal'],
    ['interpolation', 'Text("\\(count) services")', 'Test.swift:1: a string with interpolation'],
    ['a literal that does not end on its line', 'Text("Everything\n")', 'Test.swift:1: a string that does not end on its line'],
    ['a comment that does not end', '/* a /* b */', 'Test.swift:1: a comment that does not end'],
    ['an unknown escape', 'Text("a\\q")', 'Test.swift:1: an unknown escape'],
  ])('refuses %s, with its file and line', (_what, text, message) => {
    expect(() => scanSwift(text, 'Test.swift')).toThrow(message);
  });
});

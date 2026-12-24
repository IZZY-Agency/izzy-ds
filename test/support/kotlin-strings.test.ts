// The scanner of the example's Kotlin sources (kotlin-strings.ts). Every source here is a test input.
import { describe, expect, it } from 'vitest';
import { scanKotlin } from './kotlin-strings.js';

const values = (text: string) => scanKotlin(text, 'Test.kt').literals.map((l) => l.value);

describe('scanKotlin', () => {
  it.each([
    ['a label holding " //"', 'Text("BLOG // all of it")', ['BLOG // all of it']],
    ['a label holding "/*"', 'Text("a /* b") + Text("c */ d")', ['a /* b', 'c */ d']],
    ['a comment holding a quote', '// say "hi\nText("BLOG") // it\'s "here"', ['BLOG']],
    ['a line comment holding "/*"', '// a /* b\nText("BLOG")', ['BLOG']],
    ['a block comment holding a quote and "//"', '/** say "hi // */ Text("BLOG")', ['BLOG']],
    ['a block comment in a block comment', '/* a /* "b" */ "c" */ Text("BLOG")', ['BLOG']],
    ['the shortest block comment', '/**/ Text("BLOG")', ['BLOG']],
    ['a division', 'val half = width / 2\nText("BLOG")', ['BLOG']],
    ['an escaped quote', 'Text("a \\"b\\" c")', ['a "b" c']],
    ['escapes', 'Text("a\\\\")\nText("\\u00e9\\t\\n\\$name")', ['a\\', '\u00e9\t\n$name']],
    ['an empty literal', 'val email = ""\nText("BLOG")', ['', 'BLOG']],
    // review 1, 15: a dollar sign that starts no template is text
    ['a dollar sign at the end', 'Text("25$")', ['25$']],
    ['dollar signs before a digit, a space and another one', 'Text("$25, $ 25, 25$$")', ['$25, $ 25, 25$$']],
    ['Windows line ends', '// note\r\nText("BLOG") // one\r\nText("ABOUT")\r\n', ['BLOG', 'ABOUT']],
  ])('%s', (_what, text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps every position: comments become spaces, and the masked text has no literal content', () => {
    const text = 'a // x "y"\n/* "q"\n */ Text("Uri: 1") // z\nb';
    const { code, masked, literals } = scanKotlin(text, 'Test.kt');
    expect(code).toBe('a         \n      \n    Text("Uri: 1")     \nb');
    expect(masked).toBe('a         \n      \n    Text("      ")     \nb');
    expect(literals).toEqual([{ value: 'Uri: 1', start: 27, line: 3 }]);
  });

  it.each([
    ['a raw string', 'val x = 1\nText("""\n    Everything\n    """)', 'Test.kt:2: a raw string literal'],
    ['a template of a name', 'Text("$count services")', 'Test.kt:1: a string with a template'],
    ['a template of an expression', 'Text("${count + 1} services")', 'Test.kt:1: a string with a template'],
    ['a template of a name in backticks', 'Text("$`is` services")', 'Test.kt:1: a string with a template'],
    ['a template after a dollar sign', 'Text("$$count")', 'Test.kt:1: a string with a template'],
    ['a template of a name with an accent', 'Text("$\u00e9t\u00e9")', 'Test.kt:1: a string with a template'],
    // review 1, 4: Kotlin ends a line comment at a bare carriage return
    ['a text after a carriage return in a comment', 'val x = 1\n// note\rtext = "New services",\n', 'Test.kt:2: a carriage return with no line feed'],
    ['a carriage return after Windows line ends', 'val x = 1\r\nval y = 2\r\n// note\rText("New")', 'Test.kt:3: a carriage return with no line feed'],
    // "$$" before the quote changes what a template is
    ['a string with its own template sign', 'Text($$"$count")', 'Test.kt:1: a string with more dollar signs'],
    ['a literal that does not end on its line', 'Text("Everything\n")', 'Test.kt:1: a string that does not end on its line'],
    // a quote in a character literal would open a string that is none, and hide the text after it
    ['a character literal', "val quote = '\"'; Text(\"Everything\")", 'Test.kt:1: a character literal'],
    // a name in backticks may hold a comment sign or a quote
    ['a name in backticks with more than a word', 'val `a // b` = 1; Text("Everything")', 'Test.kt:1: a name in backticks'],
    ['a block comment that does not end', 'val x = 1\n/* a /* b */ Text("BLOG")', 'Test.kt:2: a block comment that does not end'],
    ['an unknown escape', 'Text("a\\q")', 'Test.kt:1: an unknown escape'],
    ['a short unicode escape', 'Text("\\u12")', 'Test.kt:1: an unknown escape'],
  ])('refuses %s, with its file and line', (_what, text, message) => {
    expect(() => scanKotlin(text, 'Test.kt')).toThrow(message);
  });
});

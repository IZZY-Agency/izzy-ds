// The Gradle script lexer the install steps edit through (Plan 6 Task 11). Every script here is a test input.
import { describe, expect, it } from 'vitest';
import { blocksNamed, GradleScriptError, lexGradle, statementsOf, type Dialect } from '../../../src/adapters/android/gradle-script.js';

const idents = (src: string, d: Dialect) => lexGradle(src, d).filter((t) => t.kind === 'ident').map((t) => t.text);
const strings = (src: string, d: Dialect) => lexGradle(src, d).filter((t) => t.kind === 'string').map((t) => t.value);

describe('lexGradle: what is code', () => {
  it('leaves out line and block comments, and Kotlin block comments nest', () => {
    const src = '// plugins {\n/* a /* plugins { */ still a comment */\nplugins { }\n';
    expect(idents(src, 'kotlin')).toEqual(['plugins']);
    expect(blocksNamed(lexGradle(src, 'kotlin'), 'plugins')).toHaveLength(1);
  });

  it("Groovy block comments don't nest: the first */ ends the comment", () => {
    expect(() => lexGradle('/* a /* b */ c */\n', 'groovy')).toThrow(GradleScriptError); // `c */` is code: a `/` outside a string
    expect(idents('/* a /* b */ plugins { }\n', 'groovy')).toEqual(['plugins']);
  });

  it('reads no block inside a string, a raw string, a template or a char literal', () => {
    const kts = [
      'val a = "plugins { }"',
      'val b = """',
      'plugins {',
      '"""',
      'val c = "${ mapOf("}" to "{").size } plugins {"',
      "val d = '{'",
      "val e = '\\''",
      'plugins { id("x") }',
    ].join('\n');
    const tokens = lexGradle(kts, 'kotlin');
    expect(blocksNamed(tokens, 'plugins')).toHaveLength(1);
    expect(blocksNamed(tokens, 'plugins')[0]!.topLevel).toBe(true);
  });

  it('decodes a plain string and gives null for one that holds a template or an unknown escape', () => {
    expect(strings('x("a\\tb") y("$v") z("${v}") w("a\\$b") q("""raw\\n""")', 'kotlin')).toEqual(['a\tb', null, null, 'a$b', 'raw\\n']);
    expect(strings("x('$v') y(\"$v\") z('''a''') w(\"\"\"${'$'}{v}\"\"\")", 'groovy')).toEqual(['$v', null, 'a', null]);
  });

  it("ends a Kotlin raw string at the last quotes of a run", () => {
    expect(strings('x("""a""""")', 'kotlin')).toEqual(['a""']);
  });

  it('reads a backticked Kotlin name as one identifier', () => {
    expect(idents('val `plugins {` = 1', 'kotlin')).toEqual(['val', 'plugins {']);
  });

  it('skips a byte-order mark and a shebang line', () => {
    expect(idents('﻿#!/usr/bin/env kotlin\nplugins { }\n', 'kotlin')).toEqual(['plugins']);
  });
});

describe('lexGradle: what it refuses, with the line', () => {
  const refuses = (src: string, d: Dialect, line: number, what: RegExp) => {
    let err: unknown;
    try {
      lexGradle(src, d);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(GradleScriptError);
    expect((err as GradleScriptError).line).toBe(line);
    expect((err as Error).message).toMatch(what);
  };

  it('an unterminated string, raw string, template or comment', () => {
    refuses('a\nx("abc\n', 'kotlin', 2, /never closed/);
    refuses('x("""abc\n', 'kotlin', 1, /never closed/);
    refuses('x("${ y(\n', 'kotlin', 1, /never closed/);
    refuses('a\n/* x\n', 'groovy', 2, /never closed/);
  });

  it('unbalanced brackets', () => {
    refuses('plugins {\n  id("x"\n}\n', 'kotlin', 3, /closes the "\(" of line 2/);
    refuses('plugins {\n', 'kotlin', 1, /never closed/);
    refuses('}\n', 'groovy', 1, /closes nothing/);
  });

  it("a Groovy slash outside a comment or string, and a dollar-slashy string", () => {
    refuses("def a = 4\ndef p = /plugins {/\n", 'groovy', 2, /slashy/);
    refuses('def p = $/x/$\n', 'groovy', 1, /slashy/);
    expect(() => lexGradle('val half = 4 / 2\n', 'kotlin')).not.toThrow(); // in Kotlin a slash is only division
  });
});

describe('blocksNamed and statementsOf', () => {
  it('tells a top-level block from a nested one and from x.name { }', () => {
    const src = 'buildscript {\n  plugins { }\n}\nplugins {\n  id("a")\n}\nproject.plugins {\n}\n';
    const blocks = blocksNamed(lexGradle(src, 'kotlin'), 'plugins');
    expect(blocks.map((b) => [b.topLevel, lexGradle(src, 'kotlin')[b.nameAt]!.line])).toEqual([
      [false, 2],
      [true, 4],
    ]);
  });

  it('splits a block into its statements by line, `;` and a continued call chain', () => {
    const src = 'plugins {\n  id("a") version "1" apply false; id("b")\n  alias(libs.plugins.c)\n    .apply(false)\n}\n';
    const tokens = lexGradle(src, 'kotlin');
    const [block] = blocksNamed(tokens, 'plugins');
    const texts = statementsOf(tokens, block!).map(([a, b]) => tokens.slice(a, b + 1).map((t) => t.text).join(' '));
    expect(texts).toEqual(['id ( "a" ) version "1" apply false', 'id ( "b" )', 'alias ( libs . plugins . c ) . apply ( false )']);
  });
});

// The attack on the lexer (every edit is made at the offsets it reports): inputs it must read right or refuse.
describe('lexGradle: attacks', () => {
  const refuse = (src: string, d: Dialect) => expect(() => lexGradle(src, d)).toThrow(GradleScriptError);

  it("Groovy's triple-quoted string ends at the first triple quote: a fourth quote is a new, unclosed string", () => {
    refuse('def a = """x""""\nplugins { }\n', 'groovy');
    refuse("def a = '''x''''\nplugins { }\n", 'groovy');
    expect(strings('def a = """x"""\n', 'groovy')).toEqual(['x']);
  });

  it('a Kotlin raw string with a quote or a dollar near its end', () => {
    expect(strings('x("""a$""")', 'kotlin')).toEqual(['a$']);
    expect(strings('x("""a"""")', 'kotlin')).toEqual(['a"']);
    expect(strings('x("""a\\""" + "b")', 'kotlin')).toEqual(['a\\', 'b']); // no escapes in a raw string: the quotes end it
    expect(idents('x("""${"""}"""}""") ; plugins { }', 'kotlin')).toEqual(['x', 'plugins']); // a raw string inside a template of a raw string
  });

  it('a template that holds braces, strings and comments with braces', () => {
    const src = 'val a = "${ listOf("}", \'}\').first() /* } */ }" ; plugins { }';
    expect(idents(src, 'kotlin')).toEqual(['val', 'a', 'plugins']);
    expect(idents('val a = "${ x // }\n }" ; plugins { }', 'kotlin')).toEqual(['val', 'a', 'plugins']);
    expect(idents('def a = "${ [1].collect { it } }" ; plugins { }', 'groovy')).toEqual(['def', 'a', 'plugins']);
  });

  it('// inside a string is not a comment, a quote inside a char literal is not a string', () => {
    expect(idents('val u = "https://x.test/a" ; plugins { }', 'kotlin')).toEqual(['val', 'u', 'plugins']);
    expect(idents('def u = \'https://x.test/a\' ; plugins { }', 'groovy')).toEqual(['def', 'u', 'plugins']);
    expect(idents("val q = '\"' ; plugins { }", 'kotlin')).toEqual(['val', 'q', 'plugins']);
    expect(idents("val q = '}' ; plugins { }", 'kotlin')).toEqual(['val', 'q', 'plugins']);
    refuse("val q = 'ab'\n", 'kotlin');
  });

  it('a Groovy division sign is refused, as are slashy strings in any position', () => {
    refuse('def a = x / 2\n', 'groovy');
    refuse('def a = "${ x / 2 }"\n', 'groovy');
    refuse('def a = ~/x{/\n', 'groovy');
    refuse('def a = $/x/$\n', 'groovy');
  });

  it('CRLF line endings and a byte-order mark give the same tokens, and the same offsets shifted', () => {
    const lf = 'plugins {\n  id("a")\n}\n';
    const crlf = lf.replaceAll('\n', '\r\n');
    const plain = lexGradle(lf, 'kotlin');
    const withCr = lexGradle(`﻿${crlf}`, 'kotlin');
    expect(withCr.map((t) => [t.text, t.line])).toEqual(plain.map((t) => [t.text, t.line]));
    expect(withCr[0]!.start).toBe(1);
    refuse('x("abc\r\n")\r\n', 'kotlin');
    refuse("x('abc\r\n')\r\n", 'groovy');
  });

  it('a file that ends inside a string, a template, a comment or a block is refused', () => {
    refuse('x("""abc', 'kotlin');
    refuse("x('''abc", 'groovy');
    refuse('x("a', 'kotlin');
    refuse('x("${a', 'kotlin');
    refuse('/* x /* y */', 'kotlin');
    refuse('plugins { id("a")', 'kotlin');
    refuse('x("a\\', 'groovy');
  });

  it('a statement after a multi-line string on its closing line is not at the start of a statement', () => {
    const src = 'val s = """\nx\n""" plugins {\n}\n';
    expect(blocksNamed(lexGradle(src, 'kotlin'), 'plugins')).toHaveLength(0);
  });
});

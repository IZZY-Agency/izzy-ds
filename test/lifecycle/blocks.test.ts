import { describe, expect, it } from 'vitest';
import { BlockError, blockDigest, commentStyleFor, findBlock, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { sha256 } from '../../src/core/safe-fs.js';

// All text below is test input.
const BEGIN = '<!-- izzy-ds:begin izzy-ds -->';
const END = '<!-- izzy-ds:end izzy-ds -->';

describe('commentStyleFor', () => {
  it('maps each file kind to its comment style', () => {
    expect(commentStyleFor('AGENTS.md')).toEqual({ open: '<!-- ', close: ' -->' });
    expect(commentStyleFor('.gitignore')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('.github/CODEOWNERS')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('.swiftlint.yml')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('detekt.yml')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('gradle.properties')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('Cargo.toml')).toEqual({ open: '# ', close: '' });
    expect(commentStyleFor('build.gradle.kts')).toEqual({ open: '// ', close: '' });
    expect(commentStyleFor('Button.swift')).toEqual({ open: '// ', close: '' });
    expect(commentStyleFor('A.kt')).toEqual({ open: '// ', close: '' });
    expect(commentStyleFor('build.gradle')).toEqual({ open: '// ', close: '' });
  });
  it('returns null for JSON and unknown kinds', () => {
    expect(commentStyleFor('.codex/hooks.json')).toBeNull();
    expect(commentStyleFor('Makefile.txt')).toBeNull();
  });
});

describe('upsertBlock', () => {
  it('creates a block in an empty file', () => {
    expect(upsertBlock('', 'AGENTS.md', 'izzy-ds', 'x')).toBe(`${BEGIN}\nx\n${END}\n`);
  });
  it('keeps existing text byte for byte, with one blank line before the block', () => {
    const own = '# Team\n\nOwn text\n';
    expect(upsertBlock(own, 'AGENTS.md', 'izzy-ds', 'x')).toBe(`${own}\n${BEGIN}\nx\n${END}\n`);
  });
  it('adds the missing final newline before the blank line', () => {
    expect(upsertBlock('own', 'AGENTS.md', 'izzy-ds', 'x')).toBe(`own\n\n${BEGIN}\nx\n${END}\n`);
  });
  it('replaces only the lines between the markers', () => {
    const first = upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'old\nlines');
    const withTail = `${first}\nTail\n`;
    expect(upsertBlock(withTail, 'AGENTS.md', 'izzy-ds', 'new')).toBe(`# Team\n\n${BEGIN}\nnew\n${END}\n\nTail\n`);
  });
  it('is idempotent', () => {
    const once = upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'x\ny');
    expect(upsertBlock(once, 'AGENTS.md', 'izzy-ds', 'x\ny')).toBe(once);
  });
  it("removes the block and the blank line the insert added when given ''", () => {
    const own = '# Team\n\nOwn text\n';
    const added = upsertBlock(own, 'AGENTS.md', 'izzy-ds', 'x');
    expect(upsertBlock(added, 'AGENTS.md', 'izzy-ds', '')).toBe(own);
    expect(upsertBlock(upsertBlock('', 'AGENTS.md', 'izzy-ds', 'x'), 'AGENTS.md', 'izzy-ds', '')).toBe('');
  });
  it("leaves text without the block alone when given ''", () => {
    expect(upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', '')).toBe('# Team\n');
  });
  it('uses # markers for CODEOWNERS and // for Swift', () => {
    expect(upsertBlock('', '.github/CODEOWNERS', 'owners', '* @a')).toBe('# izzy-ds:begin owners\n* @a\n# izzy-ds:end owners\n');
    expect(upsertBlock('', 'A.swift', 'm', 'x')).toBe('// izzy-ds:begin m\nx\n// izzy-ds:end m\n');
  });
  it('keeps CRLF on every inserted line and adds no lone LF', () => {
    const own = '# Team\r\n\r\nOwn\r\n';
    const out = upsertBlock(own, 'AGENTS.md', 'izzy-ds', 'a\nb');
    expect(out).toBe(`${own}\r\n${BEGIN}\r\na\r\nb\r\n${END}\r\n`);
    expect(out.replace(/\r\n/g, '')).not.toMatch(/\n/);
    const replaced = upsertBlock(out, 'AGENTS.md', 'izzy-ds', 'c');
    expect(replaced).toBe(`${own}\r\n${BEGIN}\r\nc\r\n${END}\r\n`);
  });
});

describe('findBlock', () => {
  it('returns null when absent and LF-normalised content when present', () => {
    expect(findBlock('# Team\n', 'AGENTS.md', 'izzy-ds')).toBeNull();
    const text = `# T\r\n${BEGIN}\r\na\r\nb\r\n${END}\r\nafter\r\n`;
    const found = findBlock(text, 'AGENTS.md', 'izzy-ds')!;
    expect(found.content).toBe('a\nb');
    expect(text.slice(found.start, found.end)).toBe(`${BEGIN}\r\na\r\nb\r\n${END}\r\n`);
  });
  it('blockDigest is the sha256 of the LF-normalised content', () => {
    expect(blockDigest('a\r\nb')).toBe(sha256('a\nb'));
  });
});

describe('fenced code', () => {
  const example = '```md\n' + BEGIN + '\nquoted\n' + END + '\n```\n';
  it('ignores marker lines inside a fenced code block', () => {
    expect(findBlock(example, 'AGENTS.md', 'izzy-ds')).toBeNull();
    const out = upsertBlock(example, 'AGENTS.md', 'izzy-ds', 'real');
    expect(out).toBe(`${example}\n${BEGIN}\nreal\n${END}\n`);
    expect(findBlock(out, 'AGENTS.md', 'izzy-ds')!.content).toBe('real');
    expect(upsertBlock(out, 'AGENTS.md', 'izzy-ds', 'again')).toBe(`${example}\n${BEGIN}\nagain\n${END}\n`);
    expect(upsertBlock(out, 'AGENTS.md', 'izzy-ds', '')).toBe(example);
  });
  it('handles ~~~ fences, longer closing fences, and an unclosed fence', () => {
    const tilde = `~~~\n${BEGIN}\n${END}\n~~~\n`;
    expect(findBlock(tilde, 'AGENTS.md', 'izzy-ds')).toBeNull();
    const nested = `\`\`\`\`\n\`\`\`\n${BEGIN}\n\`\`\`\`\`\n${BEGIN}\nx\n${END}\n`;
    expect(findBlock(nested, 'AGENTS.md', 'izzy-ds')!.content).toBe('x');
    const unclosed = `\`\`\`\n${BEGIN}\n${END}\n`;
    expect(findBlock(unclosed, 'AGENTS.md', 'izzy-ds')).toBeNull();
    expect(() => upsertBlock(unclosed, 'AGENTS.md', 'izzy-ds', 'x')).toThrow(BlockError);
  });
});

describe('fences inside block text', () => {
  it('refuses a block that leaves a fence open in an .md target', () => {
    for (const bad of ['```js\ncode', '~~~\nx', 'a\n````\nb\n```']) {
      expect(() => upsertBlock('# t\n', 'A.md', 'k', bad)).toThrow(BlockError);
    }
  });
  it('accepts balanced fences, and any text in non-markdown targets', () => {
    const ok = 'run:\n```sh\nnpx izzy-ds check\n```\ndone';
    const out = upsertBlock('# t\n', 'A.md', 'k', ok);
    expect(findBlock(out, 'A.md', 'k')!.content).toBe(ok);
    expect(upsertBlock(out, 'A.md', 'k', '')).toBe('# t\n');
    expect(() => upsertBlock('', '.gitignore', 'k', '```js\ncode')).not.toThrow();
  });
});

describe('block text safety', () => {
  it('refuses C0 (except LF and TAB), DEL and bidi characters', () => {
    for (const bad of ['a\u001b[2Jb', 'a\u0000b', 'a\u202eb', 'a\u2066b', 'a\u200fb', 'a\u007fb', 'a\u061cb', 'a\u2028b', 'a\u2029b']) {
      expect(() => upsertBlock('', 'AGENTS.md', 'izzy-ds', bad)).toThrow(BlockError);
    }
    expect(upsertBlock('', 'AGENTS.md', 'izzy-ds', 'a\tb\r\nc')).toBe(`${BEGIN}\na\tb\nc\n${END}\n`);
  });
});

describe('BlockError', () => {
  const bad: Record<string, string> = {
    'two begin markers': `${BEGIN}\na\n${BEGIN}\nb\n${END}\n`,
    'begin with no end': `${BEGIN}\na\n`,
    'end before begin': `${END}\na\n${BEGIN}\n`,
  };
  for (const [name, text] of Object.entries(bad)) {
    it(`throws on ${name}`, () => {
      expect(() => upsertBlock(text, 'AGENTS.md', 'izzy-ds', 'x')).toThrow(BlockError);
      try {
        findBlock(text, 'AGENTS.md', 'izzy-ds');
      } catch (e) {
        expect((e as BlockError).path).toBe('AGENTS.md');
      }
    });
  }
  it('throws when the block contains its own end-marker line', () => {
    try {
      upsertBlock('', 'AGENTS.md', 'izzy-ds', `a\n${END}\nb`);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(BlockError);
      expect((e as BlockError).path).toBe('AGENTS.md');
    }
  });
  it('throws on an invalid marker', () => {
    try {
      upsertBlock('', 'AGENTS.md', 'Bad Marker', 'x');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(BlockError);
      expect((e as BlockError).path).toBe('AGENTS.md');
    }
  });
  it('throws for a file kind without comments', () => {
    expect(() => upsertBlock('{}', '.codex/hooks.json', 'izzy-ds', 'x')).toThrow(BlockError);
  });
});

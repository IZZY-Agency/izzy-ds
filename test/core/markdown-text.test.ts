// markdownText (PR #44 review 1, S04): project text in a report renders as that text, never as a link or as markup.
// The strings are test inputs.
import { describe, expect, it } from 'vitest';
import { markdownText } from '../../src/core/escape.js';

describe('markdownText', () => {
  it('breaks every GFM autolink form', () => {
    expect(markdownText('https://example.com/react.tgz')).toBe('https\\://example.com/react.tgz');
    expect(markdownText('see WWW.example.com')).toBe('see WWW\\.example.com');
    expect(markdownText('a@b.example')).toBe('a\\@b.example');
    expect(markdownText('mailto:a')).toBe('mailto\\:a');
    expect(markdownText('<http://x>')).toBe('\\<http\\://x\\>');
  });
  it('is safe in table cells, code spans, headings and at a line start', () => {
    expect(markdownText('a|b')).toBe('a\\|b');
    expect(markdownText('`x`')).toBe('\\`x\\`');
    expect(markdownText('# h')).toBe('\\# h');
    expect(markdownText('- item')).toBe('\\- item');
    expect(markdownText('1. one')).toBe('1\\. one');
    expect(markdownText('> quote')).toBe('\\> quote');
    expect(markdownText('    code\nnext')).toBe('code next');
  });
  it('shows controls and lone surrogates instead of refusing them', () => {
    expect(markdownText('a\u0007b')).toBe('a\\\\u{0007}b');
    expect(markdownText('x\uD800')).toBe('x\\\\u{D800}');
  });
});

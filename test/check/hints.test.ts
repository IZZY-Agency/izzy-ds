// A hint is appended to a message as one sentence: `<message without its final full stop>; <hint>`. Every appender in
// src goes through withHint (the install hint, the Tailwind transition and opacity hints, the unsupported-file remedy,
// impeccable's config-ignore fix), so none can print `….;`. Messages and hints below are test inputs.
import { readdirSync, readFileSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { withHint } from '../../src/check/hints.js';

type Node = { type: string; start: number; [key: string]: any };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

describe('withHint', () => {
  it('joins a message and a hint as one sentence, dropping the message\'s final full stop', () => {
    expect(withHint('a var() fallback must be a token too.', "Tailwind's transition utilities fall back")).toBe("a var() fallback must be a token too; Tailwind's transition utilities fall back");
    expect(withHint("unsupported markup (.mdx); izzy-ds can't check it", 'exclude it from platforms.web.source')).toBe("unsupported markup (.mdx); izzy-ds can't check it; exclude it from platforms.web.source");
    expect(withHint('stylelint is not installed. ', 'install it')).toBe('stylelint is not installed; install it');
  });

  it('leaves the message as it is without a hint', () => {
    expect(withHint('a message.', '')).toBe('a message.');
  });
});

describe('every hint appender', () => {
  // A string in src that starts with `; ` and a word is a hint fragment glued on by hand; withHint is the one joiner.
  it('goes through withHint: no string in src starts with "; " and a word', () => {
    // the scan itself: a hint fragment counts, a clause after an interpolation doesn't
    const hits = (code: string) => {
      const found: string[] = [];
      const visit = (node: Node) => {
        const text = node.type === 'Literal' && typeof node.value === 'string' ? node.value
          : node.type === 'TemplateLiteral' ? String(node.quasis?.[0]?.value?.cooked ?? '') : null;
        if (text !== null && /^; \w/.test(text)) found.push(text);
        for (const v of Object.values(node)) for (const child of Array.isArray(v) ? v : [v]) if (isNode(child)) visit(child);
      };
      visit(parseAst(code, { lang: 'ts', sourceType: 'module' }) as unknown as Node);
      return found;
    };
    expect(hits("const a = '; exclude it'; const b = `; install it in ${d}`;")).toEqual(['; exclude it', '; install it in ']);
    expect(hits("const c = `${x}; run izzy-ds build`; const d = 'a; b';")).toEqual([]);
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const offenders: string[] = [];
    for (const file of walk('src')) {
      const code = readFileSync(file, 'utf8');
      const visit = (node: Node) => {
        // a whole string that starts so: a string literal, or a template literal's first piece
        const text = node.type === 'Literal' && typeof node.value === 'string' ? node.value
          : node.type === 'TemplateLiteral' ? String(node.quasis?.[0]?.value?.cooked ?? '') : null;
        if (text !== null && /^; \w/.test(text)) offenders.push(`${file}:${code.slice(0, node.start).split('\n').length}`);
        for (const v of Object.values(node)) for (const child of Array.isArray(v) ? v : [v]) if (isNode(child)) visit(child);
      };
      visit(parseAst(code, { lang: 'ts', sourceType: 'module' }) as unknown as Node);
    }
    expect(offenders).toEqual([]);
  });
});

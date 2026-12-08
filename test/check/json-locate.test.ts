import { describe, expect, it } from 'vitest';
import { locate, positions } from '../../src/check/json-locate.js';

describe('locate: where an object member\'s key starts (review codex-1, V16)', () => {
  it('gives each key its offset beside the value\'s, the last one for a key given twice', () => {
    const text = '{\n  "a\\u0021" :\n    {"x": 1},\n  "a" : 2,\n  "a" : 3\n}'; // test input
    const tree = locate(text);
    if (tree.kind !== 'object') throw new Error('not an object');
    expect([...tree.keys]).toEqual([['a!', text.indexOf('"a\\u0021"')], ['a', text.lastIndexOf('"a"')]]);
    expect(tree.members.get('a!')).toMatchObject({ kind: 'object', at: text.indexOf('{"x"') });
    const at = positions(text);
    expect(at(tree.keys.get('a!')!).line).toBe(2);
    expect(at(tree.members.get('a!')!.at).line).toBe(3);
  });
});

// S03 (review round 1 of PR #44): valueNodes reads a function's children in one linear pass. Steps are counted as reads
// of the children array through a Proxy, never as time. The values are test inputs.
import valueParser from 'postcss-value-parser';
import { describe, expect, it } from 'vitest';
import { valueNodes } from '../../../src/adapters/web/source/value-check.js';

function reads(args: number): number {
  const fn = valueParser(`max(${Array.from({ length: args }, (_, i) => `${i + 1}px`).join(', ')})`).nodes[0] as valueParser.FunctionNode;
  let n = 0;
  const nodes = new Proxy(fn.nodes, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) n++;
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  const kept = valueNodes({ ...fn, nodes }, 'max');
  expect(kept).toHaveLength(fn.nodes.length);
  return n;
}

describe('valueNodes', () => {
  it('reads each child a bounded number of times: linear in the arguments', () => {
    const a = reads(1000);
    expect(reads(4000) / a).toBeLessThan(4.5);
  });
  it('still drops map keys and lookup indexes', () => {
    const fn = valueParser('map-get($m, key, 2)').nodes[0] as valueParser.FunctionNode;
    expect(valueNodes(fn, 'map-get').filter((n) => n.type === 'word').map((n) => n.value)).toEqual(['$m']);
    const keyed = valueParser('fn(a: 1px, b)').nodes[0] as valueParser.FunctionNode;
    expect(valueNodes(keyed, 'fn').filter((n) => n.type === 'word').map((n) => n.value)).toEqual(['1px', 'b']);
  });
});

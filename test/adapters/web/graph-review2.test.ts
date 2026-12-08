// PR #56 review round 2 (Y02): each glob call is expanded alone. Every source below is a test input written for this file.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { webDependencies } from '../../../src/adapters/web/graph.js';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { tempDir } from '../../helpers/temp.js';

let root: string;
let count = 0;
const ctx = () => ({ root, config: { packageDir: '.' } }) as unknown as AdapterContext<WebOptions>; // test input: the graph reads only root and packageDir
const write = async (rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const closureOf = async (source: string): Promise<string[] | null> => {
  const file = `src/case-${++count}.ts`;
  await write(file, source);
  const deps = await webDependencies(ctx(), [file]);
  return deps === null ? null : deps[file]!;
};

beforeAll(async () => {
  root = tempDir('izzy-web-review2-');
  for (const icon of ['current', 'legacy']) await write(`src/icons/${icon}.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  for (const m of ['a', 'b', 'c']) await write(`src/p/${m}.ts`, 'export default 1;\n');
});

describe('Y02: the negative patterns of one glob call apply to that call only', () => {
  it("an import.meta.glob exclusion does not reach a URL template's glob", async () => {
    const source = [
      "const icons = import.meta.glob(['./icons/*.svg', '!./icons/legacy.svg']);",
      'const url = (name: string) => new URL(`./icons/${name}.svg`, import.meta.url);',
    ].join('\n');
    expect(await closureOf(source)).toEqual(['src/icons/current.svg', 'src/icons/legacy.svg']);
  });
  it('two glob calls with different negations: the union of what each matches', async () => {
    const source = [
      "const one = import.meta.glob(['./p/*.ts', '!./p/a.ts']);",
      "const two = import.meta.glob(['./p/*.ts', '!./p/b.ts']);",
    ].join('\n');
    expect(await closureOf(source)).toEqual(['src/p/a.ts', 'src/p/b.ts', 'src/p/c.ts']);
  });
  it('one call with two negations keeps both', async () => {
    expect(await closureOf("const g = import.meta.glob(['./p/*.ts', '!./p/a.ts', '!./p/b.ts']);")).toEqual(['src/p/c.ts']);
  });
});

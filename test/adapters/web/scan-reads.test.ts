// S01 (review round 1 of PR #44): the scan reads every manifest through its own capped reader and file budget, never
// through findWebPackageDirs, which reads each package.json in full before any cap. The manifests are test inputs.
import { realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../helpers/temp.js';

const uncapped = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../../src/adapters/web/project.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/adapters/web/project.js')>();
  return {
    ...actual,
    findWebPackageDirs: async (root: string) => {
      uncapped.calls++;
      return actual.findWebPackageDirs(root);
    },
  };
});
const { collectWebScan } = await import('../../../src/adapters/web/scan.js');

describe('S01: manifests are read only through the capped reader', () => {
  it('never calls the uncapped package walk', async () => {
    const dir = realpathSync(tempDir('izzy-web-scan-reads-'));
    writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"astro":"7.4.2"}}');
    const facts = await collectWebScan(dir);
    expect(facts.packages.map((p) => p.dir)).toEqual(['.']);
    expect(uncapped.calls).toBe(0);
  });
});

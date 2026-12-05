// Review 2 of PR #67, X07: the trust snapshot reads each metadata file once. An absent config or manifest is taken as
// absent, never read again through the kit's loaders (which would take a file that appeared meanwhile, uncapped); here
// those loaders are replaced by ones that hand back a planted record, so a second read would show in the snapshot.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../support/fixtures.js';
import { tempDir } from '../helpers/temp.js';

const calls: string[] = [];
vi.mock('../../src/lifecycle/plan/manifest.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lifecycle/plan/manifest.js')>();
  return {
    ...real,
    loadManifest: async () => {
      calls.push('loadManifest');
      // test input: what a manifest that appeared after the snapshot's read would hold
      return { version: 1, kit: '', files: { 'planted.txt': { digest: `sha256:${'0'.repeat(64)}`, source: null } }, blocks: {} };
    },
  };
});
vi.mock('../../src/core/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/config.js')>();
  return {
    ...real,
    loadConfig: async () => {
      calls.push('loadConfig');
      return testConfig(); // test input: a config that appeared after the snapshot's read
    },
  };
});

const { computeTrustSnapshot } = await import('../../src/lifecycle/trust/store.js');

// a checkout with a config (unless `withConfig` is false), no manifest, and an installed izzy-ds (test inputs)
function checkout(withConfig = true): string {
  const root = fs.realpathSync.native(tempDir('izzy-ds-trust-reads-'));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  if (withConfig) put('.izzy-ds/config.json', JSON.stringify({ ...testConfig(), packageDir: '.' }));
  put('node_modules/izzy-ds/package.json', JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }));
  return root;
}

afterEach(() => {
  calls.length = 0;
});

describe('the snapshot takes an absent config or manifest as absent (review 2, X07)', () => {
  it('an absent manifest is null in the snapshot and never read again', async () => {
    const snap = await computeTrustSnapshot(checkout());
    expect(snap.configDigests['.izzy-ds/manifest.json']).toBeNull();
    expect(Object.keys(snap.configDigests)).not.toContain('planted.txt');
    expect(calls).toEqual([]);
  });

  it('an absent config is the not-found error, never a config read again', async () => {
    await expect(computeTrustSnapshot(checkout(false))).rejects.toThrow(/\.izzy-ds\/config\.json not found/);
    expect(calls).toEqual([]);
  });
});

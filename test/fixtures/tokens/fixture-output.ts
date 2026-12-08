// Test only: a stand-in for a platform's token output, so Plan 1 never imports an adapter module.
import { z } from 'zod';
import type { Adapter } from '../../../src/core/adapter.js';
import type { GeneratedFile, PlatformTokenOutput } from '../../../src/core/seams.js';
import { isUiToken, runStyleDictionary } from '../../../src/tokens/style-dictionary.js';

export const fixtureOutput: PlatformTokenOutput = {
  platform: 'web',
  async generate(set, config) {
    const files: GeneratedFile[] = [];
    for (const perm of set.permutations) {
      files.push(
        ...(await runStyleDictionary(perm.tokens, {
          transformGroup: 'css',
          prefix: config.prefix,
          buildPath: 'tokens-dist/fixture/',
          files: [{ destination: `${perm.input.brand}-${perm.input.appearance}.css`, format: 'css/variables', filter: isUiToken }],
        })),
      );
    }
    return files;
  },
};

export const fixtureAdapter: Pick<Adapter, 'platform' | 'outputOptionsSchema' | 'tokenOutput'> = {
  platform: 'web',
  outputOptionsSchema: z.strictObject({}),
  tokenOutput: fixtureOutput,
};

import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/cli/index.ts'],
  format: 'esm',
  platform: 'node',
  dts: false,
  // platform 'node' defaults this to true (.mjs); false keeps .js (package type is module), matching package.json bin
  fixedExtension: false,
  outDir: 'dist/cli',
});

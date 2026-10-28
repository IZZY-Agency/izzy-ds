import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/cli/index.ts'],
  format: 'esm',
  platform: 'node',
  dts: false,
  fixedExtension: false,
  outDir: 'dist/cli',
});

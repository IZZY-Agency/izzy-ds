import { defineConfig } from 'tsdown';

const shared = {
  format: 'esm',
  platform: 'node',
  dts: false,
  // platform 'node' defaults this to true (.mjs); false keeps .js (package type is module), matching package.json bin
  fixedExtension: false,
} as const;

export default defineConfig([
  { ...shared, entry: ['src/cli/index.ts'], outDir: 'dist/cli' },
  // loaded by stylelint with import(); stylelint is the host's, never bundled
  { ...shared, entry: ['src/adapters/web/source/stylelint-plugin.ts'], outDir: 'dist/web', deps: { neverBundle: ['stylelint'] } },
  // izzy-ds/web/appearance: imported by browser bundles (Astro states page, Base.astro, Storybook globals), so it is
  // built platform-neutral; clean false keeps the stylelint plugin built into the same dist/web above
  { ...shared, platform: 'neutral', entry: ['src/adapters/web/tokens/appearance.ts'], outDir: 'dist/web', clean: false },
]);

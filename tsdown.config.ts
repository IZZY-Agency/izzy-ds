import { defineConfig } from 'tsdown';

const shared = {
  format: 'esm',
  platform: 'node',
  dts: false,
  // platform 'node' defaults this to true (.mjs); false keeps .js (package type is module), matching package.json bin
  fixedExtension: false,
} as const;

export default defineConfig([
  // name 'cli': test/cli/exit-code.test.ts rebuilds only this one, so it never cleans dist/web under other tests
  { ...shared, name: 'cli', entry: ['src/cli/index.ts'], outDir: 'dist/cli' },
  // loaded by stylelint with import(); stylelint is the host's, never bundled
  { ...shared, entry: ['src/adapters/web/source/stylelint-plugin.ts'], outDir: 'dist/web', deps: { neverBundle: ['stylelint'] } },
  // izzy-ds/web/appearance: imported by browser bundles (Astro states page, Base.astro, Storybook globals), so it is
  // built platform-neutral. tsdown 0.23.2 cleans every config's outDir once, before any config builds, so the stylelint
  // plugin above survives this build into the same dist/web either way; clean: false is belt-and-braces
  { ...shared, platform: 'neutral', entry: ['src/adapters/web/tokens/appearance.ts'], outDir: 'dist/web', clean: false },
  // izzy-ds/web/storybook: imported by a Storybook preview's decorator (templates/web/storybook), so it is built
  // platform-neutral like appearance above; it inlines tokens/appearance.ts and imports nothing else
  { ...shared, platform: 'neutral', entry: { storybook: 'src/adapters/web/storybook.ts' }, outDir: 'dist/web', clean: false },
  // izzy-ds/stylelint/editor: the kit config an editor's stylelint loads (top-level await); it names the plugin by path
  // and never imports stylelint. 'no-external' drops packages it imports only through unused code (style-dictionary
  // via webDistDir's module), so an editor loads none of them; clean false keeps the other dist/web outputs
  {
    ...shared,
    entry: ['src/adapters/web/source/stylelint-editor.ts'],
    outDir: 'dist/web',
    clean: false,
    treeshake: { moduleSideEffects: 'no-external' },
  },
  // the compiled check's compile child (preprocessor-compile.ts forks it; PR #13 row 10): the project's compiler runs in
  // it, never bundled; 'no-external' drops packages it imports only through unused code; clean false keeps the other
  // dist/web outputs
  {
    ...shared,
    entry: ['src/adapters/web/source/compile-child.ts'],
    outDir: 'dist/web',
    clean: false,
    treeshake: { moduleSideEffects: 'no-external' },
  },
  // izzy-ds/web/rendered: the rendered stage's Playwright suite, which the kit spec imports inside the project's
  // Playwright runner. The runner's @playwright/test and @axe-core/playwright are the project's, never bundled (both are
  // devDependencies here, which tsdown would otherwise bundle); 'no-external' drops packages it imports only through
  // unused code; clean false keeps the other dist/web outputs
  {
    ...shared,
    entry: { rendered: 'src/adapters/web/rendered/suite.ts' },
    outDir: 'dist/web',
    clean: false,
    deps: { neverBundle: ['@playwright/test', '@axe-core/playwright', 'playwright', 'playwright-core'] },
    treeshake: { moduleSideEffects: 'no-external' },
  },
  // izzy-ds/eslint/editor: the kit's flat config an editor's ESLint loads (top-level await). ESLint, the plugins and the
  // TSX parser are imported from the project, never bundled; clean false keeps the other dist/web outputs
  {
    ...shared,
    entry: ['src/adapters/web/source/eslint-editor.ts'],
    outDir: 'dist/web',
    clean: false,
    treeshake: { moduleSideEffects: 'no-external' },
  },
]);

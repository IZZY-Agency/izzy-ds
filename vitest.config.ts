import { defineConfig } from 'vitest/config';

// Fixtures are inputs for tests, never tests themselves. Slow tests (real browsers, builds) run only on request.
const exclude = ['**/node_modules/**', 'test/fixtures/**'];
if (process.env.IZZY_DS_SLOW_TESTS !== '1') exclude.push('**/*.slow.test.ts');

export default defineConfig({
  // temp-setup.ts removes the temp folders a file made outside its tests (test/helpers/temp.ts)
  test: { include: ['test/**/*.test.ts'], exclude, environment: 'node', setupFiles: ['test/helpers/temp-setup.ts'] },
});

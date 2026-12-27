import { defineConfig } from 'vitest/config';
import { HOOK_MS, TEST_MS } from './test/helpers/limits.js';

// Fixtures are inputs for tests, never tests themselves. Slow tests (real browsers, builds) run only on request.
const exclude = ['**/node_modules/**', 'test/fixtures/**'];
if (process.env.IZZY_DS_SLOW_TESTS !== '1') exclude.push('**/*.slow.test.ts');

// The limits end a hang; they don't judge a machine's speed (test/helpers/limits.ts says how long they are, and why).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude,
    environment: 'node',
    // temp-setup.ts removes the temp folders a file made outside its tests (test/helpers/temp.ts)
    setupFiles: ['test/helpers/temp-setup.ts'],
    testTimeout: TEST_MS,
    hookTimeout: HOOK_MS,
  },
});

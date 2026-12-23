import { defineConfig } from 'vitest/config';
import { STALL_MS } from './test/helpers/limits.js';

// Fixtures are inputs for tests, never tests themselves. Slow tests (real browsers, builds) run only on request.
const exclude = ['**/node_modules/**', 'test/fixtures/**'];
if (process.env.IZZY_DS_SLOW_TESTS !== '1') exclude.push('**/*.slow.test.ts');

// Vitest's defaults (5 s per test, 10 s per hook) stay the budget; the Windows CI runner's slow spells add STALL_MS
// (test/helpers/limits.ts says how much, and why).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude,
    environment: 'node',
    // temp-setup.ts removes the temp folders a file made outside its tests (test/helpers/temp.ts)
    setupFiles: ['test/helpers/temp-setup.ts'],
    testTimeout: 5_000 + STALL_MS,
    hookTimeout: 10_000 + STALL_MS,
  },
});

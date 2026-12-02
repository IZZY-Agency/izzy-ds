import { defineConfig } from 'vitest/config';

// Fixtures are inputs for tests, never tests themselves. Slow tests (real browsers, builds) run only on request.
const exclude = ['**/node_modules/**', 'test/fixtures/**'];
if (process.env.IZZY_DS_SLOW_TESTS !== '1') exclude.push('**/*.slow.test.ts');

// Windows CI runner (2 vCPU, so one vitest worker; Defender real-time scanning off): every run has windows of 10-40 s
// where file I/O and spawns run 3-17x slower. Over four runs (46704389838, 46833084799, 46835916930, 46840175295) one
// such window added up to 13.1 s to a single test; tests that normally take under a second timed out at 5 s. Vitest's
// defaults (5 s per test, 10 s per hook) stay the budget for a normal run, and 20 s more is added for such a window:
// about 1.5x the largest measured excess. Tests with their own timeout keep it.
const stallMs = process.platform === 'win32' ? 20_000 : 0;

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude,
    environment: 'node',
    // temp-setup.ts removes the temp folders a file made outside its tests (test/helpers/temp.ts)
    setupFiles: ['test/helpers/temp-setup.ts'],
    testTimeout: 5_000 + stallMs,
    hookTimeout: 10_000 + stallMs,
  },
});

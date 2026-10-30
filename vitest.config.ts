import { defineConfig } from 'vitest/config';

// Fixtures are inputs for tests, never tests themselves. Slow tests (real browsers, builds) run only on request.
const exclude = ['**/node_modules/**', 'test/fixtures/**'];
if (process.env.IZZY_DS_SLOW_TESTS !== '1') exclude.push('**/*.slow.test.ts');

export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude, environment: 'node' },
});

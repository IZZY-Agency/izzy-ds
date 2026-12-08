// The leak check's own vitest config (check.mjs): only the probe, with the suite's temp-folder setup.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: fileURLToPath(new URL('../..', import.meta.url)),
    include: ['test/leak-check/*.leak.ts'],
    environment: 'node',
    setupFiles: ['test/helpers/temp-setup.ts'],
  },
});

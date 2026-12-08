// Test input (Plan 4 Task 15): an Astro app's config with a literal i18n.locales array, which the install steps extend
// with the pseudo-locale for the rendered stage.
import { defineConfig } from 'astro/config';

export default defineConfig({
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
    routing: { prefixDefaultLocale: true },
  },
});

// The IZZY example app (Plan 4 Task 19). Routing mirrors izzy.agency: every locale prefixed, no redirect from /.
import { defineConfig } from 'astro/config';
import { locales } from './src/i18n/locales.mjs';

export default defineConfig({
  output: 'static',
  i18n: {
    locales,
    defaultLocale: 'en',
    routing: { prefixDefaultLocale: true, redirectToDefaultLocale: false },
  },
  // the example's tokens (../tokens-dist/css/*.css) and fonts (../fonts/*) sit beside this app
  vite: { server: { fs: { allow: ['..'] } } },
});

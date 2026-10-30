// Test input: a Next.js project's ESLint config (create-next-app 16.4.3's eslint.config.mjs) with the kit's editor
// config spread after it, as the W1 setup guide's projects do (README.md).
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import izzyDs from 'izzy-ds/eslint/editor';

export default defineConfig([...nextVitals, ...nextTs, ...izzyDs, globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts'])]);

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// izzy-ds and @playwright/test are installed in <packageDir>, the runner's cwd; this file sits at the repo root. The
// suite gets the runner's own test and expect: its own import would find a second Playwright under a linked izzy-ds.
const fromPackage = createRequire(join(process.cwd(), 'package.json'));
const load = async (id) => import(pathToFileURL(fromPackage.resolve(id)).href);
const playwright = await load('@playwright/test');
const { defineRenderedSuite } = await load('izzy-ds/web/rendered');
defineRenderedSuite({ test: playwright.test ?? playwright.default.test, expect: playwright.expect ?? playwright.default.expect });

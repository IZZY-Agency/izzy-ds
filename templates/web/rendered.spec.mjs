import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// izzy-ds is installed in <packageDir>, the runner's cwd; this file sits at the repo root.
const suite = createRequire(join(process.cwd(), 'package.json')).resolve('izzy-ds/web/rendered');
const { defineRenderedSuite } = await import(pathToFileURL(suite).href);
defineRenderedSuite();

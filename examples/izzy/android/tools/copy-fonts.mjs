#!/usr/bin/env node
// Copies Plan 4's two variable fonts (examples/izzy/fonts/, OFL-1.1, pinned by fonts.lock.json) into the app's
// res/font/ under the lowercase names Android resources need. Each file is checked against its locked SHA-256 first;
// a mismatch or a missing entry exits 1 and writes nothing. It never downloads. The OFL texts stay in
// examples/izzy/fonts/ (no second copy).
// Run: node examples/izzy/android/tools/copy-fonts.mjs
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ANDROID = path.join(import.meta.dirname, '..');
const FONTS = path.join(ANDROID, '../fonts');
const OUT = path.join(ANDROID, 'app/src/main/res/font');

/** Locked file in examples/izzy/fonts/ → its name in res/font/. */
const COPIES = [
  ['SpaceGrotesk-Variable.ttf', 'space_grotesk.ttf'],
  ['JetBrainsMono-Variable.ttf', 'jetbrains_mono.ttf'],
];

function fail(message) {
  process.stderr.write(`copy-fonts: ${message}\n`);
  process.exit(1);
}

const lock = JSON.parse(readFileSync(path.join(FONTS, 'fonts.lock.json'), 'utf8'));
const checked = COPIES.map(([from, to]) => {
  const entry = lock.files.find((f) => f.path === from);
  if (entry === undefined) fail(`fonts.lock.json has no entry for ${from}`);
  const bytes = readFileSync(path.join(FONTS, from));
  const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (actual !== entry.sha256) fail(`${from} is ${actual}, fonts.lock.json pins ${entry.sha256}`);
  return { to, bytes };
});

mkdirSync(OUT, { recursive: true });
for (const { to, bytes } of checked) writeFileSync(path.join(OUT, to), bytes);
process.stdout.write(`copy-fonts: ${checked.map((c) => c.to).join(', ')} written to app/src/main/res/font\n`);

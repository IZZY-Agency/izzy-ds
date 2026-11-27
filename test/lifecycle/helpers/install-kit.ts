// What a package manager's install of izzy-ds leaves under `<dir>/node_modules` (test input): the package's manifest at
// `version`, its bin script, and the launcher localCli runs (`.bin/izzy-ds`, a link to the script; `izzy-ds.cmd` on
// Windows). cliCommand names the local install only when all three are there (Codex review A3-11). `launcher: false`
// leaves the launcher out, as a partial install does.
import fs from 'node:fs';
import path from 'node:path';

export function installKit(root: string, version: string, dir = '.', opts: { launcher?: boolean } = {}): void {
  const mods = path.join(root, ...(dir === '.' ? [] : dir.split('/')), 'node_modules');
  fs.mkdirSync(path.join(mods, 'izzy-ds', 'dist', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(mods, 'izzy-ds', 'package.json'), JSON.stringify({ name: 'izzy-ds', version, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  fs.writeFileSync(path.join(mods, 'izzy-ds', 'dist', 'cli', 'index.js'), '#!/usr/bin/env node\n', { mode: 0o755 });
  if (opts.launcher === false) return;
  fs.mkdirSync(path.join(mods, '.bin'), { recursive: true });
  if (process.platform === 'win32') fs.writeFileSync(path.join(mods, '.bin', 'izzy-ds.cmd'), '@ECHO off\r\n');
  else if (!fs.existsSync(path.join(mods, '.bin', 'izzy-ds'))) fs.symlinkSync('../izzy-ds/dist/cli/index.js', path.join(mods, '.bin', 'izzy-ds'));
}

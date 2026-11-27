// What a package manager's install of izzy-ds leaves under `<dir>/node_modules` (test input): the package's manifest at
// `version`, its bin script, and the launcher localCli runs (`.bin/izzy-ds`, a link to the script; `izzy-ds.cmd` on
// Windows). cliCommand names the local install only when all three are there (Codex review A3-11). `launcher: false`
// leaves the launcher out, as a partial install does.
import fs from 'node:fs';
import path from 'node:path';

// npm's cmd-shim for a bin `dist/cli/index.js` (npm 10's `node_modules/.bin/<name>.cmd`, byte for byte): what launcherRuns
// reads on Windows, and what a printed command runs there (Codex re-check R1-10).
export const CMD_SHIM =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n' +
  '  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n' +
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\..\\izzy-ds\\dist\\cli\\index.js" %*\r\n';
// The bin script (test input): prints `ran <its arguments>`, so a test can run a printed command through the launcher.
export const BIN_SCRIPT = "#!/usr/bin/env node\nconsole.log(`ran ${process.argv.slice(2).join(' ')}`);\n";

export function installKit(root: string, version: string, dir = '.', opts: { launcher?: boolean } = {}): void {
  const mods = path.join(root, ...(dir === '.' ? [] : dir.split('/')), 'node_modules');
  fs.mkdirSync(path.join(mods, 'izzy-ds', 'dist', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(mods, 'izzy-ds', 'package.json'), JSON.stringify({ name: 'izzy-ds', version, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  fs.writeFileSync(path.join(mods, 'izzy-ds', 'dist', 'cli', 'index.js'), BIN_SCRIPT, { mode: 0o755 });
  if (opts.launcher === false) return;
  fs.mkdirSync(path.join(mods, '.bin'), { recursive: true });
  if (process.platform === 'win32') fs.writeFileSync(path.join(mods, '.bin', 'izzy-ds.cmd'), CMD_SHIM);
  else if (!fs.existsSync(path.join(mods, '.bin', 'izzy-ds'))) fs.symlinkSync('../izzy-ds/dist/cli/index.js', path.join(mods, '.bin', 'izzy-ds'));
}

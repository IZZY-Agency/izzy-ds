// Makes plugins/izzy-ds/skills/izzy-ds/ equal to skills/izzy-ds/ (the same names, bytes and executable bits) and
// plugins/izzy-ds/LICENSE equal to LICENSE: the plugin's folder is installed on its own, so it carries the notice MIT
// asks for. It is the only writer of both; nobody edits them by hand. Run it from the repo root:
// npm run sync:plugin-skill. A copy and not a link: Claude Code drops links that leave a plugin's folder (spec §12).
// No link is followed, and no file is written over: a changed one is removed and made anew, so a hard link to it
// somewhere else keeps its bytes and mode.
import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const SOURCE = 'skills/izzy-ds';
const COPY = 'plugins/izzy-ds/skills/izzy-ds';
const LICENSE = 'LICENSE';
const LICENSE_COPY = 'plugins/izzy-ds/LICENSE';

const fail = (message) => {
  process.stderr.write(`sync:plugin-skill: ${message}\n`);
  process.exit(1);
};

const statOf = (file) => lstatSync(file, { throwIfNoEntry: false });

/** Refuses a link, or anything that isn't a folder, at `rel` or on the way to it. A missing part is fine. */
function checkFolders(rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const part = parts.slice(0, i).join('/');
    const stat = statOf(part);
    if (stat === undefined) return;
    if (stat.isSymbolicLink()) fail(`${part} is a symlink; nothing was written`);
    if (!stat.isDirectory()) fail(`${part} is not a folder; nothing was written`);
  }
}

/** Every file of the skill, read before anything is written, so a refusal leaves the copy as it was. */
function sourceFiles(rel = '') {
  const files = [];
  for (const name of readdirSync(path.join(SOURCE, rel)).sort()) {
    const child = rel === '' ? name : `${rel}/${name}`;
    const stat = lstatSync(path.join(SOURCE, child));
    if (stat.isDirectory()) files.push(...sourceFiles(child));
    else if (stat.isFile()) files.push({ rel: child, mode: stat.mode & 0o777 });
    else fail(`${SOURCE}/${child} is ${stat.isSymbolicLink() ? 'a symlink' : 'not a regular file'}; nothing was written`);
  }
  return files;
}

// Removes what the skill doesn't have under that exact name: a stale file or folder, a link, a file where a folder is
// wanted and the reverse. Names are compared as listed, so a change of letter case is a removal and a new file.
function prune(wanted, folders, rel = '') {
  for (const name of readdirSync(path.join(COPY, rel)).sort()) {
    const child = rel === '' ? name : `${rel}/${name}`;
    const file = path.join(COPY, child);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      prune(wanted, folders, child);
      if (!folders.has(child) && readdirSync(file).length === 0) rmSync(file, { recursive: true });
    } else if (!stat.isFile() || !wanted.has(child)) {
      unlinkSync(file); // the link itself, never what it points at
      process.stdout.write(`removed ${COPY}/${child}\n`);
      changed = true;
    }
  }
}

// Makes `to` a file with the bytes of `from` and `mode`, unless it already is one with those bytes and executable bits.
// What is there is removed first, never written through; COPYFILE_EXCL fails rather than write over a newcomer.
function put(from, to, mode) {
  const have = statOf(to);
  if (have?.isFile() && (have.mode & 0o111) === (mode & 0o111) && readFileSync(from).equals(readFileSync(to))) return;
  mkdirSync(path.dirname(to), { recursive: true });
  if (have !== undefined) unlinkSync(to);
  copyFileSync(from, to, constants.COPYFILE_EXCL);
  chmodSync(to, mode);
  process.stdout.write(`wrote ${to}\n`);
  changed = true;
}

if (process.argv.length > 2) fail('takes no arguments');
if (statOf(SOURCE) === undefined) fail(`there is no ${SOURCE} here; run it from the repo root`);
checkFolders(SOURCE);
checkFolders(COPY);
const licence = statOf(LICENSE);
if (!licence?.isFile()) fail(`${LICENSE} is ${licence?.isSymbolicLink() ? 'a symlink' : 'not a regular file'}; nothing was written`);
if (statOf(LICENSE_COPY)?.isDirectory()) fail(`${LICENSE_COPY} is a folder; nothing was written`);
const files = sourceFiles();
const wanted = new Set(files.map((f) => f.rel));
const folders = new Set(files.flatMap((f) => f.rel.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))));

let changed = false;
mkdirSync(COPY, { recursive: true });
prune(wanted, folders);
for (const { rel, mode } of files) put(`${SOURCE}/${rel}`, `${COPY}/${rel}`, mode);
put(LICENSE, LICENSE_COPY, licence.mode & 0o777);
if (!changed) process.stdout.write(`${COPY} already matches ${SOURCE}\n`);

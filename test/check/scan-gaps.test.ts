// Issue #121: what an adoption scan could not look at is an entry of `unsupported`, which adopt's "Not checked" section and
// doctor's styling lines read. Every file here is a test input.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { scanAndroid } from '../../src/adapters/android/scan.js';
import { webScan } from '../../src/adapters/web/scan.js';
import { scanGapText } from '../../src/check/gaps.js';
import { tempDir } from '../helpers/temp.js';

const write = (root: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out

it.skipIf(!asUser).each([
  ['web', (root: string) => webScan(root), 'css', '.a { color: #ff0000 }\n', ['node_modules/x']],
  ['Android', scanAndroid, 'kt', 'val a = Color(0xFFFF0000)\n', ['build/x', 'app/build/generated']],
] as const)('the %s scan names a folder it could not list and a file whose name it cannot use, and reads the rest', async (_, scan, ext, text, generated) => {
  const root = realpathSync(tempDir('izzy-scan-gaps-'));
  for (const rel of ['src/a', 'src/locked/b', 'src/o\\dd', ...generated.map((d) => `${d}/c`)]) write(root, `${rel}.${ext}`, text);
  write(root, 'src/o\\dd.txt', 'a note no scan reads\n');
  const dirs = ['src/locked', ...generated];
  for (const d of dirs) chmodSync(path.join(root, d), 0o000);
  try {
    const { values, unsupported } = await scan(root);
    expect(values.map((v) => v.file)).toEqual([`src/a.${ext}`]);
    expect(unsupported).toEqual([
      "src/locked: a folder that can't be read; what it holds is not scanned",
      `"src/o\\\\dd.${ext}": its name holds a control character or a backslash, so izzy-ds can't pass it to a tool; not scanned`,
    ]);
  } finally {
    for (const d of dirs) chmodSync(path.join(root, d), 0o755);
  }
});

it('scanGapText: the project root, and a name that starts like a Windows drive', () => {
  expect(scanGapText({ path: '.', kind: 'folder', why: 'unreadable', code: 'EACCES' })).toBe("the project's root folder can't be read; what it holds is not scanned");
  expect(scanGapText({ path: 'c:dir', kind: 'folder', why: 'name' })).toBe('"c:dir": its name starts like a Windows drive, so izzy-ds can\'t pass it to a tool; not scanned');
});

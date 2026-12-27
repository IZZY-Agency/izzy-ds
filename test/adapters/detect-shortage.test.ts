// Review 1 of #329, finding 1: a file that can't be opened because too many are open is neither absent nor refused by a
// permission, so looking for a project ends there and says to try again. No test can use up the machine's file handles, so
// the open of one path answers the code; every other call is the real one. Every project here is a test input.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectAndroid } from '../../src/adapters/android/detect.js';
import { detectIos } from '../../src/adapters/ios/detect.js';
import { projectFileGap } from '../../src/adapters/project-files.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';

const short = vi.hoisted(() => ({ file: '', code: '', lookups: 0 })); // `lookups`: how many lstats of the file still fail
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const open = async (...a: Parameters<typeof fs.open>) => {
    if (short.file !== '' && String(a[0]).endsWith(short.file)) throw Object.assign(new Error(`${short.code}: test input`), { code: short.code });
    return fs.open(...a);
  };
  const lstat = async (...a: Parameters<typeof fs.lstat>) => {
    if (short.lookups > 0 && String(a[0]).endsWith('site/package.json') && short.lookups-- > 0) throw Object.assign(new Error('EIO: test input'), { code: 'EIO' });
    return fs.lstat(...a);
  };
  return { ...fs, open, lstat, default: { ...fs, open, lstat } };
});
afterEach(() => { Object.assign(short, { file: '', lookups: 0 }); });

const IOS = path.resolve('test/fixtures/ios/detect');
const files: Record<string, string> = {
  'site/package.json': '{ "dependencies": { "astro": "7.0.0" } }',
  'android/settings.gradle.kts': 'include(name)\n',
  'android/app/own.gradle.kts': 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n',
  'ios/App.xcodeproj/project.pbxproj': readFileSync(path.join(IOS, 'ios-app/ios/App.xcodeproj/project.pbxproj'), 'utf8'),
  'ios/App/AppApp.swift': readFileSync(path.join(IOS, 'entries/swiftui-app.swift'), 'utf8'),
};
function project(): string {
  const root = tempDir('izzy-ds-shortage-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const web = (root: string) => webAdapter.detect(root);

describe.each(['EMFILE', 'ENFILE'])('a project search that meets %s', (code) => {
  it.each([
    ['web', web, 'site/package.json'],
    ['Android, the settings', detectAndroid, 'android/settings.gradle.kts'],
    ['Android, a script of any name', detectAndroid, 'android/app/own.gradle.kts'],
    ['iOS, the project file', detectIos, 'ios/App.xcodeproj/project.pbxproj'],
    ['iOS, a Swift source', detectIos, 'ios/App/AppApp.swift'],
  ])('%s: ends there, naming the file', async (_name, detect, file) => {
    const root = project();
    expect(await detect(root)).toEqual({ found: true, gaps: [] });
    Object.assign(short, { file, code });
    await expect(detect(root)).rejects.toThrow(`${file} can't be read (${code}): too many files are open on this machine; try again`);
  });
});

it('adopt writes no report then', async () => {
  const root = project();
  Object.assign(short, { file: 'site/package.json', code: 'EMFILE' });
  await expect(adoptCommand({}, fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') }))).rejects.toThrow(/site\/package\.json can't be read \(EMFILE\).*try again$/);
  expect(existsSync(path.join(root, '.izzy-ds'))).toBe(false);
});

// review 2 of #329, finding 4: the kind and the owner are of one lookup; a second one that answers can't confirm the first
it.skipIf(process.platform === 'win32')('a link whose one lookup fails is not taken for a file of this user', async () => {
  const root = tempDir('izzy-ds-shortage-');
  mkdirSync(path.join(root, 'site'));
  writeFileSync(path.join(root, 'site/app.json'), '{}');
  symlinkSync('app.json', path.join(root, 'site/package.json'));
  short.lookups = 1;
  const gap = await projectFileGap(root, 'site/package.json', Object.assign(new Error('x'), { code: 'EACCES' }));
  expect(gap).toEqual({ path: 'site/package.json', kind: 'file', why: 'unreadable', code: 'EACCES', owner: 'unknown' });
  expect(short.lookups).toBe(0);
});

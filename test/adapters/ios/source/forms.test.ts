// Issue #296, and the review of #310: iOS compares a changed path with a walked one as web and Android do, by the file system's
// own answer (repoPaths, src/core/glob.ts), where it compared both in NFC on every volume. Only the selection is called here,
// which starts no tool, so the cases of a volume that keeps two Unicode forms apart run on CI's Linux job. Test inputs.
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { iosCopyUnits } from '../../../../src/adapters/ios/source/copy.js';
import { iosSourceFiles, swiftForTools } from '../../../../src/adapters/ios/source/files.js';
import { formsAreOne } from '../../../support/unicode.js';
import { ctx, repo } from './support.js';

// The real lstatSync, but ENOENT for the paths a test puts here: a volume that keeps the two forms apart.
const absent = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const lstatSync = (...a: Parameters<typeof fs.lstatSync>) => {
    if (absent.has(String(a[0]))) throw Object.assign(new Error('ENOENT: test input'), { code: 'ENOENT' });
    return fs.lstatSync(...a);
  };
  return { ...fs, lstatSync };
});
afterEach(() => absent.clear());

const SWIFT = '// test input\nlet a = 1\n';
const CATALOG = '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}';
const NAMES = { NFC: 'ios/App/Caf\u00e9', NFD: 'ios/App/Cafe\u0301' } as const;
const orders = [['NFC', 'NFD'], ['NFD', 'NFC']] as const;
const edit = (root: string, file: string) => ctx(root, { scope: { all: false, files: [file], components: [] }, translations: ['ios/**/*.xcstrings'] });

describe.each(orders)('listed in %s, changed in %s', (listed, changed) => {
  const [disk, named] = [NAMES[listed], NAMES[changed]];
  it.runIf(formsAreOne())('one entry: a file is in scope as the disk lists it, and for the tools as the scope names it', async () => {
    const root = await repo({ [`${disk}.swift`]: SWIFT, [`${disk}.xcstrings`]: CATALOG });
    expect((await iosSourceFiles(edit(root, `${named}.swift`))).inScope).toEqual([`${disk}.swift`]);
    expect(await swiftForTools(edit(root, `${named}.swift`))).toEqual([`${named}.swift`]);
    expect((await iosCopyUnits(edit(root, `${named}.xcstrings`))).units).toHaveLength(1);
  });

  it.runIf(formsAreOne() && process.platform !== 'win32')('one entry: a link is named as the disk lists it, and is no file for the tools', async () => {
    const root = await repo({ 'ios/Real.swift': SWIFT });
    mkdirSync(path.join(root, 'ios/App'), { recursive: true });
    symlinkSync('../Real.swift', path.join(root, `${disk}.swift`));
    expect((await iosSourceFiles(edit(root, `${named}.swift`))).links).toEqual([`${disk}.swift`]);
    expect(await swiftForTools(edit(root, `${named}.swift`))).toEqual([]);
  });

  it('another entry: the change is not of this file or catalog', async () => {
    const root = await repo({ [`${disk}.swift`]: SWIFT, [`${disk}.xcstrings`]: CATALOG });
    for (const ext of ['swift', 'xcstrings']) absent.add(path.join(root, `${named}.${ext}`));
    expect((await iosSourceFiles(edit(root, `${named}.swift`))).inScope).toEqual([]);
    expect(await swiftForTools(edit(root, `${named}.swift`))).toEqual([]);
    expect((await iosCopyUnits(edit(root, `${named}.xcstrings`))).units).toEqual([]);
  });

  it.skipIf(formsAreOne())('two entries on this volume, a file and a link: each is its own', async () => {
    const root = await repo({ [`${disk}.swift`]: SWIFT, 'ios/Real.swift': SWIFT });
    symlinkSync('../Real.swift', path.join(root, `${named}.swift`));
    const ofLink = await iosSourceFiles(edit(root, `${named}.swift`));
    expect([ofLink.inScope, ofLink.links]).toEqual([[], [`${named}.swift`]]);
    expect(await swiftForTools(edit(root, `${named}.swift`))).toEqual([]);
    const ofFile = await iosSourceFiles(edit(root, `${disk}.swift`));
    expect([ofFile.inScope, ofFile.links]).toEqual([[`${disk}.swift`], []]);
    expect(await swiftForTools(edit(root, `${disk}.swift`))).toEqual([`${disk}.swift`]);
  });
});

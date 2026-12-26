// Issue #121: the iOS source stage names what its two walks (source, translations) could not look at: one `error` unit per
// folder or name, whatever else the stage does. The tools are fakes and every file is a test input, so this runs on Linux too.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { formsAreOne } from '../../../support/unicode.js';
import { ctx, deps, repo, tools } from './support.js';

const SWIFT = '// test input\nlet a = 1\n';
const CATALOG = '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}';
const CATALOGS = ['ios/**/*.xcstrings'];
const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out

type Over = Parameters<typeof ctx>[1] & { rejected?: string[] };
/** The units of a run over `files` while the folders `locked` can't be listed: [unit, outcome]; `details` has the messages. */
async function run(files: string[], locked: string[], over: Over = {}, d: Parameters<typeof deps>[1] = {}) {
  const root = await repo({});
  for (const f of files) { // by hand: makeRepo takes no name a repo path can't hold
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), f.endsWith('.xcstrings') ? CATALOG : SWIFT);
  }
  for (const dir of locked) chmodSync(path.join(root, dir), 0o000);
  try {
    const { rejected, ...rest } = over;
    const units = await runIosSource({ ...ctx(root, rest), ...(rejected === undefined ? {} : { rejected }) }, deps(tools().exec, d), { catalogGate: async () => [] });
    return { units: units.map((u) => [u.unit, u.outcome]), details: units.map((u) => u.detail ?? '') };
  } finally {
    for (const dir of locked) chmodSync(path.join(root, dir), 0o755);
  }
}
const scope = (...files: string[]) => ({ all: false as const, files, components: [] });

describe.skipIf(!asUser)('a folder that cannot be listed', () => {
  it('under the source globs is an error beside the files that were checked, and says which key to narrow', async () => {
    const { units, details } = await run(['ios/App/A.swift', 'ios/Locked/B.swift'], ['ios/Locked']);
    expect(units).toEqual([['ios:source:unread:ios/Locked', 'error'], ['ios:source:ios/App/A.swift', 'pass']]);
    expect(details[0]).toBe("ios/Locked can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx ios/Locked from the repository root) or narrow platforms.ios.source, then check again");
  });

  it('under the translations globs alone is an error of the copy rules', async () => {
    const { units, details } = await run(['ios/App/A.swift', 'strings/Locked/B.xcstrings'], ['strings/Locked'], { translations: ['strings/**/*.xcstrings'] });
    expect(units).toEqual([['ios:source:copy:unread:strings/Locked', 'error'], ['ios:source:ios/App/A.swift', 'pass']]);
    expect(details[0]).toContain('or narrow platforms.ios.translations, then');
  });

  it('under both is said once, with both keys', async () => {
    const { units, details } = await run(['ios/App/A.swift', 'ios/Locked/B.swift'], ['ios/Locked'], { translations: CATALOGS });
    expect(units).toEqual([['ios:source:unread:ios/Locked', 'error'], ['ios:source:ios/App/A.swift', 'pass']]);
    expect(details[0]).toContain('or narrow platforms.ios.source and platforms.ios.translations, then');
  });

  it('is said when there is no file left to check, and when a tool is missing', async () => {
    expect((await run(['ios/Locked/B.swift'], ['ios/Locked'])).units).toEqual([['ios:source:unread:ios/Locked', 'error']]);
    const { units } = await run(['ios/App/A.swift', 'ios/Locked/B.swift'], ['ios/Locked'], {}, { env: { PATH: '/usr/bin' } });
    expect(units).toEqual([['ios:source:unread:ios/Locked', 'error'], ['ios:source:xcode', 'error']]);
  });

  it('is nothing outside the globs, and in a folder the stage never reads', async () => {
    const never = ['ios/.build', 'ios/Pods', 'ios/DerivedData', 'ios/.izzy-ds'];
    const { units } = await run(['ios/App/A.swift', 'data/db/x.swift', ...never.map((d) => `${d}/x.swift`)], ['data/db', ...never], { translations: ['ios/App/*.xcstrings'] });
    expect(units).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    expect((await run(['ios/App/A.swift', 'ios/Gen/B.swift'], ['ios/Gen'], { generated: ['ios/Gen/**'] })).units).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
  });

  it('at edit, is an error only for a changed file the stage would read there, in either Unicode form where the volume takes both for one name', async () => {
    const [onDisk, named] = ['ios/E\u0301cran', 'ios/\u00c9cran'];
    const files = ['ios/App/A.swift', `${onDisk}/B.swift`];
    const edit = async (...changed: string[]) => (await run(files, [onDisk], { tier: 'edit', translations: [...CATALOGS, 'ios/*/.izzy-ds/*'], scope: scope(...changed) })).units;
    for (const dir of formsAreOne() ? [onDisk, named] : [onDisk]) {
      expect(await edit(`${dir}/B.swift`)).toEqual([[`ios:source:unread:${onDisk}`, 'error']]);
      expect(await edit(`${dir}/B.xcstrings`)).toEqual([[`ios:source:copy:unread:${onDisk}`, 'error']]);
    }
    expect(await edit('ios/App/A.swift')).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    expect(await edit(...[onDisk, named].flatMap((dir) => ['B.md', 'Pods/B.swift', 'node_modules/B.swift', '.izzy-ds/B.xcstrings', 'node_modules/B.xcstrings'].map((f) => `${dir}/${f}`)))).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('a name no path can hold', () => {
  const names = { swift: 'ios/App/o\\dd.swift', md: 'ios/App/o\\dd.md', catalog: 'ios/App/o\\dd.xcstrings', pod: 'ios/Pods/o\\dd.swift', kit: 'ios/.izzy-ds/o\\dd.xcstrings' };
  const unread = (prefix: string, name: string) => [`${prefix}:unread:${JSON.stringify(name)}`, 'error'];

  it('is an error for a file the stage would read, and nothing for another', async () => {
    const { units } = await run(['ios/App/A.swift', ...Object.values(names)], [], { source: ['ios/**'], translations: ['ios/**'] });
    expect(units).toEqual([unread('ios:source', names.swift), unread('ios:source:copy', names.catalog), ['ios:source:ios/App/A.swift', 'pass']]);
  });

  // the scope can't hold these names, so the run hands them over beside it (AdapterContext.rejected)
  it('at edit, is an error when it is the changed one', async () => {
    const edit = async (...rejected: string[]) => (await run(['ios/App/A.swift', ...Object.values(names)], [], { tier: 'edit', translations: ['ios/**'], scope: scope(), rejected })).units;
    expect(await edit()).toEqual([]);
    expect(await edit(names.swift)).toEqual([unread('ios:source', names.swift)]);
    expect(await edit(names.catalog)).toEqual([unread('ios:source:copy', names.catalog)]);
    expect(await edit(names.md, names.pod, names.kit)).toEqual([]);
  });
});

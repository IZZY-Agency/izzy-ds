// The app-entry edit (Plan 5 Task 10 step 7). A fake Exec answers the checker's `entry` with the answers the real
// checker gives (EntryTests.swift pins them; install.e2e.test.ts runs the real binary), so this file runs on Linux.
// Every Swift text here is a test input.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { entryEdit, GALLERY_IMPORT, GALLERY_MODIFIER } from '../../../../src/adapters/ios/install/entry.js';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { tempDir } from '../../../helpers/temp.js';
import { deps, OPTIONS, tools, type Call } from '../source/support.js';

const A = 'import SwiftUI\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
const B = 'import SwiftUI\n// \u00c9cran d\'accueil\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
const answer = (over: object) => ({ version: 1, found: true, importLine: 1, modifierOffset: 96, galleryImported: false, ...over });

function repoWith(files: Record<string, string>): string {
  const root = tempDir('izzy-ds-ios-entry-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

/** A fake checker answering per requested file. */
function checker(answers: Record<string, object>) {
  return tools({
    checker: (c: Call) => {
      const req = JSON.parse(c.opts.input!) as { file: string };
      return { stdout: JSON.stringify(answers[req.file]) };
    },
  });
}

async function refusal(p: Promise<unknown>): Promise<IosInstallError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(IosInstallError);
  return err as IosInstallError;
}

describe('entryEdit', () => {
  it('A: adds the import after the last import and the modifier after the root view', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': A, 'App/ContentView.swift': 'struct ContentView {}\n' });
    const { exec, calls } = checker({ 'App/FixtureApp.swift': answer({}) });
    const step = await entryEdit(root, OPTIONS, ['App/ContentView.swift', 'App/FixtureApp.swift'], deps(exec));
    expect(step).toEqual({
      kind: 'integrate',
      path: 'App/FixtureApp.swift',
      before: A,
      after: 'import SwiftUI\nimport IzzyDSGallery\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView().izzyDSGallery(IzzyGalleryStates.self) } } }\n',
      description: expect.stringContaining('IzzyDSGallery'),
    });
    expect(calls.map((c) => c.args)).toEqual([['entry', '--request', '-']]);
    expect(JSON.parse(calls[0]!.opts.input!)).toEqual({ version: 1, file: 'App/FixtureApp.swift', text: A });
  });

  it('B: the byte offset is converted, so a non-ASCII line above does not shift the modifier', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': B });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ modifierOffset: 116 }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    expect(step?.kind === 'integrate' && step.after).toBe(B.replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`).replace('import SwiftUI\n', `import SwiftUI\n${GALLERY_IMPORT}\n`));
  });

  it('keeps CRLF line endings, with an emoji before the insertion point', async () => {
    const text = 'import SwiftUI\r\nimport Observation\r\n// \u{1F3E0} home\r\n@main\r\nstruct FixtureApp: App {\r\n    var body: some Scene {\r\n        WindowGroup {\r\n            RootView(title: "\u{1F600}")\r\n                .tint(.blue)\r\n        }\r\n    }\r\n}\r\n';
    const end = text.indexOf('.tint(.blue)') + '.tint(.blue)'.length;
    const root = repoWith({ 'App/FixtureApp.swift': text });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importLine: 2, modifierOffset: Buffer.byteLength(text.slice(0, end)) }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    const after = step?.kind === 'integrate' ? step.after : '';
    expect(after).toBe(text.slice(0, end).replace('import Observation\r\n', `import Observation\r\n${GALLERY_IMPORT}\r\n`) + GALLERY_MODIFIER + text.slice(end));
  });

  it('adds only the modifier when the import is already there', async () => {
    const text = A.replace('import SwiftUI\n', 'import SwiftUI\nimport IzzyDSGallery\n');
    const root = repoWith({ 'App/FixtureApp.swift': text });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importLine: 2, modifierOffset: 96 + 21, galleryImported: true }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    expect(step?.kind === 'integrate' && step.after).toBe(text.replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`));
  });

  it('gives no step for a file already wired, and spawns nothing', async () => {
    const wired = A.replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`);
    const root = repoWith({ 'App/FixtureApp.swift': wired });
    const { exec, calls } = checker({});
    expect(await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec))).toBeNull();
    expect(calls).toEqual([]);
  });

  it('refuses two @main App files', async () => {
    const root = repoWith({ 'App/One.swift': A, 'App/Two.swift': A });
    const { exec } = checker({ 'App/One.swift': answer({}), 'App/Two.swift': answer({}) });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/One.swift', 'App/Two.swift'], deps(exec)));
    expect(err.message).toMatch(/App\/One\.swift.*App\/Two\.swift/s);
  });

  it('refuses a shape it does not edit, naming the file and both lines to add by hand (Review Focus 5)', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': A });
    const { exec } = checker({ 'App/FixtureApp.swift': { version: 1, found: false, importLine: 0, modifierOffset: 0, galleryImported: false, message: 'its WindowGroup closure is not one view expression' } });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
    expect(err.file).toBe('App/FixtureApp.swift');
    expect(err.message).toContain('its WindowGroup closure is not one view expression');
    expect(err.message).toContain(GALLERY_IMPORT);
    expect(err.message).toContain(GALLERY_MODIFIER);
  });

  it('off macOS: refuses naming the candidate file and both lines, and spawns nothing', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': A });
    const { exec, calls } = checker({});
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec, { os: 'linux' })));
    expect(err.file).toBe('App/FixtureApp.swift');
    expect(err.message).toMatch(/macOS/);
    expect(err.message).toContain(GALLERY_IMPORT);
    expect(err.message).toContain(GALLERY_MODIFIER);
    expect(calls).toEqual([]);
  });

  it('refuses an answer that does not fit the file (an offset inside a character, or past its end)', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': B });
    for (const modifierOffset of [19, 1000]) {
      const { exec } = checker({ 'App/FixtureApp.swift': answer({ modifierOffset }) });
      expect((await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)))).message).toMatch(/checker/);
    }
    const { exec } = checker({ 'App/FixtureApp.swift': { ...answer({}), extra: 1 } });
    await expect(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec))).rejects.toThrow(/checker/);
  });

  it('refuses an entry file reached through a link, naming it, and spawns nothing', async () => {
    const root = repoWith({ 'Real/FixtureApp.swift': A });
    symlinkSync('Real', path.join(root, 'App'));
    const { exec, calls } = checker({});
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
    expect(err.message).toMatch(/App.*link/);
    expect(calls).toEqual([]);
  });
});

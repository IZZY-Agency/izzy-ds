// The app-entry edit (Plan 5 Task 10 step 7). A fake Exec answers the checker's `entry` with the answers the real
// checker gives (EntryTests.swift pins them; install.e2e.test.ts runs the real binary), so this file runs on Linux.
// Every Swift text here is a test input.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { entryEdit, GALLERY_IMPORT, GALLERY_MODIFIER } from '../../../../src/adapters/ios/install/entry.js';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { tempDir } from '../../../helpers/temp.js';
import { deps, OPTIONS, tools, type Call } from '../source/support.js';

const A = 'import SwiftUI\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
const B = 'import SwiftUI\n// \u00c9cran d\'accueil\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
// The checker's answer (version 2, review H10-H12): byte offsets for both edits, and what is already there.
const answer = (over: object) => ({ version: 2, found: true, importOffset: 15, galleryImported: false, modifierApplied: false, modifierOffset: 96, ...over });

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
    expect(JSON.parse(calls[0]!.opts.input!)).toEqual({ version: 2, file: 'App/FixtureApp.swift', text: A });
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
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importOffset: Buffer.byteLength(text.slice(0, text.indexOf('// '))), modifierOffset: Buffer.byteLength(text.slice(0, end)) }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    const after = step?.kind === 'integrate' ? step.after : '';
    expect(after).toBe(text.slice(0, end).replace('import Observation\r\n', `import Observation\r\n${GALLERY_IMPORT}\r\n`) + GALLERY_MODIFIER + text.slice(end));
  });

  it('adds only the modifier when the import is already there', async () => {
    const text = A.replace('import SwiftUI\n', 'import SwiftUI\nimport IzzyDSGallery\n');
    const root = repoWith({ 'App/FixtureApp.swift': text });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 36, modifierOffset: 96 + 21, galleryImported: true }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    expect(step?.kind === 'integrate' && step.after).toBe(text.replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`));
  });

  it('gives no step when the checker finds both the import and the modifier on the root view', async () => {
    const wired = A.replace('import SwiftUI\n', `import SwiftUI\n${GALLERY_IMPORT}\n`).replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`);
    const root = repoWith({ 'App/FixtureApp.swift': wired });
    const { exec, calls } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 36, galleryImported: true, modifierApplied: true, modifierOffset: 96 + 21 + GALLERY_MODIFIER.length }) });
    expect(await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec))).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('H11: the modifier without the import gets only the import', async () => {
    const half = A.replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`);
    const root = repoWith({ 'App/FixtureApp.swift': half });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ modifierApplied: true, modifierOffset: 96 + GALLERY_MODIFIER.length }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    expect(step?.kind === 'integrate' && step.after).toBe(half.replace('import SwiftUI\n', `import SwiftUI\n${GALLERY_IMPORT}\n`));
  });

  it('H11: ".izzyDSGallery(" in a comment is not the modifier: the checker decides, and the modifier is added', async () => {
    const text = `// .izzyDSGallery(IzzyGalleryStates.self) goes below\n${A}`;
    const shift = text.length - A.length;
    const root = repoWith({ 'App/FixtureApp.swift': text });
    const { exec, calls } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 15 + shift, modifierOffset: 96 + shift }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    expect(calls).toHaveLength(1);
    expect(step?.kind === 'integrate' && step.after).toContain(`ContentView()${GALLERY_MODIFIER}`);
  });

  it('H10: no place the checker can prove for the import is a refusal naming why and both lines', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': A });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 0, importMessage: 'more code follows the last import on its line' }) });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
    expect(err.message).toMatch(/more code follows the last import.*IzzyDSGallery.*izzyDSGallery\(IzzyGalleryStates/s);
  });

  it('H10: a byte-order mark stays at byte zero, the edits at the checker\'s offsets', async () => {
    const text = `\ufeff${A}`;
    const root = repoWith({ 'App/FixtureApp.swift': text });
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 18, modifierOffset: 99 }) });
    const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec));
    const after = step?.kind === 'integrate' ? step.after : '';
    expect(after.charCodeAt(0)).toBe(0xfeff);
    expect(after.slice(1)).toBe(A.replace('import SwiftUI\n', `import SwiftUI\n${GALLERY_IMPORT}\n`).replace('ContentView()', `ContentView()${GALLERY_MODIFIER}`));
  });

  it('refuses two @main App files', async () => {
    const root = repoWith({ 'App/One.swift': A, 'App/Two.swift': A });
    const { exec } = checker({ 'App/One.swift': answer({}), 'App/Two.swift': answer({}) });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/One.swift', 'App/Two.swift'], deps(exec)));
    expect(err.message).toMatch(/App\/One\.swift.*App\/Two\.swift/s);
  });

  it('refuses a shape it does not edit, naming the file and both lines to add by hand (Review Focus 5)', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': A });
    const { exec } = checker({ 'App/FixtureApp.swift': { version: 2, found: false, importOffset: 0, galleryImported: false, modifierApplied: false, modifierOffset: 0, message: 'its WindowGroup closure is not one view expression' } });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
    expect(err.file).toBe('App/FixtureApp.swift');
    expect(err.message).toContain('its WindowGroup closure is not one view expression');
    expect(err.message).toContain(GALLERY_IMPORT);
    expect(err.message).toContain(GALLERY_MODIFIER);
  });

  // Task 11 real run: `init --scaffold --platforms ios` on a UIKit app said to add the modifier "to the root view inside
  // its WindowGroup", which a UIKit app hasn't. Only positive evidence refuses it as not a SwiftUI app (coordinator ruling:
  // an explicit --platforms ios never rests on detection's rule): its @main type is a class whose own clause doesn't name
  // App, and no extension in the file gives it App. On any host, before the checker runs. The entries are the real
  // UIKit, React Native and Flutter templates (test/fixtures/ios/detect/entries/README.md).
  const entry = (name: string) => readFileSync(path.join(import.meta.dirname, '../../../fixtures/ios/detect/entries', name), 'utf8');

  it('refuses an app delegate class entry as not a SwiftUI app, with no WindowGroup advice, and spawns nothing', async () => {
    for (const name of ['uikit-appdelegate.swift', 'react-native-appdelegate.swift', 'flutter-appdelegate.swift']) {
      for (const os of ['darwin', 'linux'] as const) {
        const root = repoWith({ 'App/AppDelegate.swift': entry(name) });
        const { exec, calls } = checker({});
        const err = await refusal(entryEdit(root, OPTIONS, ['App/AppDelegate.swift'], deps(exec, { os })));
        expect(err.file, name).toBe('App/AppDelegate.swift');
        expect(err.message, name).toContain('is not a SwiftUI app');
        expect(err.message, name).not.toContain('WindowGroup');
        expect(err.message, name).not.toContain('Capacitor');
        expect(calls, name).toEqual([]);
      }
    }
  });

  // Detection leaves Capacitor out, but its template's entry is a SwiftUI App, and an App given by an extension is one
  // too: both go to the checker, whose answer decides, as before.
  it('asks the checker about a Capacitor App and an App declared in an extension', async () => {
    const ext = 'import SwiftUI\n@main struct FixtureApp {}\nextension FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n'; // test input
    for (const text of [entry('capacitor-app.swift'), ext]) {
      const root = repoWith({ 'App/FixtureApp.swift': text });
      const { exec, calls } = checker({ 'App/FixtureApp.swift': { version: 2, found: false, importOffset: 0, galleryImported: false, modifierApplied: false, modifierOffset: 0, message: 'test input: the checker\'s answer' } });
      const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
      expect(err.message).not.toContain('is not a SwiftUI app');
      expect(err.message).toContain("test input: the checker's answer");
      expect(err.message).toContain(GALLERY_MODIFIER);
      expect(calls).toHaveLength(1);
    }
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
    for (const over of [{ modifierOffset: 19 }, { modifierOffset: 1000 }, { importOffset: 5 }, { importOffset: 1000 }]) {
      const { exec } = checker({ 'App/FixtureApp.swift': answer({ modifierOffset: 116, ...over }) });
      expect((await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)))).message, JSON.stringify(over)).toMatch(/checker/);
    }
    const { exec } = checker({ 'App/FixtureApp.swift': { ...answer({}), extra: 1 } });
    await expect(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec))).rejects.toThrow(/checker/);
  });

  // Review L10: the import is placed after the modifier. Offset 35 is a real line start in B (after `import SwiftUI\n` and
  // the 20 bytes of `// \u00c9cran d'accueil\n`) and 14 a valid modifier offset before it, so only the order guard refuses.
  it('refuses an answer whose import offset is after the modifier offset, saying so', async () => {
    const root = repoWith({ 'App/FixtureApp.swift': B });
    expect(Buffer.from(B).subarray(0, 35).toString()).toBe("import SwiftUI\n// \u00c9cran d'accueil\n");
    const { exec } = checker({ 'App/FixtureApp.swift': answer({ importOffset: 35, modifierOffset: 14 }) });
    const err = await refusal(entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], deps(exec)));
    expect(err.message).toContain("import offset 35 is after the modifier's offset 14");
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

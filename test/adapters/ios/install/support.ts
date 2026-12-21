// The iOS install tests' shared fakes (Plan 5 Task 10): a fake izzy-ds package holding the test kit, and the Swift
// checker's answers for the install fixtures (test/fixtures/ios/install). Every file here is a labelled test input.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../../../src/core/safe-fs.js';
import { CHECKER, fakePkg, RULES, tools, type Call } from '../source/support.js';

export const KIT = 'native-dist/ios/IzzyDSTestKit';
export const KIT_FILES: Record<string, string> = {
  // test input: stand-ins for the shipped kit, text like the real one
  'Package.swift': '// swift-tools-version: 6.0\n// test input: a stand-in for the test kit manifest\n',
  'Runner/IzzyDSRunner.xcodeproj/project.pbxproj': '// test input: a stand-in for the runner project\n',
};

/** A fake izzy-ds package: support.ts's checker and rules plus the kit files, all in one manifest. */
export function kitPkg(): string {
  const pkg = fakePkg();
  const files: Record<string, string> = {};
  for (const rel of [CHECKER, RULES]) files[rel] = sha256(readFileSync(path.join(pkg, rel)));
  for (const [rel, text] of Object.entries(KIT_FILES)) {
    mkdirSync(path.dirname(path.join(pkg, KIT, rel)), { recursive: true });
    writeFileSync(path.join(pkg, KIT, rel), text);
    files[`${KIT}/${rel}`] = sha256(text);
  }
  writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files }));
  return pkg;
}

/**
 * The checker's `registry` answer (review L02), as the real one reads these test inputs (RegistryTests.swift): a top-level
 * type named IzzyGalleryStates at a line's start; a line holding `syntax error` stands for one, at that line.
 */
export function registryAnswer(text: string): object {
  const broken = text.split('\n').findIndex((l) => l.includes('syntax error'));
  if (broken !== -1) return { version: 1, declared: false, message: `it has a syntax error at line ${broken + 1}` };
  return { version: 1, declared: /^(?:public |final )*(?:enum|struct|class|actor|protocol|typealias) IzzyGalleryStates\b/m.test(text) };
}

/** The checker's `entry` answer for a fixture entry file: the shape the real checker locates (EntryTests.swift). */
export function entryChecker() {
  return tools({
    checker: (c: Call) => {
      const { text } = JSON.parse(c.opts.input!) as { text: string };
      if (c.args[0] === 'registry') return { stdout: JSON.stringify(registryAnswer(text)) };
      const lines = text.split('\n');
      const importLines = lines.findLastIndex((l) => l.startsWith('import ')) + 1;
      const importOffset = Buffer.byteLength(lines.slice(0, importLines).map((l) => `${l}\n`).join(''));
      const end = text.indexOf('ContentView()') + 'ContentView()'.length;
      // what the real checker says of these fixture entry files, before and after the edit
      const galleryImported = lines.includes('import IzzyDSGallery');
      const modifierApplied = text.includes('ContentView().izzyDSGallery(IzzyGalleryStates.self)');
      const answer = { version: 2, found: true, importOffset, galleryImported, modifierApplied, modifierOffset: Buffer.byteLength(text.slice(0, end)) };
      return { stdout: JSON.stringify(answer) };
    },
  });
}


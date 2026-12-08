// The iOS adoption scan (Plan 5 Task 9). Every case runs on a copy of test/fixtures/ios/scan (test inputs) with a fake
// Exec that answers the checker's `scan` with test/fixtures/ios/scan-recorded/checker-scan.json, the real checker's
// answer for the fixture's Swift files; so the file runs on Linux. The real checker runs in scan.e2e.test.ts.
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanIos, SCAN_CHUNK } from '../../../src/adapters/ios/scan.js';
import type { Exec, ExecResult } from '../../../src/adapters/ios/exec.js';
import { MAX_SWIFT_BYTES } from '../../../src/adapters/ios/source/inputs.js';
import { tempDir } from '../../helpers/temp.js';
import { digestTree } from './scan-support.js';
import { deps } from './source/support.js';

const FIXTURE = path.resolve('test/fixtures/ios/scan');
const RECORDED = JSON.parse(readFileSync(path.resolve('test/fixtures/ios/scan-recorded/checker-scan.json'), 'utf8')) as {
  version: 1;
  files: Record<string, unknown>;
};
const ECRAN = 'App/Écran Test.swift';
const SWIFT_FILES = ['App/ContentView.swift', ECRAN, 'App/Legacy/CardView.swift'].sort();

function copyFixture(): string {
  const root = tempDir('izzy-ds-ios-scan-');
  cpSync(FIXTURE, root, { recursive: true });
  return root;
}

const ok = (stdout: string): ExecResult => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false, overflowed: false });

interface Call { file: string; args: string[]; input?: string }

/** A fake Exec: the checker's `scan` answers from `answer(request)`; anything else is an unexpected spawn. */
function checker(answer: (req: { version: number; root: string; files: string[] }) => unknown = recordedAnswer) {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, opts) => {
    calls.push({ file, args, ...(opts.input === undefined ? {} : { input: opts.input }) });
    if (!file.endsWith('native-dist/ios/izzy-ds-swift-check') || args[0] !== 'scan') throw new Error(`unexpected spawn ${file} ${args.join(' ')}`);
    const answered = answer(JSON.parse(opts.input!) as { version: number; root: string; files: string[] });
    return typeof answered === 'string' ? ok(answered) : ok(JSON.stringify(answered));
  };
  return { exec, calls };
}

const EMPTY_FILE = { values: [], skipped: [], disableComments: 0, uikitView: false };

/** The recorded answer for the fixture's files; an empty file answer for any other (generated) file. */
function recordedAnswer(req: { files: string[] }): unknown {
  const files: Record<string, unknown> = {};
  for (const f of req.files) files[f] = RECORDED.files[f.normalize('NFC')] ?? EMPTY_FILE;
  return { version: 1, files };
}

describe('scanIos', () => {
  it('off macOS returns exactly the plan answer and spawns nothing', async () => {
    const { exec, calls } = checker();
    const section = await scanIos(copyFixture(), deps(exec, { os: 'linux' }));
    expect(section).toEqual({ platform: 'ios', markdown: '', values: [], unsupported: ['iOS scan needs macOS'] });
    expect(calls).toEqual([]);
  });

  it('sends { version: 1, root, files } on stdin: the .swift files outside the excluded folders', async () => {
    const root = copyFixture();
    for (const dir of ['.build', 'DerivedData', 'Pods/Lib', 'node_modules/pkg', '.izzy-ds/ios', 'App/.build']) {
      mkdirSync(path.join(root, dir), { recursive: true });
      writeFileSync(path.join(root, dir, 'Gen.swift'), '// test input\nlet x = Color(red: 1, green: 0, blue: 0)\n');
    }
    const { exec, calls } = checker();
    await scanIos(root, deps(exec));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(['scan', '--request', '-']);
    const req = JSON.parse(calls[0]!.input!) as { version: number; root: string; files: string[] };
    expect(Object.keys(req)).toEqual(['version', 'root', 'files']);
    expect(req.version).toBe(1);
    expect(req.root).toBe(realpathSync(root));
    expect(req.files.map((f) => f.normalize('NFC'))).toEqual(SWIFT_FILES.map((f) => f.normalize('NFC')));
  });

  it('reads colour sets: names through provides-namespace folders, the universal entry as hex, every other entry listed', async () => {
    const { exec } = checker();
    const s = await scanIos(copyFixture(), deps(exec));
    const sets = s.values.filter((v) => v.file.endsWith('Contents.json'));
    const at = (name: string) => `App/Assets.xcassets/${name}.colorset/Contents.json`;
    expect(sets).toEqual([
      { type: 'color', value: '#2355a8', name: 'Brand/Accent', file: at('Brand/Accent'), line: 3 },
      { type: 'color', value: '#112233', name: 'Brand/Ink', file: at('Brand/Deep/Ink'), line: 3 },
      { type: 'color', value: '#00000001', name: 'Faint', file: at('Faint'), line: 3 },
      { type: 'color', value: '#ffffff80', name: 'Glass', file: at('Glass'), line: 3 },
      { type: 'color', value: '#1a334d', name: 'Localised', file: at('Localised'), line: 3 },
      { type: 'color', value: '#808080', name: 'P3Grey', file: at('P3Grey'), line: 3 },
    ]);
    const skips = s.unsupported.filter((u) => u.includes('.colorset/'));
    const reason = (name: string) => skips.filter((u) => u.startsWith(at(name)));
    expect(reason('Brand/Accent')).toEqual([
      `${at('Brand/Accent')}:15 Brand/Accent (luminosity dark): an appearance variant; the adoption proposal carries one value per colour, the Any Appearance entry; not imported`,
      `${at('Brand/Accent')}:33 Brand/Accent (contrast high): an appearance variant; the adoption proposal carries one value per colour, the Any Appearance entry; not imported`,
    ]);
    expect(reason('Localised')).toEqual([expect.stringMatching(/:15 Localised \(locale fr\): .*not imported$/)]);
    expect(reason('P3Red')).toEqual([expect.stringMatching(/:3 P3Red: a Display P3 colour outside the sRGB gamut; .*not imported$/)]);
    expect(reason('NoSpace')).toEqual([expect.stringMatching(/:3 NoSpace: no color-space .*Display P3.*not imported$/)]);
    expect(reason('Extended')).toEqual([expect.stringMatching(/:3 Extended: color-space extended-srgb isn't read; not imported$/)]);
    expect(reason('System')).toEqual([expect.stringMatching(/:3 System: a reference to the system colour systemBlueColor, not a value; not imported$/)]);
    expect(reason('PhoneOnly')).toEqual([
      expect.stringMatching(/:3 PhoneOnly \(idiom iphone\): .*not imported$/),
      `${at('PhoneOnly')} PhoneOnly: no entry for every device and appearance (idiom universal, Any Appearance); not imported`,
    ]);
    expect(reason('Wide')).toEqual([expect.stringMatching(/:3 Wide: red "256" is outside 0-255; not imported$/)]);
    expect(reason('Numbers')).toEqual([expect.stringMatching(/:3 Numbers: red 255 is outside 0-1; not imported$/)]);
    expect(reason('Themed')).toEqual([expect.stringMatching(/Themed: it has a light-appearance entry, which iOS shows in light mode instead of the Any Appearance entry; not imported$/)]);
    expect(reason('Broken')).toEqual([expect.stringMatching(/^App\/Assets\.xcassets\/Broken\.colorset\/Contents\.json Broken: not valid JSON .*not imported$/)]);
    expect(s.markdown).toContain('- Colour sets: 15 (6 imported)');
  });

  it('turns the recorded literals into ImportedValues without a name, and counts them per context', async () => {
    const { exec } = checker();
    const s = await scanIos(copyFixture(), deps(exec));
    const swift = s.values.filter((v) => v.file.endsWith('.swift'));
    expect(swift.map((v) => ({ ...v, file: v.file.normalize('NFC') }))).toEqual([
      { type: 'color', value: '#ffffff', file: 'App/Legacy/CardView.swift', line: 7 },
      { type: 'dimension', value: '8px', file: 'App/ContentView.swift', line: 7 },
      { type: 'dimension', value: '13px', file: 'App/ContentView.swift', line: 8 },
      { type: 'dimension', value: '17px', file: 'App/ContentView.swift', line: 9 },
      { type: 'color', value: '#336699', file: 'App/ContentView.swift', line: 10 },
      { type: 'dimension', value: '30px', file: ECRAN.normalize('NFC'), line: 4 },
    ].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line)));
    expect(swift.every((v) => !('name' in v))).toBe(true);
    expect(s.markdown).toContain('- color: 2\n- spacing: 2\n- size: 1\n- radius: 0\n- font size: 1');
    expect(s.unsupported).toContain('App/ContentView.swift:11 -4: a negative number; not imported');
  });

  it('lists projects, workspaces and their shared schemes, and says what is not listed', async () => {
    const { exec, calls } = checker();
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.markdown).toContain('- App.xcworkspace (shared schemes: All Targets)');
    expect(s.markdown).toContain('- App/App.xcodeproj (shared schemes: App)');
    expect(s.markdown).toContain('- Tools/My Tool.xcodeproj (shared schemes: none)');
    expect(s.markdown).not.toContain('project.xcworkspace');
    expect(s.markdown).toContain("Schemes Xcode creates automatically aren't stored in the project, so they aren't listed.");
    expect(s.markdown).toContain("Targets aren't listed: izzy-ds can't read project.pbxproj in this version.");
    expect(calls.every((c) => c.file.endsWith('izzy-ds-swift-check'))).toBe(true);
  });

  it('lists catalogs, the SwiftLint config and its baseline, the disable comments, legacy strings and UIKit views', async () => {
    const { exec } = checker();
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.markdown).toContain('- App/Localizable.xcstrings');
    expect(s.markdown).toContain(
      "- .swiftlint.yml (baseline: Baseline.json): izzy-ds runs SwiftLint without it; its findings reach the izzy-ds baseline during adopt",
    );
    expect(s.markdown).toContain('- swiftlint:disable comments: 2');
    expect(s.unsupported).toContain('App/Legacy/en.lproj/Localizable.strings: a legacy .strings file; izzy-ds checks String Catalogs (.xcstrings) only');
    expect(s.unsupported).toContain('UIKit views are not checked in v1 (1 file: App/Legacy/CardView.swift)');
  });

  it('lists a linked folder and a file too large to read, and never follows or sends them', async () => {
    const root = copyFixture();
    symlinkSync(path.join(root, 'App'), path.join(root, 'Linked'));
    writeFileSync(path.join(root, 'App/Huge.swift'), `// test input\n${'let a = 1\n'.repeat(Math.ceil((MAX_SWIFT_BYTES + 1) / 10))}`);
    const { exec, calls } = checker();
    const s = await scanIos(root, deps(exec));
    expect(s.unsupported).toContain('Linked: a symbolic link; not followed');
    expect(s.unsupported).toContain('App/Huge.swift: larger than 16 MiB; not scanned');
    const sent = JSON.parse(calls[0]!.input!) as { files: string[] };
    expect(sent.files.some((f) => f.startsWith('Linked/') || f === 'App/Huge.swift')).toBe(false);
  });

  it(`sends thousands of files in chunks of ${SCAN_CHUNK}`, async () => {
    const root = copyFixture();
    mkdirSync(path.join(root, 'Many'));
    for (let i = 0; i < 1203; i++) writeFileSync(path.join(root, 'Many', `F${String(i).padStart(4, '0')}.swift`), '// test input\n');
    const { exec, calls } = checker();
    const s = await scanIos(root, deps(exec));
    expect(calls.map((c) => (JSON.parse(c.input!) as { files: string[] }).files.length)).toEqual([500, 500, 206]);
    expect(s.markdown).toContain('- Swift files scanned: 1206 (in 3 checker runs of at most 500 files)');
  });

  it('a file that does not parse gives no values and is listed with its line', async () => {
    const { exec } = checker((req) => ({
      version: 1,
      files: Object.fromEntries(req.files.map((f) => [f, f === 'App/ContentView.swift' ? { ...EMPTY_FILE, syntaxError: 9 } : EMPTY_FILE])),
    }));
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.unsupported).toContain("App/ContentView.swift:9: the file doesn't parse (a syntax error here); no value read from it");
    expect(s.values.filter((v) => v.file.endsWith('.swift'))).toEqual([]);
  });

  it.each([
    ['a file it was not asked about', (req: { files: string[] }) => ({ version: 1, files: { ...recordedFiles(req), 'Other.swift': EMPTY_FILE } }), /not asked about/],
    ['a requested file left out', (req: { files: string[] }) => ({ version: 1, files: Object.fromEntries(Object.entries(recordedFiles(req)).slice(1)) }), /did not report on/],
    ['an unknown key', (req: { files: string[] }) => ({ version: 1, files: recordedFiles(req), extra: true }), /contract/],
    ['a colour component out of range', (req: { files: string[] }) => ({
      version: 1,
      files: { ...recordedFiles(req), 'App/ContentView.swift': { ...EMPTY_FILE, values: [{ type: 'color', context: 'color', line: 1, color: { colorSpace: 'srgb', components: [2, 0, 0], alpha: 1 } }] } },
    }), /contract/],
    ['not JSON', () => 'izzy', /not JSON/],
  ])('an answer with %s imports nothing from the checker and says why', async (_, answer, why) => {
    const { exec } = checker(answer as (req: { version: number; root: string; files: string[] }) => unknown);
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.values.filter((v) => v.file.endsWith('.swift'))).toEqual([]);
    const note = s.unsupported.find((u) => u.startsWith('3 Swift files were not scanned: '));
    expect(note).toMatch(why);
    expect(s.values.some((v) => v.name === 'Brand/Accent')).toBe(true);
  });

  it('is read-only: the tree digest is equal before and after, with no exclusions', async () => {
    const root = copyFixture();
    const before = digestTree(root);
    const { exec } = checker();
    await scanIos(root, deps(exec));
    expect(digestTree(root)).toEqual(before);
  });
});

function recordedFiles(req: { files: string[] }): Record<string, unknown> {
  return (recordedAnswer(req) as { files: Record<string, unknown> }).files;
}

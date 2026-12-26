// The iOS adoption scan (Plan 5 Task 9). Every case runs on a copy of test/fixtures/ios/scan (test inputs) with a fake
// Exec that answers the checker's `scan` with test/fixtures/ios/scan-recorded/checker-scan.json, the real checker's
// answer for the fixture's Swift files; so the file runs on Linux. The real checker runs in scan.e2e.test.ts.
import { chmodSync, cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const LATIN1 = 'App/Legacy/Latin1.swift';
const SWIFT_FILES = ['App/ContentView.swift', ECRAN, 'App/Legacy/CardView.swift', LATIN1].sort();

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

const WITHHELD = "an entry can't be read, so the colour in use can't be established; not imported";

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
    expect(reason('Themed')).toEqual([
      expect.stringMatching(/:15 Themed \(luminosity light\): an appearance variant; .*not imported$/),
      expect.stringMatching(/Themed: it has a light-appearance entry, which iOS shows in light mode instead of the Any Appearance entry; not imported$/),
    ]);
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
    expect(s.markdown).toContain('- Shared scheme files found on disk, by name under their project or workspace; schemes Xcode creates automatically are not stored and are not listed.');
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
    expect(calls.map((c) => (JSON.parse(c.input!) as { files: string[] }).files.length)).toEqual([500, 500, 207]);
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
    ['an entry with error and a value', (req: { files: string[] }) => ({ // review codex-2, M10
      version: 1,
      files: { ...recordedFiles(req), 'App/ContentView.swift': { ...EMPTY_FILE, error: "it can't be read (EACCES)", values: [{ type: 'dimension', context: 'spacing', line: 1, value: '8px' }] } },
    }), /contract/],
    ['not JSON', () => 'izzy', /not JSON/],
  ])('an answer with %s imports nothing from the checker and says why', async (_, answer, why) => {
    const { exec } = checker(answer as (req: { version: number; root: string; files: string[] }) => unknown);
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.values.filter((v) => v.file.endsWith('.swift'))).toEqual([]);
    const note = s.unsupported.find((u) => u.startsWith('4 Swift files were not scanned: '));
    expect(note).toMatch(why);
    expect(s.values.some((v) => v.name === 'Brand/Accent')).toBe(true);
  });

  // review codex-1 (test inputs written into the temp copy)

  const colorset = (root: string, rel: string, json: unknown) => {
    mkdirSync(path.join(root, rel), { recursive: true });
    writeFileSync(path.join(root, rel, 'Contents.json'), typeof json === 'string' ? json : JSON.stringify(json, null, 2));
  };
  const srgb = (r: string) => ({ 'color-space': 'srgb', components: { red: r, green: '0.000', blue: '0.000', alpha: '1.000' } });
  const setsOf = (s: { values: { name?: string }[] }) => s.values.filter((v) => v.name !== undefined).map((v) => v.name);

  it('N06: a gamut-qualified entry is never the universal one, and a light set keeps its variants', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    colorset(root, `${cat}/Gamut.colorset`, { colors: [
      { idiom: 'universal', 'display-gamut': 'sRGB', color: srgb('0.500') },
      { idiom: 'universal', 'display-gamut': 'display-P3', color: srgb('0.600') },
    ] });
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(setsOf(s)).not.toContain('Gamut');
    const gamut = s.unsupported.filter((u) => u.startsWith(`${cat}/Gamut.colorset/`));
    expect(gamut).toEqual([
      expect.stringMatching(/:3 Gamut \(display-gamut sRGB\): a display-gamut variant; .*not imported$/),
      expect.stringMatching(/:16 Gamut \(display-gamut display-P3\): a display-gamut variant; .*not imported$/),
      expect.stringMatching(/ Gamut: no entry for every device and appearance .*not imported$/),
    ]);
  });

  it('N08: a namespace folder whose Contents.json is a link, invalid or too large makes the names below it unknown', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    for (const [folder, make] of [
      ['Linked', (f: string) => symlinkSync(path.join(root, cat, 'Brand/Contents.json'), f)],
      ['Invalid', (f: string) => writeFileSync(f, '{')],
      ['Big', (f: string) => writeFileSync(f, `{"properties":{"provides-namespace":true},"pad":"${'x'.repeat(1024 * 1024)}"}`)],
    ] as const) {
      mkdirSync(path.join(root, cat, folder));
      make(path.join(root, cat, folder, 'Contents.json'));
      colorset(root, `${cat}/${folder}/Tone.colorset`, { colors: [{ idiom: 'universal', color: srgb('0.500') }] });
    }
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(setsOf(s).filter((n) => n!.endsWith('Tone'))).toEqual([]);
    for (const folder of ['Linked', 'Invalid', 'Big']) {
      expect(s.unsupported.filter((u) => u.startsWith(`${cat}/${folder}/Tone.colorset`))).toEqual([
        expect.stringMatching(/so its name is unknown; not imported$/),
      ]);
    }
    expect(s.markdown).toContain('- Colour sets: 18 (6 imported)');
  });

  it('M05: a namespace folder whose Contents.json is a folder or a FIFO makes the names below it unknown', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    // test inputs: a Contents.json that is a folder, and one that is a named pipe (never opened: reading it would block)
    mkdirSync(path.join(root, cat, 'Folder', 'Contents.json'), { recursive: true });
    colorset(root, `${cat}/Folder/Tone.colorset`, { colors: [{ idiom: 'universal', color: srgb('0.500') }] });
    const fifo = process.platform !== 'win32';
    if (fifo) {
      mkdirSync(path.join(root, cat, 'Pipe'));
      execFileSync('mkfifo', [path.join(root, cat, 'Pipe', 'Contents.json')]);
      colorset(root, `${cat}/Pipe/Tone.colorset`, { colors: [{ idiom: 'universal', color: srgb('0.500') }] });
    }
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(setsOf(s).filter((n) => n!.endsWith('Tone'))).toEqual([]);
    for (const folder of fifo ? ['Folder', 'Pipe'] : ['Folder']) {
      expect(s.unsupported.filter((u) => u.startsWith(`${cat}/${folder}/Tone.colorset`))).toEqual([
        `${cat}/${folder}/Tone.colorset/Contents.json Tone: its folder's ${cat}/${folder}/Contents.json is not a regular file, so its name is unknown; not imported`,
      ]);
    }
  });

  it('M06: a set with a malformed entry is withheld whole; a well-formed variant keeps the universal entry', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    // test inputs: a light override whose locale is a number, and an entry that isn't an object
    colorset(root, `${cat}/LightBad.colorset`, { colors: [
      { idiom: 'universal', color: srgb('0.500') },
      { idiom: 'universal', appearances: [{ appearance: 'luminosity', value: 'light' }], locale: 42, color: srgb('0.600') },
    ] });
    colorset(root, `${cat}/NotObject.colorset`, { colors: [{ idiom: 'universal', color: srgb('0.500') }, 7] });
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(setsOf(s)).not.toContain('LightBad');
    expect(setsOf(s)).not.toContain('NotObject');
    expect(s.unsupported.filter((u) => u.startsWith(`${cat}/LightBad.colorset/`))).toEqual([
      expect.stringMatching(/:15 LightBad: an entry whose fields aren't the types Xcode writes \(at locale: .*\); not imported$/),
      `${cat}/LightBad.colorset/Contents.json LightBad: ${WITHHELD}`,
    ]);
    expect(s.unsupported.filter((u) => u.startsWith(`${cat}/NotObject.colorset/`))).toEqual([
      expect.stringMatching(/ NotObject: an entry that isn't an object; not imported$/),
      `${cat}/NotObject.colorset/Contents.json NotObject: ${WITHHELD}`,
    ]);
    // the fixture's sets with a listed, well-formed variant still import their universal entry
    expect(setsOf(s)).toEqual(expect.arrayContaining(['Brand/Accent', 'Localised']));
  });

  it('N12: a colour-set folder without a readable Contents.json is counted and listed', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    mkdirSync(path.join(root, cat, 'Empty.colorset'));
    mkdirSync(path.join(root, cat, 'Other.colorset'));
    writeFileSync(path.join(root, cat, 'Other.colorset', 'notes.txt'), 'test input\n');
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(s.unsupported).toContain(`${cat}/Empty.colorset Empty: no Contents.json; not imported`);
    expect(s.unsupported).toContain(`${cat}/Other.colorset Other: no Contents.json; not imported`);
    expect(s.markdown).toContain('- Colour sets: 17 (6 imported)');
  });

  it('N19: a field of the wrong type is one listed entry and the scan goes on', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    colorset(root, `${cat}/Odd.colorset`, '{"colors":[{"idiom":"universal","locale":{"toString":null},"color":{"color-space":"srgb","components":{"red":"0.5","green":"0","blue":"0","alpha":"1"}}}]}');
    colorset(root, `${cat}/Odd2.colorset`, '{"colors":[{"idiom":"universal","color":{"color-space":{"toString":null},"components":{}}}]}');
    const { exec } = checker();
    const s = await scanIos(root, deps(exec));
    expect(s.unsupported.filter((u) => u.startsWith(`${cat}/Odd.colorset/`))).toEqual([
      expect.stringMatching(/:1 Odd: an entry whose fields aren't the types Xcode writes \(at locale: .*\); not imported$/),
      `${cat}/Odd.colorset/Contents.json Odd: ${WITHHELD}`,
    ]);
    expect(s.unsupported.filter((u) => u.startsWith(`${cat}/Odd2.colorset/`))).toEqual([
      expect.stringMatching(/:1 Odd2: a colour whose fields aren't the types Xcode writes \(at color-space: .*\); not imported$/),
    ]);
    expect(setsOf(s)).toContain('Brand/Accent');
  });

  it('N20: a Contents.json over 1 MiB or not valid UTF-8 is listed, and 200,000 skips are all listed', async () => {
    const root = copyFixture();
    const cat = 'App/Assets.xcassets';
    colorset(root, `${cat}/Huge.colorset`, `{"colors":[],"pad":"${'x'.repeat(1024 * 1024)}"}`);
    mkdirSync(path.join(root, cat, 'Latin.colorset'));
    writeFileSync(path.join(root, cat, 'Latin.colorset/Contents.json'), Buffer.from('{"colors":[],"info":"caf\xe9"}', 'latin1'));
    const many = Array.from({ length: 200_000 }, (_, i) => ({ line: i + 1, reason: 'a negative number; not imported', snippet: '-4' }));
    writeFileSync(path.join(root, 'App/ContentView.swift'), `// test input\n${'let a = 1\n'.repeat(200_000)}`);
    const { exec } = checker((req) => ({ version: 1, files: { ...recordedFiles(req), 'App/ContentView.swift': { ...EMPTY_FILE, skipped: many } } }));
    const s = await scanIos(root, deps(exec));
    expect(s.unsupported).toContain(`${cat}/Huge.colorset/Contents.json Huge: larger than 1 MiB; not imported`);
    expect(s.unsupported).toContain(`${cat}/Latin.colorset/Contents.json Latin: not valid UTF-8; not imported`);
    expect(s.unsupported.filter((u) => u.startsWith('App/ContentView.swift:') && u.endsWith('-4: a negative number; not imported'))).toHaveLength(200_000);
  }, 60_000);

  it('N11: a Swift file whose name holds a control character, and an unreadable folder, are listed; dot folders are not read', async () => {
    const root = copyFixture();
    writeFileSync(path.join(root, 'App', 'Two\nLines.swift'), '// test input\n');
    mkdirSync(path.join(root, '.sources'));
    writeFileSync(path.join(root, '.sources', 'View.swift'), '// test input\n');
    // Root can enter a mode-000 folder, so the unreadable folder and both assertions on it exist only for other users
    // (review codex-2, M09); the control-character and dot-folder assertions hold under any user.
    const locking = process.getuid?.() !== 0;
    mkdirSync(path.join(root, 'Locked'));
    writeFileSync(path.join(root, 'Locked', 'View.swift'), '// test input\n');
    if (locking) chmodSync(path.join(root, 'Locked'), 0o000);
    try {
      const { exec, calls } = checker();
      const s = await scanIos(root, deps(exec));
      expect(s.unsupported).toContain(`${JSON.stringify('App/Two\nLines.swift')}: its name holds a control character or a backslash, so izzy-ds can't pass it to a tool; not scanned`);
      const sent = JSON.parse(calls[0]!.input!) as { files: string[] };
      expect(sent.files.some((f) => f.startsWith('.sources/'))).toBe(false);
      expect(sent.files).toContain('App/ContentView.swift');
      if (locking) {
        expect(sent.files.some((f) => f.startsWith('Locked/'))).toBe(false);
        expect(s.unsupported).toContain('Locked: a folder that can\'t be read; what it holds is not scanned');
      }
      expect(s.markdown).toContain('- Files and folders whose name starts with a dot are not read (but .swiftlint.yml), as the check does not read them with its default iOS source glob `**/*.swift`.');
    } finally {
      chmodSync(path.join(root, 'Locked'), 0o755);
    }
  });

  // issue #121: one walk says what the scan could not look at, as on web and Android
  const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod keeps a non-root user out
  const gapLines = (u: string[]) => u.filter((l) => /can't be read; what it holds|its name holds/.test(l));
  const folder = (dir: string) => `${dir}: a folder that can't be read; what it holds is not scanned`;
  const name = (p: string) => `${JSON.stringify(p)}: its name holds a control character or a backslash, so izzy-ds can't pass it to a tool; not scanned`;
  const put = (root: string, rel: string, text = '// test input\n') => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };

  it.skipIf(process.platform === 'win32')('names a file the scan would read whose name it cannot use, by its topmost odd part, and no other', async () => {
    const root = copyFixture();
    const read = ['a\\1.swift', 'a\\2.xcstrings', 'a\\3.strings', 'a\\4.stringsdict'];
    for (const f of [...read, 'a\\5.txt', 'a\\6.png']) put(root, `Odd/${f}`);
    put(root, 'Odd/b\\1/deep/View.swift');
    put(root, 'Odd/b\\2.xcodeproj/project.pbxproj');
    put(root, 'Odd/b\\3.xcworkspace/contents.xcworkspacedata');
    put(root, 'Odd/C.xcodeproj/xcshareddata/xcschemes/c\\1.xcscheme');
    put(root, 'Odd/d\\1/.swiftlint.yml');
    put(root, 'Odd/E.xcassets/e\\1/F.colorset/Contents.json', '{}');
    put(root, 'Odd/E.xcassets/e\\2.imageset/Contents.json', '{}'); // an image set is not read
    put(root, 'Odd/f\\1.colorset/Contents.json', '{}'); // nor is a colour set outside a catalog
    mkdirSync(path.join(root, 'Odd/g\\1'));
    mkdirSync(path.join(root, 'Odd/E.xcassets/e\\3.imageset')); // holds nothing to read
    const s = await scanIos(root, deps(checker().exec));
    expect(gapLines(s.unsupported)).toEqual([
      ...read.map((f) => `Odd/${f}`), 'Odd/b\\1', 'Odd/b\\2.xcodeproj', 'Odd/b\\3.xcworkspace', 'Odd/C.xcodeproj/xcshareddata/xcschemes/c\\1.xcscheme', 'Odd/d\\1', 'Odd/E.xcassets/e\\1',
    ].sort().map(name));
    expect(s.unsupported.filter((u) => u.includes('e\\3'))).toEqual([]);
  });

  // review 2 of #273, finding 3: an empty colour set is one the scan lists too, though no file shows it to the walk
  it.skipIf(process.platform === 'win32')('names an empty colour set whose name it cannot use, by its topmost odd part, once', async () => {
    const root = copyFixture();
    for (const d of ['More.xcassets/Acc\\ent.colorset', 'More.xcassets/g\\1/A.colorset', 'More.xcassets/g\\1/B.colorset', 'o\\dd/C.xcassets/C.colorset',
      'More.xcassets/i\\1.imageset', 'l\\one.colorset', 'Pods/P.xcassets/p\\1.colorset']) mkdirSync(path.join(root, d), { recursive: true });
    put(root, 'More.xcassets/w\\1/D.colorset/Contents.json', '{}'); // the walk names this folder
    mkdirSync(path.join(root, 'More.xcassets/w\\1/Empty.colorset'));
    const s = await scanIos(root, deps(checker().exec));
    expect(gapLines(s.unsupported)).toEqual(['More.xcassets/Acc\\ent.colorset', 'More.xcassets/g\\1', 'More.xcassets/w\\1', 'o\\dd'].map(name));
    expect(s.unsupported.filter((u) => u.includes('no Contents.json') && u.includes('\\'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('names an odd folder by any file that shows a project or workspace, as the list of them takes any', async () => {
    const root = copyFixture();
    put(root, 'Plain/App.xcworkspace/xcshareddata/WorkspaceSettings.xcsettings');
    put(root, 'Odd/a\\1/App.xcworkspace/xcshareddata/WorkspaceSettings.xcsettings');
    put(root, 'Odd/a\\2/App.xcodeproj/xcshareddata/IDETemplateMacros.plist');
    put(root, 'Odd/a\\3/Settings.xcsettings'); // in no project or workspace
    const s = await scanIos(root, deps(checker().exec));
    expect(s.markdown).toContain('- Plain/App.xcworkspace (shared schemes: none)');
    expect(gapLines(s.unsupported)).toEqual(['Odd/a\\1', 'Odd/a\\2'].map(name));
  });

  it.skipIf(!asUser)('says a folder once and judges nothing in it: a locked colour set has no "no Contents.json"', async () => {
    const root = copyFixture();
    for (const d of ['A.colorset', 'B.colorset', 'Group/C.colorset']) put(root, `More.xcassets/${d}/Contents.json`, '{}');
    mkdirSync(path.join(root, 'More.xcassets/Empty.colorset'));
    const modes = { 'More.xcassets/A.colorset': 0o000, 'More.xcassets/Group': 0o644, 'App/.build': 0o000, Pods: 0o000 };
    for (const [d, mode] of Object.entries(modes)) {
      mkdirSync(path.join(root, d), { recursive: true });
      chmodSync(path.join(root, d), mode);
    }
    try {
      const s = await scanIos(root, deps(checker().exec));
      expect(s.unsupported.filter((u) => u.includes('More.xcassets'))).toEqual([
        folder('More.xcassets/A.colorset'), folder('More.xcassets/Group'),
        expect.stringMatching(/^More\.xcassets\/B\.colorset\/Contents\.json B: /),
        'More.xcassets/Empty.colorset Empty: no Contents.json; not imported',
      ]);
      expect(gapLines(s.unsupported)).toHaveLength(2);
    } finally {
      for (const d of Object.keys(modes)) chmodSync(path.join(root, d), 0o755);
    }
  });

  it.skipIf(!asUser)('a project folder that cannot be listed is an entry, not a failure of the scan', async () => {
    const root = copyFixture();
    chmodSync(root, 0o000);
    try {
      expect((await scanIos(root, deps(checker().exec))).unsupported).toEqual(["the project's root folder can't be read; what it holds is not scanned"]);
    } finally {
      chmodSync(root, 0o755);
    }
  });

  it('N13: a failed run names its files: the reason once, then at most 20 paths', async () => {
    const root = copyFixture();
    mkdirSync(path.join(root, 'Many'));
    for (let i = 0; i < 25; i++) writeFileSync(path.join(root, 'Many', `F${String(i).padStart(2, '0')}.swift`), '// test input\n');
    const { exec } = checker(() => 'izzy');
    const s = await scanIos(root, deps(exec));
    const note = s.unsupported.find((u) => u.startsWith('29 Swift files were not scanned: '))!;
    const sent = [...SWIFT_FILES, ...Array.from({ length: 25 }, (_, i) => `Many/F${String(i).padStart(2, '0')}.swift`)].sort();
    expect(note.normalize('NFC')).toMatch(/not JSON/);
    expect(note.normalize('NFC').endsWith(`; the files: ${sent.slice(0, 20).map((f) => f.normalize('NFC')).join(', ')}, and 9 more files of this run`)).toBe(true);
  });

  it.each([
    ['a value past the last line', { values: [{ type: 'dimension', context: 'spacing', line: 3, value: '8px' }] }],
    ['a skip past the last line', { skipped: [{ line: 3, reason: 'r; not imported', snippet: '-4' }] }],
    ['a syntax error past the end', { syntaxError: 3 }],
  ])('N14: %s rejects the run', async (_, answer) => {
    const root = copyFixture();
    // test input: one line with CRLF; the checker can place an error at line 2 (the end of the file), never at line 3
    writeFileSync(path.join(root, 'App/One.swift'), 'let a = 1\r\n');
    const { exec } = checker((req) => ({ version: 1, files: { ...recordedFiles(req), 'App/One.swift': { ...EMPTY_FILE, ...answer } } }));
    const s = await scanIos(root, deps(exec));
    expect(s.unsupported.find((u) => u.startsWith('5 Swift files were not scanned: '))).toMatch(/line 3 of App\/One\.swift, which has 2 lines/);
    expect(s.values.filter((v) => v.file.endsWith('.swift'))).toEqual([]);
  });

  it('N14: the last line, with or without a final newline, and a lone CR, are inside the file', async () => {
    const root = copyFixture();
    writeFileSync(path.join(root, 'App/A.swift'), 'let a = 1\r\nlet b = 2'); // test input: 2 lines, no final newline
    writeFileSync(path.join(root, 'App/B.swift'), 'let a = 1\rlet b = 2\n'); // test input: a lone CR, 3 lines with the end
    const { exec } = checker((req) => ({ version: 1, files: { ...recordedFiles(req),
      'App/A.swift': { ...EMPTY_FILE, values: [{ type: 'dimension', context: 'spacing', line: 2, value: '8px' }] },
      'App/B.swift': { ...EMPTY_FILE, syntaxError: 3 } } }));
    const s = await scanIos(root, deps(exec));
    expect(s.values).toContainEqual({ type: 'dimension', value: '8px', file: 'App/A.swift', line: 2 });
    expect(s.unsupported).toContain("App/B.swift:3: the file doesn't parse (a syntax error here); no value read from it");
  });

  it('N17, N18: a file the checker could not read or decode is listed, and the rest of its run is kept', async () => {
    const { exec } = checker();
    const s = await scanIos(copyFixture(), deps(exec));
    expect(s.unsupported.filter((u) => u.startsWith(LATIN1))).toEqual([`${LATIN1}: it isn't valid UTF-8; not scanned`]); // M10
    expect(s.values).toContainEqual({ type: 'dimension', value: '13px', file: 'App/ContentView.swift', line: 8 });
    expect(s.markdown).toContain('- Swift files scanned: 3 (in 1 checker run of at most 500 files)');
  });

  it.runIf(process.getuid?.() !== 0)('N17: a file whose size can not be read is listed and the scan goes on', async () => {
    const root = copyFixture();
    // test input: a folder that can be listed but not entered, so the file's name is known and its lstat fails
    mkdirSync(path.join(root, 'Partly'));
    writeFileSync(path.join(root, 'Partly', 'View.swift'), '// test input\n');
    chmodSync(path.join(root, 'Partly'), 0o644);
    try {
      const { exec } = checker();
      const s = await scanIos(root, deps(exec));
      expect(s.unsupported).toContain("Partly/View.swift: it can't be read (EACCES); not scanned");
      expect(s.values.some((v) => v.name === 'Brand/Accent')).toBe(true);
    } finally {
      chmodSync(path.join(root, 'Partly'), 0o755);
    }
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

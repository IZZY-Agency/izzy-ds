// The iOS adoption scan with the real checker (Plan 5 Task 9). Mac only, behind IZZY_DS_IOS_E2E=1, with the checker
// IZZY_DS_IOS_CHECKER names (a binary built from this branch) or, when it is unset, the one in native-dist/ios.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultIosDeps, type IosDeps } from '../../../src/adapters/ios/deps.js';
import { scanIos } from '../../../src/adapters/ios/scan.js';
import { CHECKER_BIN } from '../../../src/adapters/ios/toolchain.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { canRun } from '../../helpers/mac-only.js';
import { tempDir } from '../../helpers/temp.js';
import { digestTree } from './scan-support.js';
import { CHECKER, RULES } from './source/support.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
// an explicitly given checker wins over an installed one (review codex-1, N26)
const checkerSource = process.env.IZZY_DS_IOS_CHECKER ?? (existsSync(CHECKER_BIN) ? path.resolve(CHECKER_BIN) : undefined);
const ready = canRun(E2E && process.platform === 'darwin' && checkerSource !== undefined && existsSync(checkerSource), `there is no checker (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER)`);
if (E2E && !ready) {
  console.warn(`scan.e2e skipped: needs macOS and a checker binary (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER); platform ${process.platform}, checker ${checkerSource ?? 'unset'}`);
}

describe.runIf(ready)('the iOS adoption scan with the real checker (IZZY_DS_IOS_E2E)', () => {
  let deps: IosDeps;
  const calls: string[][] = [];

  beforeAll(() => {
    const pkg = tempDir('izzy-ds-ios-scan-pkg-');
    mkdirSync(path.join(pkg, 'native-dist/ios'), { recursive: true });
    cpSync(checkerSource!, path.join(pkg, CHECKER));
    cpSync('native/ios/rules.json', path.join(pkg, RULES));
    const digest = (rel: string) => sha256(readFileSync(path.join(pkg, rel)));
    writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files: { [CHECKER]: digest(CHECKER), [RULES]: digest(RULES) } }));
    const base = defaultIosDeps();
    deps = { ...base, pkgRoot: pkg, exec: (file, args, opts) => (calls.push([file, ...args]), base.exec(file, args, opts)) };
  });

  function fixture(): string {
    const root = tempDir('izzy-ds-ios-scan-e2e-');
    cpSync('test/fixtures/ios/scan', root, { recursive: true });
    return root;
  }

  it("the real checker's whole answer for the fixture is the recorded answer scan.test.ts uses", () => {
    const root = fixture();
    const recorded = JSON.parse(readFileSync('test/fixtures/ios/scan-recorded/checker-scan.json', 'utf8')) as { files: Record<string, unknown> };
    // the request names the files as the disk spells them; the recorded keys are NFC
    const files = Object.keys(recorded.files).map((f) => f.normalize('NFC'));
    const request = { version: 1, root: realpathSync(root), files };
    const out = execFileSync(checkerSource!, ['scan', '--request', '-'], { input: JSON.stringify(request), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const answer = JSON.parse(out) as { version: number; files: Record<string, unknown> };
    const normalised = { ...answer, files: Object.fromEntries(Object.entries(answer.files).map(([k, v]) => [k.normalize('NFC'), v])) };
    expect(normalised).toEqual(recorded);
  });

  it('reads .padding(13) as 13px at its line, matches the recorded answer, writes nothing and spawns only the checker', async () => {
    const root = fixture();
    const before = digestTree(root);
    calls.length = 0;
    const s = await scanIos(root, deps);
    expect(s.values).toContainEqual({ type: 'dimension', value: '13px', file: 'App/ContentView.swift', line: 8 });
    expect(digestTree(root)).toEqual(before);
    expect(calls.map((c) => [path.basename(c[0]!), ...c.slice(1)])).toEqual([['izzy-ds-swift-check', 'scan', '--request', '-']]);
    // the recorded answer scan.test.ts uses is this checker's answer
    const swift = s.values.filter((v) => v.file.endsWith('.swift')).map((v) => `${v.file.normalize('NFC')}:${v.line} ${v.value}`);
    expect(swift).toEqual([
      'App/ContentView.swift:7 8px', 'App/ContentView.swift:8 13px', 'App/ContentView.swift:9 17px', 'App/ContentView.swift:10 #336699',
      'App/Legacy/CardView.swift:7 #ffffff', 'App/Écran Test.swift:4 30px',
    ]);
    expect(s.unsupported).toContain('App/ContentView.swift:11 -4: a negative number; not imported');
    expect(s.markdown).toContain('- swiftlint:disable comments: 2');
    expect(s.unsupported).toContain("App/Legacy/Latin1.swift: it isn't valid UTF-8; not scanned");
  });

  it('real-world files: CRLF and multi-byte text before a literal, a file that does not parse, a large file, a linked folder', async () => {
    const root = fixture();
    writeFileSync(path.join(root, 'App/Crlf été.swift'), '// test input Écran \u{1F600}\r\nlet t = "ééé"\r\n\r\nlet v = Text(t).padding(21)\r\n');
    writeFileSync(path.join(root, 'App/Broken.swift'), '// test input\nimport SwiftUI\nlet a = Color(red: 0.2, green: 0.4, blue: 0.6)\nlet b = Text("x").padding(13\n');
    // about 10 MB: under the 16 MiB limit, so it is scanned
    writeFileSync(path.join(root, 'App/Large.swift'), `// test input\n${'let a = 1\n'.repeat(1_000_000)}let b = Text("x").padding(34)\n`);
    symlinkSync(path.join(root, 'App'), path.join(root, 'Linked'));
    const before = digestTree(root);
    const started = Date.now();
    const s = await scanIos(root, deps);
    const ms = Date.now() - started;
    expect(digestTree(root)).toEqual(before);
    expect(s.values).toContainEqual({ type: 'dimension', value: '21px', file: 'App/Crlf été.swift', line: 4 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '34px', file: 'App/Large.swift', line: 1_000_002 });
    expect(s.values.some((v) => v.file === 'App/Broken.swift')).toBe(false);
    expect(s.unsupported.filter((u) => u.startsWith('App/Broken.swift'))).toEqual(["App/Broken.swift:4: the file doesn't parse (a syntax error here); no value read from it"]);
    expect(s.unsupported).toContain('Linked: a symbolic link; not followed');
    expect(s.values.some((v) => v.file.startsWith('Linked/'))).toBe(false);
    console.info(`scan.e2e: the scan with a 10 MB Swift file took ${ms} ms`);
  }, 120_000);
});

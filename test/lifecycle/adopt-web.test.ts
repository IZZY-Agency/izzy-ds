// `izzy-ds adopt` through the real, registered adapters: the web scan (Plan 4 Task 14) on a copy of the
// test/fixtures/web-adopt test input, and what a project of a platform with no adapter gets. The section names and the
// figures are the ones test/adapters/web/scan.test.ts asserts on that fixture.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { PAGE_PATH, PROPOSAL_PATH } from '../../src/lifecycle/adopt/proposal.js';
import { REPORT_PATH } from '../../src/lifecycle/adopt/scan.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { limit } from '../helpers/limits.js';

const FIXTURE = path.join(import.meta.dirname, '../fixtures/web-adopt');
const SLOW = limit(60_000);

const copy = (): string => {
  const root = fs.realpathSync.native(tempDir('izzy-ds-adopt-web-'));
  fs.cpSync(FIXTURE, root, { recursive: true });
  return root;
};
const io = (root: string) => fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
// every folder, link and file under `root`, with each file's bytes' digest and modification time
function tree(root: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
    const r = rel === '' ? name : `${rel}/${name}`;
    const st = fs.lstatSync(path.join(root, r));
    if (st.isDirectory()) Object.assign(out, { [`${r}/`]: 'folder' }, tree(root, r));
    else out[r] = st.isFile() ? `${createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex')} ${st.mtimeMs}` : 'link';
  }
  return out;
}
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const headings = (text: string, mark: string) => [...text.matchAll(new RegExp(`^${mark} (.+)$`, 'gm'))].map((m) => m[1]);

describe('adopt on a web project, through the registered web adapter', { timeout: SLOW }, () => {
  it('saves the report with the scan in order and its figures, changes nothing else, and gives it again', async () => {
    const root = copy();
    const before = tree(root);
    const first = io(root);
    expect([await adoptCommand({}, first), first.stderr.join('')]).toEqual([0, '']);
    const after = tree(root);
    expect(Object.keys(after).filter((p) => !(p in before))).toEqual(['.izzy-ds/', REPORT_PATH]);
    expect(Object.fromEntries(Object.keys(before).map((p) => [p, after[p]]))).toEqual(before);

    const report = read(root, REPORT_PATH);
    expect(headings(report, '##')).toEqual(['Platforms', 'Product and design files', 'Raw values per file', 'web', 'Not checked (unsupported styling)', 'Next steps']);
    expect(headings(report, '###')).toEqual(['Frameworks', 'Where tokens live', 'Raw values per file', 'Physical properties', 'i18n', 'Accessibility tests', 'Existing tool suppressions and baselines', 'Not checked in v1']);
    expect(report).toMatch(/^Physical margin\/padding: 2$/m);
    expect(report).toMatch(/^All layout-mapping findings: 3$/m);
    expect(report).toContain('| width | 1 |');
    for (const named of ['astro', 'jest-axe', '.stylelintignore', 'eslint-suppressions.json', 'src/i18n/en.json']) expect(report).toContain(named);
    expect(report).toContain('- web: styled-components');

    const second = io(root);
    expect(await adoptCommand({}, second)).toBe(0);
    expect(read(root, REPORT_PATH)).toBe(report);
    expect(tree(root)[REPORT_PATH]!.split(' ')[0]).toBe(after[REPORT_PATH]!.split(' ')[0]);
  });

  it('proposes from the scanned values, writing only the proposal and its page', async () => {
    const root = copy();
    const before = tree(root);
    const o = io(root);
    expect([await adoptCommand({ propose: true }, o), o.stderr.join('')]).toEqual([0, '']);
    expect(Object.keys(tree(root)).filter((p) => !(p in before))).toEqual(['.izzy-ds/', '.izzy-ds/adoption/', PAGE_PATH, PROPOSAL_PATH].sort());
    expect(read(root, PROPOSAL_PATH)).toContain('#b00020');
  });

  // issue #97 finding 3: adopt --propose says it keeps the developer's decisions; a cluster added by hand (a colour the
  // code doesn't hold, written as init.md's playbook says) is one of them, and so is its approval
  it('run again, keeps a cluster added by hand, every field as written, and shows it on the page', async () => {
    const root = copy();
    const first = io(root);
    expect([await adoptCommand({ propose: true }, first), first.stderr.join('')]).toEqual([0, '']);
    const saved = JSON.parse(read(root, PROPOSAL_PATH)) as { clusters: Record<string, unknown>[] };
    // test input: IZZY's real primary-action colour (spec §10), which the fixture's code doesn't hold, from a brand note,
    // approved by the developer
    const byHand = {
      id: 'color:#101219',
      kind: 'color',
      section: 'palette',
      representative: '#101219',
      members: [{ type: 'color', value: '#101219', file: 'docs/brand.md', platform: 'design-md' }],
      proposedName: 'palette.night',
      standardName: null,
      tier: 'primitive',
      approved: true,
      skip: false,
      origin: 'hand',
    };
    expect(saved.clusters.map((c) => c.id)).not.toContain(byHand.id);
    saved.clusters.push(byHand);
    fs.writeFileSync(path.join(root, PROPOSAL_PATH), JSON.stringify(saved, null, 2) + '\n');
    const again = io(root);
    expect([await adoptCommand({ propose: true }, again), again.stderr.join('')]).toEqual([0, '']);
    const kept = (JSON.parse(read(root, PROPOSAL_PATH)) as { clusters: Record<string, unknown>[] }).clusters.filter((c) => c.id === byHand.id);
    expect(kept).toEqual([byHand]);
    expect(read(root, PAGE_PATH)).toContain('#101219');
    expect(again.stdout.join('')).toContain('adopt --propose again to render the page; it keeps those decisions and the clusters added by hand.');
    expect(again.stdout.join('')).not.toContain('Review before adopt --import');
  });

  // review codex-1 F07: a hand-added cluster naming the token a scanned one proposes is reported when the page is
  // rendered, on the terminal and on the page, not first by adopt --import
  // Review codex-2 H11: the first proposal is checked for name clashes too: two scanned colours under one custom
  // property name (test inputs) suggest one name, and stdout and the page name both clusters.
  it('reports a name two scanned clusters share on the first proposal, on stdout and on the page', async () => {
    const root = copy();
    fs.writeFileSync(path.join(root, 'src/zz-clash.css'), '/* Test input */\n:root {\n  --zz-clash: #0d1e2f;\n}\n.alt {\n  --zz-clash: #f1e2d3;\n}\n');
    const first = io(root);
    expect([await adoptCommand({ propose: true }, first), first.stderr.join('')]).toEqual([0, '']);
    const saved = JSON.parse(read(root, PROPOSAL_PATH)) as { clusters: { id: string; proposedName: string | null; members: { name?: string }[] }[] };
    const clashing = saved.clusters.filter((c) => c.members.some((m) => m.name === '--zz-clash'));
    expect(clashing).toHaveLength(2);
    expect(clashing[0]!.proposedName).not.toBeNull();
    expect(clashing[1]!.proposedName).toBe(clashing[0]!.proposedName);
    const clash = `the name ${JSON.stringify(clashing[0]!.proposedName)} is proposed by`;
    const out = first.stdout.join('');
    const page = read(root, PAGE_PATH);
    for (const text of [out, page]) {
      expect(text).toContain('Review before adopt --import');
      expect(text).toContain(clash);
      for (const c of clashing) expect(text).toContain(c.id);
    }
  });

  it('reports a name a hand-added cluster shares with a scanned one, on stdout and on the page', async () => {
    const root = copy();
    const first = io(root);
    expect(await adoptCommand({ propose: true }, first)).toBe(0);
    const saved = JSON.parse(read(root, PROPOSAL_PATH)) as { clusters: Record<string, unknown>[] };
    const named = saved.clusters.find((c) => c.kind === 'color' && typeof c.proposedName === 'string')!;
    const byHand = {
      id: 'color:#101219',
      kind: 'color',
      section: 'palette',
      representative: '#101219',
      members: [{ type: 'color', value: '#101219', file: 'docs/brand.md', platform: 'design-md' }],
      proposedName: named.proposedName,
      standardName: null,
      tier: 'primitive',
      approved: true,
      skip: false,
      origin: 'hand',
    };
    saved.clusters.push(byHand);
    fs.writeFileSync(path.join(root, PROPOSAL_PATH), JSON.stringify(saved, null, 2) + '\n');
    const again = io(root);
    expect([await adoptCommand({ propose: true }, again), again.stderr.join('')]).toEqual([0, '']);
    const clash = `the name ${JSON.stringify(named.proposedName)} is proposed by`;
    const out = again.stdout.join('');
    expect(out).toContain('Review before adopt --import');
    expect(out).toContain(clash);
    expect(out).toContain(String(named.id));
    const page = read(root, PAGE_PATH);
    expect(page).toContain('Review before adopt --import');
    expect(page).toContain('added by hand');
  });
});

// No Android adapter is registered in this version, and the iOS adapter claims only an iOS project with a SwiftUI App
// (Plan 5 Task 11): such projects are detected as no platform. The iOS one is the labelled detection fixture's project with
// Xcode's UIKit template entry (test/fixtures/ios/detect).
const IOS_DETECT = path.join(import.meta.dirname, '../fixtures/ios/detect');
describe('adopt where only a platform with no adapter, or a project no adapter claims, is present', { timeout: SLOW }, () => {
  for (const [platform, files] of [
    ['an iOS UIKit app', {
      'ios/App.xcodeproj/project.pbxproj': fs.readFileSync(path.join(IOS_DETECT, 'ios-app/ios/App.xcodeproj/project.pbxproj'), 'utf8'),
      'ios/App/AppDelegate.swift': fs.readFileSync(path.join(IOS_DETECT, 'entries/uikit-appdelegate.swift'), 'utf8'),
    }],
    ['Android', { 'settings.gradle.kts': '// test input\n', 'app/build.gradle.kts': '// test input\n' }],
  ] as const) {
    it(`says no supported platform was detected for ${platform}, and exits 0`, async () => {
      const root = fs.realpathSync.native(tempDir('izzy-ds-adopt-native-'));
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text);
      }
      const o = io(root);
      expect([await adoptCommand({}, o), o.stderr.join('')]).toEqual([0, '']);
      const report = read(root, REPORT_PATH);
      expect(report).toContain('## Platforms\n\nNo supported platform was detected.\n');
      expect(report).toContain('No raw values were found.');
    });
  }
});

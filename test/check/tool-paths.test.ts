import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reportedToAbsolute, resolveToolPath } from '../../src/check/tool-paths.js';
import { tempDir } from '../helpers/temp.js';

// Real files: the Android real-report repository (test/fixtures/android/reports/real/README.md).
const FIXTURES = fileURLToPath(new URL('../fixtures/android/reports/', import.meta.url));
const REPO = realpathSync(path.join(FIXTURES, 'real/repo'));
const KT = 'android/app/src/main/kotlin/demo';

describe('reportedToAbsolute', () => {
  it('decodes file: URIs as URIs and keeps raw paths literally', () => {
    expect(reportedToAbsolute('file:///r/a/Screen%231.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen#1.kt' });
    expect(reportedToAbsolute('file:///r/a/Screen%2520A.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen%20A.kt' });
    expect(reportedToAbsolute('a/Screen%20A.kt', '/r', 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen%20A.kt' });
    expect(reportedToAbsolute('a/Screen#1.kt?x', '/r/', 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen#1.kt?x' });
  });
  it('needs a base for a relative path, never guesses one', () => {
    expect(reportedToAbsolute('a/A.kt', undefined, 'linux').kind).toBe('unresolvable');
  });
  it('refuses foreign hosts and other schemes', () => {
    expect(reportedToAbsolute('file://host/r/A.kt', undefined, 'linux').kind).toBe('unresolvable');
    expect(reportedToAbsolute('jar:file:///x.jar!/A.kt', undefined, 'linux').kind).toBe('unresolvable');
    expect(reportedToAbsolute('file://localhost/r/A.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/A.kt' });
  });
  it('reads Windows drive and UNC forms on Windows only', () => {
    expect(reportedToAbsolute('file:///C:/repo/app/A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\app\\A.kt' });
    expect(reportedToAbsolute('file://srv/share/A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: '\\\\srv\\share\\A.kt' });
    expect(reportedToAbsolute('C:\\repo\\A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\A.kt' });
    expect(reportedToAbsolute('app\\A.kt', 'C:\\repo', 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\app\\A.kt' });
    expect(reportedToAbsolute('C:\\repo\\A.kt', undefined, 'linux').kind).toBe('unresolvable');
  });
});

describe('resolveToolPath (real file system)', () => {
  it('gives a repo identity only to a real file inside the real root', async () => {
    expect(await resolveToolPath(REPO, `${REPO}/${KT}/Screen#1.kt`)).toEqual({ kind: 'file', file: `${KT}/Screen#1.kt` });
    expect((await resolveToolPath(REPO, `${REPO}/${KT}/Gone.kt`)).kind).toBe('missing');
    expect((await resolveToolPath(REPO, FIXTURES + 'lint-results.xml')).kind).toBe('outside-root');
    expect((await resolveToolPath(REPO, `${REPO}/${KT}`)).kind).toBe('unresolvable'); // a folder
  });
  it('follows links and .. the way the file system does', async () => {
    const tmp = realpathSync(tempDir('izzy-android-paths-'));
    const repo = path.join(tmp, 'repo');
    const other = path.join(tmp, 'other');
    mkdirSync(path.join(repo, 'app'), { recursive: true });
    mkdirSync(path.join(other, 'deep'), { recursive: true });
    writeFileSync(path.join(repo, 'app/A.kt'), 'x');
    writeFileSync(path.join(other, 'A.kt'), 'x');
    writeFileSync(path.join(other, 'deep/B.kt'), 'x');
    symlinkSync(other, path.join(repo, 'checkout'));
    symlinkSync(path.join(other, 'deep'), path.join(repo, 'app/link'));
    // an internal-looking path under a link to another checkout is outside
    expect((await resolveToolPath(repo, path.join(repo, 'checkout/A.kt'))).kind).toBe('outside-root');
    // lexically app/A.kt, really other/A.kt
    expect((await resolveToolPath(repo, `${repo}/app/link/../A.kt`)).kind).toBe('outside-root');
    expect(await resolveToolPath(repo, `${repo}/app/./A.kt`)).toEqual({ kind: 'file', file: 'app/A.kt' });
  });
});

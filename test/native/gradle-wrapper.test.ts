import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('the Gradle wrapper', () => {
  // cmd.exe needs CRLF in a batch file, under a repository that checks every other text file out with LF.
  it('keeps the batch script CRLF in a checkout and LF in the index', () => {
    const line = execFileSync('git', ['ls-files', '--eol', 'native/android/gradlew.bat'], { cwd: ROOT, encoding: 'utf8' });

    expect(line.trim().split(/\s+/).slice(0, 4)).toEqual(['i/lf', 'w/crlf', 'attr/text', 'eol=crlf']);
  });
});

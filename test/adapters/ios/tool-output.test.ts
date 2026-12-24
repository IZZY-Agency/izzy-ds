// What is taken out of a tool's output before izzy-ds stores it: the report is uploaded by the installed CI workflow.
// Every path, name, variable and credential below is a test input, made up and plainly not real.
import { describe, expect, it } from 'vitest';
import { clean, clipEnd, clipStart, ownOf } from '../../../src/adapters/ios/tool-output.js';

const HOME = '/Users/test-input';
const own = ownOf(['/Users/test-input/code/app'], { HOME, USER: 'test-input' });
const cleaned = (text: string) => clean(text, own);

describe('the checkout\'s and the home folder\'s own paths', () => {
  it('are cut where a slash follows', () => {
    expect(cleaned(`Writing to ${HOME}/code/app/.izzy-ds/x.log, see ${HOME}/Library/Logs/y.log`)).toBe('Writing to .izzy-ds/x.log, see ~/Library/Logs/y.log');
  });

  it('are cut where no slash follows: at the end, before a space, a quote, a colon or the full stop of a sentence', () => {
    expect(cleaned(`cd ${HOME}/code/app`)).toBe('cd .');
    expect(cleaned(`HOME is '${HOME}': not found in ${HOME}.`)).toBe('HOME is \'~\': not found in ~.');
  });

  it('are not cut out of a longer name', () => {
    expect(cleaned('/Users/test-inputer/x and /Users/test-input.backup/y')).toBe('/Users/test-inputer/x and /Users/test-input.backup/y');
    expect(clean('/opt/a/app-two/x /opt/a/app/x', ownOf(['/opt/a/app'], {}))).toBe('/opt/a/app-two/x x');
  });

  // review 2, 4: only a whole part of a path is one of these; what a file name may hold goes on with the name
  it.each(['+', '-', '.', '_', '~', '@', 'x', '7'])('are not cut before %s and more of a name, for the checkout, the home folder or the user', (mark) => {
    const line = `/work/app${mark}demo/View.swift /home/ci${mark}old/x /tmp/runner${mark}backup`;
    expect(clean(line, ownOf(['/work/app'], { HOME: '/home/ci', USER: 'runner' }))).toBe(line);
  });

  it('are cut before what no name holds, and before the mark that ends a sentence', () => {
    expect(cleaned(`<${HOME}> [${HOME}] {${HOME}} ${HOME}|x ${HOME}; \`${HOME}\` \u201C${HOME}\u201D`)).toBe('<~> [~] {~} ~|x ~; `~` \u201C~\u201D');
    expect(cleaned(`Is it in ${HOME}? See '${HOME}/code/app.' Stop at ${HOME}!\nnext`)).toBe('Is it in ~? See \'..\' Stop at ~!\nnext');
    expect(clean('/work/app+demo /work/app, /tmp/runner+backup /tmp/runner', ownOf(['/work/app'], { USER: 'runner' })))
      .toBe('/work/app+demo ., /tmp/runner+backup /tmp/<user>');
  });

  it('are not cut out of the middle of another path, where the user\'s name is still taken out', () => {
    expect(cleaned(`/copy${HOME}/code/app/x, /System/Volumes/Data${HOME}/y`)).toBe('/copy/Users/<user>/code/app/x, /System/Volumes/Data/Users/<user>/y');
  });

  it('are cut after what a list or a setting puts before a path', () => {
    expect(cleaned(`SRCROOT=${HOME}/code/app (${HOME}/a) a:${HOME}/b,${HOME}/c`)).toBe('SRCROOT=. (~/a) a:~/b,~/c');
  });

  it('are cut where a compiler flag stands before them', () => {
    expect(cleaned(`-I${HOME}/code/app/include -L${HOME}/lib`)).toBe('-Iinclude -L~/lib');
  });

  it('are cut in the spelling a shell line or a file URL gives them', () => {
    const spaced = ownOf([`${HOME}/My Code (old)`], { HOME });
    expect(clean(`${HOME}/My\\ Code\\ \\(old\\)/a.swift file://${HOME}/My%20Code%20(old)/b.swift`, spaced)).toBe('a.swift file://b.swift');
  });

  it('the longest of two is cut first, so the shorter never leaves a part of it', () => {
    const two = ownOf(['/var/x/app', '/private/var/x/app'], {});
    expect(clean('/private/var/x/app/a.swift', two)).toBe('a.swift');
  });

  it('an unset home, or the root folder as home, changes nothing', () => {
    expect(clean('/usr/bin/x and /', ownOf([], {}))).toBe('/usr/bin/x and /');
    expect(clean('/usr/bin/x and /', ownOf([''], { HOME: '/', USER: '' }))).toBe('/usr/bin/x and /');
  });
});

describe('the user\'s name', () => {
  it('is taken out where it is a whole part of a path, and nowhere else', () => {
    expect(cleaned('/private/var/tmp/test-input/x /Volumes/b/test-input')).toBe('/private/var/tmp/<user>/x /Volumes/b/<user>');
    expect(cleaned('/x/test-inputs/y test-input: a test input')).toBe('/x/test-inputs/y test-input: a test input');
  });

  it('is the home folder\'s and USER\'s, where they differ', () => {
    const two = ownOf([], { HOME: '/Users/test-home', USER: 'test-login' });
    expect(clean('/a/test-home/b /a/test-login/b', two)).toBe('/a/<user>/b /a/<user>/b');
  });
});

describe('a variable Xcode\'s script phases print', () => {
  it('is dropped with its whole line, in each of the three spellings', () => {
    const text = [
      'before', '    export TEST_INPUT_TOKEN\\=not-a-real-token', 'export TEST_INPUT_TOKEN=not-a-real-token',
      '    setenv TEST_INPUT_TOKEN not-a-real-token', 'after',
    ].join('\n');
    expect(cleaned(text)).toBe('before\nafter');
  });

  it('leaves a line that only speaks of an export', () => {
    expect(cleaned('export of the archive failed\nerror: export failed: x=1')).toBe('export of the archive failed\nerror: export failed: x=1');
  });
});

describe('a URL\'s user and password', () => {
  it('are cut, the rest of the URL kept', () => {
    expect(cleaned('fetch https://test-input-user:not-a-real-password@example.invalid/r.git failed')).toBe('fetch https://example.invalid/r.git failed');
    expect(cleaned('https://not-a-real-token@example.invalid/r')).toBe('https://example.invalid/r');
  });

  it('an address after the URL\'s path, or one without a URL, stays', () => {
    expect(cleaned('https://example.invalid/a?to=x@example.invalid and y@example.invalid')).toBe('https://example.invalid/a?to=x@example.invalid and y@example.invalid');
  });

  it('a long line of many URL starts and no @ is read once', () => {
    const line = '://a'.repeat(500_000);
    const started = Date.now();
    expect(cleaned(line)).toBe(line);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('a bound in bytes, at a character boundary', () => {
  it.each(['é', '€', '\u{1F600}'])('keeps whole characters of %s, from the end or from the start', (ch) => {
    for (let bytes = 20; bytes < 28; bytes += 1) {
      for (const cut of [clipStart(ch.repeat(100), bytes), clipEnd(ch.repeat(100), bytes)]) {
        const kept = cut.replace('…', '');
        expect(kept).toBe(ch.repeat(kept.length / ch.length));
        expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(bytes);
        expect(Buffer.byteLength(kept)).toBeGreaterThan(bytes - 4);
      }
    }
  });

  it('leaves a text that fits, and marks the side it cut', () => {
    expect(clipStart('abc', 3)).toBe('abc');
    expect(clipEnd('abc', 3)).toBe('abc');
    expect(clipStart('abcd', 3)).toBe('…bcd');
    expect(clipEnd('abcd', 3)).toBe('abc…');
  });
});

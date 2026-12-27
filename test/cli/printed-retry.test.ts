// Issue #154. Invariant: a command izzy-ds prints is the one its reader pastes: each argument of a printed setup retry is
// one word of the reader's shell (the shell the launcher is printed for) equal to the value given, whatever it holds, the
// launcher's own text included. Every value and repo is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { dropFixture, makeFixture, type Fixture } from '../lifecycle/helpers/apply-fixture.js';
import { psWords } from '../lifecycle/helpers/follow.js';
import { STORED_CLI } from '../lifecycle/helpers/printed.js';
import { runPrinted } from '../lifecycle/helpers/printed-shell.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const real = (p: string) => fs.realpathSync.native(p);
const PINNED = ['npx', '--prefix=/', `izzy-ds@${kitVersion()}`, '--root'];
const VALUES: Record<string, string> = {
  'a space': 'My App',
  'an apostrophe': "C:\\Dev\\O'Brien\\jdk",
  'a double quote': 'the "main" app',
  'a dollar sign': 'a $HOME b',
  'an equals sign': 'a=b',
  'a backtick': 'a `date` b',
  'a trailing backslash': 'C:\\My Apps\\',
  "the launcher's own text": `Demo ${STORED_CLI} QA`,
  "the local launcher's own text": 'Demo ./node_modules/.bin/izzy-ds QA',
  "the launcher's own text after an apostrophe": `it's ${STORED_CLI} QA`,
};
const option = (value: string) => `android.module=${value}`;

// The words of a line printed for a POSIX shell (POSIX Shell Command Language 2.2): white space separates, a
// single-quoted part is literal, a backslash outside quotes takes the next character as it is.
function posixWords(text: string): string[] {
  const words: string[] = [];
  const part = /'([^']*)'|\\([^])|([^\s'"$`\\;&|<>()]+)|(\s+)/gy;
  let word: string | null = null;
  for (let at = 0; at < text.length; at = part.lastIndex) {
    part.lastIndex = at;
    const m = part.exec(text);
    if (m === null) throw new Error(`not a plain word at ${at} of the printed line ${text}`);
    if (m[4] !== undefined) {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + (m[1] ?? m[2] ?? m[3]!);
  }
  if (word !== null) words.push(word);
  return words;
}

async function onPlatform<T>(platform: NodeJS.Platform, run: () => Promise<T>): Promise<T> {
  const host = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return await run();
  } finally {
    Object.defineProperty(process, 'platform', { value: host });
  }
}

const fixtures: Fixture[] = [];
beforeEach(() => isolateGit());
afterEach(async () => {
  for (const f of fixtures.splice(0)) await dropFixture(f);
});
async function fixture(): Promise<Fixture> {
  const f = await makeFixture();
  fixtures.push(f);
  return f;
}

// The setup refused for its missing PRODUCT.md: the retry is the end of the last stderr line
const SETUP = { role: 'both', locales: 'en,fr', sourceLocale: 'en', a11y: 'AA', prefix: 'fx', agents: 'claude-code' };
async function retryOf(mode: 'init' | 'adopt', f: Fixture, options: string[], owners: string): Promise<string> {
  const io = fakeIO(f.root, f.env);
  const given = { ...SETUP, owners, option: options };
  const code = mode === 'init' ? await initCommand({ scaffold: true, ...given }, io, { adapters: [] }) : await adoptCommand({ import: true, ...given }, io, { adapters: [] });
  expect(code).toBe(2);
  const last = io.stderr.join('').trimEnd().split('\n').at(-1)!;
  const m = /, then run (.+) again$/.exec(last);
  expect(m, last).not.toBeNull();
  return m![1]!;
}
const wanted = (mode: 'init' | 'adopt', root: string, options: string[], owners: string) => [
  ...PINNED, real(root), ...(mode === 'init' ? ['init', '--scaffold'] : ['adopt', '--import']),
  '--role', 'both', '--locales', 'en,fr', '--source-locale', 'en', '--a11y', 'AA', '--prefix', 'fx', '--owners', owners, '--agents', 'claude-code',
  ...options.flatMap((o) => ['--option', o]),
];

describe('a printed setup retry gives each value back as one argument (issue #154)', { timeout: limit(60_000) }, () => {
  for (const [shell, platform, words] of [['a POSIX shell', 'linux', posixWords], ['PowerShell', 'win32', psWords]] as const) {
    it.each(Object.entries(VALUES))(`printed for ${shell}: %s`, async (_name, value) => {
      const f = await fixture();
      for (const mode of ['init', 'adopt'] as const) {
        const line = await onPlatform(platform, () => retryOf(mode, f, [option(value)], value));
        expect(words(line)).toEqual(wanted(mode, f.root, [option(value)], value));
      }
    });
  }

  // about_Arrays, about_Splatting: a bare comma makes an array and a leading `@` splats, which psWords doesn't model
  it('quotes for PowerShell what only a POSIX shell takes bare', async () => {
    const f = await fixture();
    const printed = (platform: NodeJS.Platform) => onPlatform(platform, () => retryOf('init', f, [option(':app')], '@octo-org/design'));
    expect(await printed('win32')).toContain("--locales 'en,fr' --source-locale en --a11y AA --prefix fx --owners '@octo-org/design' --agents claude-code --option 'android.module=:app'");
    expect(await printed('linux')).toContain('--locales en,fr --source-locale en --a11y AA --prefix fx --owners @octo-org/design --agents claude-code --option android.module=:app');
  });

  // The host's own shell reads the line: sh here and on Linux, Windows PowerShell on CI's Windows job. The launcher is
  // replaced by a command that writes the arguments the shell gave it (in PowerShell a function: what the shell itself
  // read, before Windows joins the arguments of a native command into one string).
  it("read by this machine's own shell, every value at once", async () => {
    const f = await fixture();
    const win = process.platform === 'win32';
    const keys = Object.values(VALUES).map((v, i) => `android.k${i}=${v}`);
    const owners = VALUES['an apostrophe']!;
    const line = await retryOf('init', f, keys, owners);
    const head = `npx --prefix=/ izzy-ds@${kitVersion()} `;
    expect(line.startsWith(head)).toBe(true);
    const script = path.join(tempDir('izzy-ds-argv-'), 'argv.cjs');
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
    const args = line.slice(head.length);
    const out = win
      ? runPrinted(`function Show-Words { ConvertTo-Json -Compress -InputObject @($args) }; Show-Words ${args}`, f.root)
      : runPrinted(`'${process.execPath}' '${script}' ${args}`, f.root);
    expect(JSON.parse(out)).toEqual(wanted('init', f.root, keys, owners).slice(PINNED.length - 1));
  });
});

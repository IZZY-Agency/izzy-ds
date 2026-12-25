// The izzy-ds skill folder (Plan 3 Task 18): its front matter, its credits line, its five playbooks, the commands it
// tells an agent to run, and the proposal reference. test/repo/plugin.test.ts checks that the plugin's copy equals it.
// The test fails if SKILL.md links a file that doesn't exist, or a playbook sends the reader to a command, a flag or a
// platform step this version doesn't have.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildProgram } from '../../src/cli/program.js';
import { GRADLE_CACHES } from '../../src/adapters/android/options.js';
import { ANDROID_WORKFLOW_PATH, FAILED_SNAPSHOTS_DIR, renderAndroidWorkflow } from '../../src/adapters/android/workflow.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { validateCommands } from '../../src/check/attest.js';
import { CLUSTER_KEYS, MEMBER_KEYS, PROPOSAL_KEYS } from '../../src/lifecycle/adopt/proposal.js';

const SKILL = path.resolve(import.meta.dirname, '../../skills/izzy-ds');
const PLAYBOOKS = ['init', 'adopt', 'new-component', 'token-change', 'migration-wave'].map((n) => `playbooks/${n}.md`);
const read = (rel: string) => readFileSync(path.join(SKILL, rel), 'utf8');

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}
const files = filesUnder(SKILL);

const program = buildProgram();
const notBuilt = Object.keys(NOT_BUILT).sort();
// `hook` is registered outside NOT_BUILT: it exits 0 and prints nothing, so an agent never runs it as a step either.
const builtCommands = program.commands.map((c) => c.name()).filter((n) => !notBuilt.includes(n) && n !== 'hook').sort();

const body = read('SKILL.md');
const front = /^---\n([\s\S]*?)\n---\n/.exec(body);
const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(front?.[1] ?? '')?.[1];
// a `## <title>` section of a Markdown text, up to the next `## `
const section = (text: string, title: string) => text.split(/^## /m).find((s) => s.startsWith(`${title}\n`));

// The command notation the skill uses. A command is written in code: an inline code span (which may run over a line
// break) or a line of a fenced block (a line that ends in a backslash goes on in the next; a longer fence may hold a
// shorter one). It starts with a launcher: `npx izzy-ds`, `npx izzy-ds@<version>`, `npx --prefix=/ izzy-ds@<version>`, or
// a path that ends in `node_modules/.bin/izzy-ds`; then an optional `--root <root>` (quoted when it holds a space); then
// the command, its subcommand, its arguments and its options. A span that starts with a command's name and goes on
// (`apply --plan <digest>`) refers to that command and is read the same way. The parser fails closed: izzy-ds in code
// after any other launcher (`pnpm exec`, a bare `izzy-ds trust`, `izzy-ds.cmd`), or a launcher in prose, is a problem.
// A placeholder for the command (`<command>`) names none; `…` stands for flags given before.
interface Invocation {
  text: string; // the code it was read from, for messages
  launcher: boolean; // false: a reference by name (`apply --plan <digest>`)
  words: { w: string; quoted: boolean }[]; // from the command on
}
// unslop.md (another plan's file, not changed here) names the check by the CLI's name, as a tool, never as a step
const NAMED_AS_A_TOOL = ['izzy-ds check'];
const LAUNCHER_IN_PROSE = /\bnpx\s+(?:--prefix=\S+\s+)?izzy-ds\b|node_modules\/\.bin\/izzy-ds\b/;

function codePieces(markdown: string): { pieces: string[]; prose: string } {
  const pieces: string[] = [];
  const outside: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  let block: string[] = [];
  for (const line of markdown.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (marker === undefined) outside.push(line);
      else ((fence = { ch: marker[0]!, len: marker.length }), (block = []));
    } else if (marker !== undefined && marker[0] === fence.ch && marker.length >= fence.len && line.trim() === marker) {
      pieces.push(...block.join('\n').replace(/\\\n/g, ' ').split('\n'));
      fence = null;
    } else block.push(line);
  }
  if (fence !== null) pieces.push(`unclosed fence: ${block.join(' ')}`);
  const prose = outside.join('\n').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _ticks, span: string) => {
    pieces.push(span);
    return ' ';
  });
  return { pieces, prose };
}

function tokens(piece: string) {
  return [...piece.replace(/\s+/g, ' ').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => ({ w: m[1] ?? m[2] ?? m[3]!, quoted: m[3] === undefined }));
}

// Every izzy-ds command a Markdown text writes, and every izzy-ds-looking text that is not in the notation above.
function invocations(markdown: string, tools: string[] = []): { found: Invocation[]; notation: string[] } {
  const { pieces, prose } = codePieces(markdown);
  const found: Invocation[] = [];
  const notation: string[] = [];
  for (const line of prose.split('\n')) if (LAUNCHER_IN_PROSE.test(line)) notation.push(`a launcher outside code: ${line.trim()}`);
  for (const piece of pieces) {
    const t = tokens(piece);
    const text = piece.replace(/\s+/g, ' ').trim();
    // a reference by name: a command's name, then an option, a placeholder or (for a command with subcommands) one of them
    const named = t[0]!.quoted ? undefined : program.commands.find((c) => c.name() === t[0]!.w);
    const second = t[1]?.w ?? '';
    if (named !== undefined && (/^--?[A-Za-z]/.test(second) || (named.commands.length > 0 && (second.startsWith('<') || named.commands.some((c) => c.name() === second))))) {
      found.push({ text, launcher: false, words: t });
    }
    for (let i = 0; i < t.length; i++) {
      const { w, quoted } = t[i]!;
      if (quoted) continue;
      let ok: boolean;
      if (/(^|\/)node_modules\/\.bin\/izzy-ds$/.test(w)) ok = true;
      else if (/^izzy-ds(@\S+)?$/.test(w)) {
        ok = t[i - 1]?.w === 'npx' || (t[i - 1]?.w === '--prefix=/' && t[i - 2]?.w === 'npx');
        // izzy-ds that a command or an option does not follow is a name (the package, or the CLI in a message it prints:
        // `izzy-ds init: PRODUCT.md is missing`), not a command
        const next = t[i + 1]?.w ?? '';
        if (!ok && !next.startsWith('-') && !program.commands.some((c) => c.name() === next)) continue;
        if (!ok && tools.includes(text)) continue;
      } else if (/(^|[\/\\])izzy-ds(\.cmd|\.ps1|\.exe)$/.test(w)) ok = false;
      else continue;
      if (!ok) {
        notation.push(`not a launcher the skill uses: ${text}`);
        continue;
      }
      let j = i + 1;
      if (t[j]?.w === '--root') {
        if (t[j + 1] === undefined) notation.push(`--root without a value: ${text}`);
        j += 2;
      } else if (t[j]?.w.startsWith('--root=')) j++;
      // the launcher alone names no command
      if (t[j] !== undefined) found.push({ text, launcher: true, words: t.slice(j) });
    }
  }
  return { found, notation };
}

// The commands that need another option when they take one, for the forms the playbooks use (src/cli/commands/adopt.ts
// refuses `--baseline` and `--level` without `--reason`; src/cli/commands/attest.ts needs all four).
const REQUIRES: { command: string; when: string | null; needs: string[] }[] = [
  { command: 'adopt', when: '--baseline', needs: ['--reason'] },
  { command: 'adopt', when: '--level', needs: ['--reason'] },
  { command: 'attest', when: null, needs: ['--impeccable', '--commands', '--p0', '--p1'] },
];

// What is wrong with one command as written: the command or its subcommand doesn't exist or isn't built, an option the
// command doesn't have (long, short, upper case, `--x=value`), a value missing, an argument too many or too few, or an
// option the REQUIRES table says goes with another.
function stepProblems(inv: Invocation): string[] {
  const words = inv.words;
  const at = (msg: string) => `${inv.text}: ${msg}`;
  if (words[0]!.w.startsWith('<')) return []; // a placeholder command
  let command: Command | undefined = program.commands.find((c) => c.name() === words[0]!.w);
  if (command === undefined) return [at(`no such command ${words[0]!.w}`)];
  if (!builtCommands.includes(words[0]!.w)) return [at('that command is not built')];
  let used = 1;
  while (command.commands.length > 0) {
    const next = words[used]?.w;
    if (next?.startsWith('<')) return [];
    const sub: Command | undefined = command.commands.find((c) => c.name() === next);
    if (sub === undefined) return [at(`${command.name()} has no subcommand ${next ?? '(none)'}`)];
    command = sub;
    used++;
  }
  const problems: string[] = [];
  const seen: string[] = [];
  let positional = 0;
  for (let i = used; i < words.length; i++) {
    const { w, quoted } = words[i]!;
    if (!quoted && (w === '…' || w === '...')) continue; // an elision: the flags given before
    if (quoted || !/^-./.test(w)) {
      positional++;
      continue;
    }
    const [name, inline] = w.includes('=') ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w, undefined];
    if (name === '--help' || name === '-h') continue;
    const option = command.options.find((o) => o.long === name || o.short === name);
    if (option === undefined) {
      problems.push(at(`no option ${name}`));
      continue;
    }
    seen.push(option.long!);
    const takes = option.required || option.optional;
    if (!takes) {
      if (inline !== undefined) problems.push(at(`${name} takes no value`));
      continue;
    }
    if (inline !== undefined) continue;
    if (option.variadic) {
      let n = 0;
      while (words[i + 1] !== undefined && (words[i + 1]!.quoted || !/^-./.test(words[i + 1]!.w))) (i++, n++);
      if (n === 0 && option.required && inv.launcher) problems.push(at(`${name} needs a value`));
    } else if (words[i + 1] === undefined || (!words[i + 1]!.quoted && /^--./.test(words[i + 1]!.w))) {
      if (option.required && inv.launcher) problems.push(at(`${name} needs a value`)); // a reference names the option
    } else i++;
  }
  const args = command.registeredArguments;
  if (!args.some((a) => a.variadic) && positional > args.length) problems.push(at(`${positional - args.length} argument(s) too many`));
  if (positional < args.filter((a) => a.required).length) problems.push(at('an argument is missing'));
  if (inv.launcher) {
    const name = words.slice(0, used).map((x) => x.w).join(' ');
    for (const r of REQUIRES.filter((x) => x.command === name && (x.when === null || seen.includes(x.when)))) {
      for (const need of r.needs.filter((n) => !seen.includes(n))) problems.push(at(`${r.when ?? name} needs ${need}`));
    }
  }
  return problems;
}
const problemsIn = (markdown: string, tools: string[] = []) => {
  const { found, notation } = invocations(markdown, tools);
  return [...notation, ...found.flatMap(stepProblems)];
};

describe('the skill folder', () => {
  it('has front matter that meets the agentskills.io limits', () => {
    expect(front).not.toBeNull();
    const name = field('name')!;
    expect(name).toBe('izzy-ds');
    expect(name).toBe(path.basename(SKILL));
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(64);
    const description = field('description')!;
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(field('license')).toBe('MIT AND CC-BY-4.0');
  });

  it('keeps SKILL.md under 500 lines and ends on the credits line', () => {
    expect(body.split('\n').length).toBeLessThan(500);
    const last = body.split('\n').filter((l) => l.trim() !== '').at(-1)!;
    expect(last).toContain('https://github.com/heydamir/unslop');
    expect(last).toContain('CC BY 4.0');
  });

  it('contains no @latest', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toContain('@latest');
  });

  it('has the five playbooks and the proposal reference, and the routing table links each of them', () => {
    const routing = section(body, 'Which playbook');
    expect(routing, 'a "## Which playbook" section').toBeDefined();
    for (const rel of [...PLAYBOOKS, 'reference/proposal.md', 'unslop.md']) {
      expect(existsSync(path.join(SKILL, rel)), rel).toBe(true);
      expect(routing, rel).toContain(`](${rel})`);
    }
    // the slice's interim lines are gone: every playbook is written
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/Not written in this version|There is no new-component playbook/);
  });

  it('links only files that exist', () => {
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      for (const [, target] of readFileSync(f, 'utf8').matchAll(/\]\(((?!https?:|#|mailto:)[^)\s]+)\)/g)) {
        expect(existsSync(path.resolve(path.dirname(f), target!.split('#')[0]!)), `${path.relative(SKILL, f)} links ${target}`).toBe(true);
      }
    }
  });

  // a section that goes (the issue #97 workaround) takes its links with it: every `#anchor` names a heading of its file,
  // slugged as GitHub does (lower case, punctuation dropped, spaces to hyphens)
  it('links only headings that exist', () => {
    const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const md = files.filter((x) => x.endsWith('.md'));
    const anchors = new Map(md.map((f) => [f, new Set([...readFileSync(f, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]!)))]));
    for (const f of md) {
      for (const [, file, anchor] of readFileSync(f, 'utf8').matchAll(/\]\(((?!https?:|mailto:)[^)\s#]*)#([^)\s]+)\)/g)) {
        const target = file === '' ? f : path.resolve(path.dirname(f), file!);
        expect(anchors.get(target)?.has(anchor!), `${path.relative(SKILL, f)} links ${file}#${anchor}`).toBe(true);
      }
    }
  });

  it('reads a command in every form of the notation', () => {
    // test inputs: each form a playbook may write
    const text = [
      'Run `npx izzy-ds check',
      '--files a.css` over a line break.',
      '```sh',
      'npx izzy-ds \\',
      '  attest Button --impeccable 4.7.0 \\',
      '  --commands harden audit unslop polish audit --p0 0 --p1 0',
      '```',
      '````md',
      '```sh',
      'npx izzy-ds sync --ref izzy-ds-home@1.2.0',
      '```',
      '````',
      'Then `npx --prefix=/ izzy-ds@0.1.0 --root "/work/my app" adopt --wire`, `npx izzy-ds@0.1.0 doctor --rendered`,',
      '`./node_modules/.bin/izzy-ds apply --plan <digest>`, `apps/web/node_modules/.bin/izzy-ds web update-screenshots --tier nightly`',
      'and `adopt --level core=strict --reason "<who>: <why>"`. A placeholder is no command: `npx izzy-ds <command>`; the',
      'package alone is a name: `izzy-ds@<version>`, and so are `.izzy-ds/plan.json` and `izzy-ds-home@1.2.0`.',
    ].join('\n');
    const { found, notation } = invocations(text);
    expect(notation).toEqual([]);
    expect(found.map((s) => s.words.slice(0, s.words[0]!.w === 'web' ? 2 : 1).map((x) => x.w).join(' ')).sort()).toEqual(
      ['<command>', 'adopt', 'adopt', 'apply', 'attest', 'check', 'doctor', 'sync', 'web update-screenshots'],
    );
    expect(found.flatMap(stepProblems)).toEqual([]);
  });

  // Each of these is wrong in one way the walk must see (test inputs).
  it.each([
    ['an unknown flag over a line break', 'Run `npx izzy-ds check\n--no-such-flag` now.'],
    ['an unknown flag after a continuation', '```sh\nnpx izzy-ds attest Button --impeccable 4.7.0 \\\n  --wrong-after-break 1\n```'],
    ['a continuation right after the launcher', '```sh\nnpx izzy-ds \\\n  check --wrong\n```'],
    ['an unknown flag in a nested fence', '````md\n```sh\nnpx izzy-ds sync --wrong\n```\n````'],
    ['a quoted --root with a space', '`npx --prefix=/ izzy-ds@0.1.0 --root "/my app" adopt --wrong`'],
    ['a launcher in prose', 'In prose: npx izzy-ds sync --ref x.'],
    ['a bare izzy-ds command', 'Never run `izzy-ds trust` yourself.'],
    ['pnpm exec', '`pnpm exec izzy-ds check`'],
    ['npm exec', '`npm exec izzy-ds check`'],
    ['the Windows launcher', '`node_modules\\.bin\\izzy-ds.cmd check`'],
    ['a subcommand that does not exist', '`npx izzy-ds web typo`'],
    ['a command that does not exist', '`npx izzy-ds deploy`'],
    ['a short option', '`npx izzy-ds check -x`'],
    ['an upper-case option', '`npx izzy-ds check --Files a.css`'],
    ['an unknown option with =', '`npx izzy-ds check --bogus=1`'],
    ['a value on a flag', '`npx izzy-ds check --json=1`'],
    ['an argument too many', '`npx izzy-ds check everything`'],
    ['attest without its spec', '`npx izzy-ds attest --impeccable 1.0.0 --commands harden --p0 0 --p1 0`'],
    ['adopt --baseline without --reason', '`npx izzy-ds adopt --baseline`'],
    ['adopt --level without --reason', '`npx izzy-ds adopt --level core=strict`'],
    ['attest without --p1', '`npx izzy-ds attest Button --impeccable 1.0.0 --commands harden audit --p0 0`'],
    ['a reference with an unknown flag', 'then `apply --plan <digest> --force`'],
  ])('fails %s', (_name, text) => {
    expect(problemsIn(text)).not.toEqual([]);
  });

  it('names a built command, and only its options, in every izzy-ds step of every file', () => {
    const md = files.filter((x) => x.endsWith('.md'));
    // every playbook names its commands
    for (const rel of PLAYBOOKS) expect(invocations(read(rel)).found.some((s) => s.launcher), rel).toBe(true);
    expect(md.flatMap((f) => problemsIn(readFileSync(f, 'utf8'), path.basename(f) === 'unslop.md' ? NAMED_AS_A_TOOL : []).map((p) => `${path.relative(SKILL, f)}: ${p}`))).toEqual([]);
  });

  // No file the skill holds (the front matter's description aside: it names the product) names a native linter or build
  // tool, so no step runs one by hand. Jetpack Compose apps are in this version (Plan 6 Task 11); their rendered checks run
  // on a developer's machine (the kit's JVM preview tester, Plan 6 Task 22), where they are reported as CI-only, and judge
  // in CI (the emulator test too, Task 24): a sentence that names Compose or Android with screenshots, previews or the
  // rendered checks says which of the two it speaks of. A sentence that names Compose's contrast calls it an estimate and never verified. unslop.md comes from another
  // plan and is not checked here.
  const OWN = [...PLAYBOOKS, 'SKILL.md', 'reference/proposal.md'];
  function platformProblems(text: string): string[] {
    const withoutFront = text.replace(/^---\n[\s\S]*?\n---\n/, '');
    // SwiftUI apps are in this version (Plan 5 Task 11): a skill text may name iOS, SwiftUI, Xcode and the native review
    // (`audit.native`, review codex-1 R18). Compose apps are too, with their rendered checks.
    // Whose terms the workflow's other cache is under is no step (issue #188), and neither is the config option that chooses
    // it (issue #189): that phrase and that key may name Gradle.
    const problems = [...withoutFront.replaceAll("under Gradle's terms of use", '').replaceAll('"gradleCache"', '').matchAll(/swiftlint|detekt|xcodebuild|gradle/gi)].map((m) => `names ${m[0]}`);
    const sentences = withoutFront.split(/\n\s*\n/).flatMap((p) => p.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z`*])/));
    for (const s of sentences.filter((x) => /Compose|\bAndroid\b/.test(x) && /screenshot|preview|rendered/i.test(x))) {
      if (!/[Oo]n a developer's machine|\bCI\b/.test(s)) problems.push(`names Compose's rendered checks without saying where they run: ${s}`);
      if (/not in this version/.test(s)) problems.push(`names Compose's rendered checks as if they were not here: ${s}`);
    }
    for (const s of sentences.filter((x) => /Compose|\bAndroid\b/.test(x) && /contrast/i.test(x))) {
      if (!/estimate|measure/.test(s) || /verif|guarantee/i.test(s)) problems.push(`names Compose's contrast as verified: ${s}`);
    }
    return problems;
  }
  it('names no platform step this version does not have', () => {
    expect(OWN.flatMap((rel) => platformProblems(read(rel)).map((p) => `${rel}: ${p}`))).toEqual([]);
  });
  it.each([
    ['a native build by hand', 'Build it with xcodebuild.'],
    ['a Gradle task by hand', 'Run the Gradle check task.'],
    ['Compose screenshots over a line break', 'Record the Jetpack\nCompose screenshots too. They are checked.'],
    ['an Android rendered check', 'The Android rendered stage runs the previews.'],
    ['Compose in CI as missing', 'In CI the rendered checks of Compose are not in this version.'],
    ['Compose contrast as verified', 'On Compose, text contrast is verified on a developer\'s machine.'],
  ])('fails a skill text that names %s', (_name, text) => {
    expect(platformProblems(text)).not.toEqual([]);
  });
  it("the Compose playbook says what a developer's machine prints, what CI does with it, and what a tier renders", () => {
    const text = read('playbooks/new-component.md');
    // the local detail never knows a11yFailOn (rendered.ts, localAtf): the warning is printed whatever it is
    expect(text).toMatch(/`1 WARNING TextContrastCheck at …`\), whatever `a11yFailOn` is, and fails nothing there/);
    expect(text).toMatch(/In CI, [^.]*`a11yFailOn: warning`, the default,[^.]*fails the unit[^.]*`error`[^.]*passes, and an `ADVICE` line of the unit counts its warnings by check/);
    // the measurement judges, and the estimate only where it did not measure every text (rendered.ts, measured; #167)
    expect(text).toMatch(/the `contrast` unit[^.]* judges it, in CI and on a developer's machine alike/);
    // the rule stands once in the kit and once here, in the same words
    const kit = readFileSync(path.join(import.meta.dirname, '../../native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/TextContrastMeasure.kt'), 'utf8').replace(/\n \* /g, ' ');
    const rule = /A text fails where a patch of it is weak: [^.]+\./.exec(kit)?.[0];
    expect(rule).toBeDefined();
    expect(text).toContain(rule!);
    const letter = /It fails too where all the ink of one letter is weak, [^.]+\./.exec(kit)?.[0];
    expect(letter).toBeDefined();
    expect(text).toContain(letter!);
    expect(text).toMatch(/Where the kit measured the text the estimate is about, the estimate decides nothing and is only told\. Where it did not, [^.]*the estimate is a warning:/);
    expect(text).not.toMatch(/in every configuration of the render matrix/);
    expect(text).toMatch(/renders each preview in the configurations of the render matrix that the check's tier selects[^.]*`--tier nightly`/);
  });
  it("the doctor row says what it reads in an Android app's own files, and what `could not tell` means", () => {
    const row = read('SKILL.md').split('\n').find((l) => l.startsWith('| `doctor` |'))!;
    expect(row).toMatch(/For Android[^.]*own manifests, build file and version catalog/);
    expect(row).toMatch(/`android:supportsRtl="false"`[^.]*is a problem/);
    expect(row).toMatch(/`could not tell`[^.]*not a problem[^.]*what was read[^.]*the line to add/);
    expect(row).toMatch(/Material 3[^.]*only where the app applies the kit's plugin[^.]*never a problem/);
  });
  it("names Gradle for its terms and the cache's option only, never as a step", () => {
    expect(platformProblems('Set `"gradleCache": "enhanced"`.')).toEqual([]);
    expect(platformProblems('Set `"gradleCache": "enhanced"`, then run gradle build.')).toEqual(['names gradle']);
    expect(platformProblems("Another cache, under Gradle's terms of use.")).toEqual([]);
    expect(platformProblems("Another cache, under Gradle's terms of use. Then run ./gradlew build.")).toEqual(['names gradle']);
  });
  it('passes a skill text that names iOS, SwiftUI, Xcode, Compose, Android and the native review', () => {
    expect(platformProblems('A SwiftUI app is checked on macOS with a full Xcode. The iOS units run there. `audit.native` reads its native reference.')).toEqual([]);
    expect(platformProblems('A Jetpack Compose app is set up and its source is checked. The rendered checks of Android judge in CI.')).toEqual([]);
    expect(platformProblems("On a developer's machine a Compose app's rendered checks run on the JVM. On Compose, text contrast is measured.")).toEqual([]);
  });

  it("the Compose playbook says how to get a failed CI run's pictures, how to make goldens of them, and what the workflow's cache is", () => {
    const text = read('playbooks/new-component.md');
    const step = (parse(renderAndroidWorkflow('npm', '.', true)) as { jobs: { android: { steps: { name?: string; uses?: string; with?: { name?: string; 'cache-provider'?: string } }[] } } }).jobs.android.steps;
    const artifact = step.find((s) => s.name?.startsWith('Upload'))!.with!.name!;
    // the names are the workflow's and the rendered stage's own
    expect(artifact).toContain('${{ github.run_attempt }}');
    expect(text).toContain(`gh run download <run id> --name ${artifact.replace('${{ github.run_attempt }}', '<attempt>')} --dir <folder>`);
    // the artifact's root is what its two paths share, .izzy-ds/cache
    expect(text).toContain(`\`${FAILED_SNAPSHOTS_DIR.replace('.izzy-ds/cache/', '')}/<Name>/<state>/<configuration>_actual.png\``);
    // the folder is the project's to choose, as the kit's Gradle plugin declares it
    expect(text).toContain('`<Name>/<state>/<configuration>.png` in the folder that `izzyDs.screenshotsDir` names in the app\'s build file (`src/test/screenshots` in the app\'s module, unless it is set)');
    expect(readFileSync(path.resolve(import.meta.dirname, '../../native/android/kit/src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt'), 'utf8')).toContain('screenshotsDir.convention(project.layout.projectDirectory.dir("src/test/screenshots"))');
    // the references of the nightly tier come from a run started by hand on the branch, before the merge (issue #189): the
    // command names the workflow's own file, input and tier, and the default the text states is the input's
    const { tier } = (parse(renderAndroidWorkflow('npm', '.', true)) as { on: { workflow_dispatch: { inputs: { tier: { default: string; options: string[] } } } } }).on.workflow_dispatch.inputs;
    const start = /`gh workflow run (\S+) --ref <branch> -f (\S+)=(\S+)`/.exec(text);
    expect(start?.slice(1)).toEqual([path.posix.basename(ANDROID_WORKFLOW_PATH), 'tier', 'nightly']);
    expect(tier.options).toContain(start![3]);
    expect(text).toContain(`(the default, \`${tier.default}\`, is what a pull request renders)`);
    expect(text).toMatch(/once the workflow is on the repository's default branch/);
    // GitHub runs the workflow file of the branch the run is started for (review 1 of #201)
    expect(text).toMatch(/runs the workflow file of the branch you name[^.]*: [^.]*bring it into a branch that was cut before/);
    expect(text).not.toMatch(/come from the first run on `main`/);
    // the nightly tier renders no configuration of a brand the app does not ship: neither place says it renders all of them
    expect(text).not.toMatch(/all of them with `--tier nightly`|renders all of it/);
    expect(text.match(/the other configurations of the brands the app is configured for \(`platforms\.android\.options\.brands`/g)).toHaveLength(2);
    expect(step.some((s) => s.with?.['cache-provider'] === 'basic')).toBe(true);
    expect(text).toMatch(/`cache-provider: basic`[^.]*\. The action's other cache, `enhanced`, its own default, [^.]*under Gradle's terms of use: `basic` is the default here so that /);
    // the choice is an option (issue #189): each value the text names is one the schema takes, and an edit still makes the file the team's
    const named = [...text.matchAll(/`(?:"gradleCache": )?"(basic|enhanced)"`/g)].map((m) => m[1]!);
    expect([...new Set(named)].sort()).toEqual([...GRADLE_CACHES]);
    expect(text).toMatch(/an edit makes it the team's\. `npx izzy-ds update` then reports it as modified locally/);
    // the way back (update-android.test.ts holds it): with the option set to the edit's value, update records the file (issue #207)
    expect(text).toMatch(/already changed the line by hand sets the option to the value it wrote, undoes every other edit of that file, and runs `npx izzy-ds update`\. [^.]*`record` step for it and changes no byte of it/);
    expect(text).not.toMatch(/first puts it back|then says there is nothing to apply/);
    expect(text).toMatch(/A second step, `actions\/cache`, keeps [^.]*Robolectric[^.]*`tools fetch android`; it saves them only when the job passed/);
    expect(step.filter((s) => s.uses?.startsWith('actions/cache@'))).toHaveLength(1);
  });
  // What done means in a Compose app (Plan 6 Task 24): a plain `check` runs the rendered checks on the JVM on a developer's
  // machine, reported as CI-only, and in CI they judge, on the JVM and on an emulator, where a screenshot without its
  // reference fails. The same sentences in the playbook and in the AGENTS.md block. No text keeps the exception of the
  // versions without the emulator test (`--stage freshness spec source`, `android:rendered:jvm`).
  const COMPOSE_DONE = /^In a Jetpack Compose app, .*$/m;
  it('says what done means in a Compose app, the same sentences in the playbook and the AGENTS.md block', () => {
    const block = readFileSync(path.resolve(SKILL, '../../templates/agents/agents-block.md'), 'utf8');
    const inBlock = COMPOSE_DONE.exec(block)?.[0];
    expect(inBlock).toBeDefined();
    expect(COMPOSE_DONE.exec(read('playbooks/new-component.md'))?.[0]).toBe(inBlock);
    expect(inBlock).toContain("on a developer's machine a plain `npx izzy-ds check` runs Android's rendered checks on the JVM");
    expect(inBlock).toMatch(/judge in CI, [^.]*on an Android emulator/);
    expect(inBlock).toMatch(/a screenshot without its reference fails there/);
    expect(inBlock).toMatch(/1 and 4 are met when the installed CI's Android job passes too/);
  });
  it('no text keeps the exception of a version without the emulator test', () => {
    const block = readFileSync(path.resolve(SKILL, '../../templates/agents/agents-block.md'), 'utf8');
    const texts: [string, string][] = [...OWN.map((rel): [string, string] => [rel, read(rel)]), ['templates/agents/agents-block.md', block]];
    for (const [rel, text] of texts) {
      const flat = text.replace(/\s+/g, ' ');
      expect(flat, rel).not.toMatch(/--stage freshness spec source|android:rendered:jvm|on a Compose app, the commands named/);
    }
  });

  // The definition of done is written twice: the new-component playbook's list and the AGENTS.md block's "Before calling a
  // component or screen done" list, which setup installs into every project. Both must state the same obligations, in the
  // same order, and none of them negated. The block also names `audit.native` and "light and dark" (the owner's question
  // on issue #41); the playbook speaks of the configured appearances. What they share is compared.
  const OBLIGATIONS: RegExp[][] = [
    [/^`npx izzy-ds check` passes/],
    [/^Its spec exists/, /lists the tokens the code uses/],
    [/^impeccable `harden` has run, then `audit`/, /with no P0 or P1 findings, then the unslop review/, /then `polish`, then one more audit\./, /Record it with `(?:npx izzy-ds )?attest`/],
    [/^Screenshots exist for/, /left-to-right and right-to-left, and default and largest text size\./],
  ];
  const NEGATION = /\b(?:not|never|without|skip|skipped|unless|except|no longer|fails?)\b|n't\b/i;
  function definitionProblems(list: string | undefined): string[] {
    if (list === undefined) return ['no list'];
    const items = [...list.matchAll(/^\d+\. (.*)$/gm)].map((m) => m[1]!);
    if (items.length !== OBLIGATIONS.length) return [`${items.length} items, not ${OBLIGATIONS.length}`];
    return items.flatMap((item, i) => [
      ...OBLIGATIONS[i]!.filter((re) => !re.test(item)).map((re) => `item ${i + 1} misses ${re.source}`),
      ...(NEGATION.test(item.replace(/no P0 or P1 findings/g, '')) ? [`item ${i + 1} is negated: ${item}`] : []),
      ...(OBLIGATIONS[i]!.map((re) => re.exec(item)?.index ?? -1).some((x, k, a) => k > 0 && x < a[k - 1]!) ? [`item ${i + 1} is out of order`] : []),
    ]);
  }
  const blockList = () => /^Before calling a component or screen done:\n\n((?:\d+\. .*\n)+)/m.exec(readFileSync(path.resolve(SKILL, '../../templates/agents/agents-block.md'), 'utf8'))?.[1];
  it("states the same definition of done as the AGENTS.md block's list", () => {
    expect(definitionProblems(blockList())).toEqual([]);
    expect(definitionProblems(section(read('playbooks/new-component.md'), 'Definition of done'))).toEqual([]);
  });
  it.each([
    ['a negated check', (l: string) => l.replace('`npx izzy-ds check` passes', '`npx izzy-ds check` does not need to pass')],
    ['a negated spec', (l: string) => l.replace('Its spec exists', "Its spec doesn't need to exist")],
    ['a review out of order', (l: string) => l.replace('then the unslop review', 'then `polish`, then the unslop review').replace(/then `polish`, then one more audit/, 'then one more audit')],
    ['an item left out', (l: string) => l.split('\n').filter((x) => !x.startsWith('2.')).join('\n')],
  ])('fails a definition of done with %s', (_name, change) => {
    expect(definitionProblems(change(blockList()!))).not.toEqual([]);
  });

  // Every attest command the skill writes passes the four options and a review sequence src/check/attest.ts accepts
  // (validateCommands) for web, iOS, or both; the command table's row writes the three in that order (review codex-1
  // R18), and the playbook writes the row's commands. Android takes the iOS sequences (auditsFor): a spec that lists it, alone
  // or with web, is accepted by the same commands.
  type Platforms = Parameters<typeof validateCommands>[1];
  const PLATFORM_SETS: Platforms[] = [['web'], ['ios'], ['web', 'ios']];
  const sequenceOf = (s: { words: { w: string }[] }): string[] => {
    const i = s.words.findIndex((x) => x.w === '--commands');
    const sequence: string[] = [];
    for (let k = i + 1; i >= 0 && k < s.words.length && !s.words[k]!.w.startsWith('-'); k++) sequence.push(s.words[k]!.w);
    return sequence;
  };
  const accepts = (sequence: string[], platforms: Platforms): boolean => {
    try {
      validateCommands(sequence, platforms);
      return true;
    } catch {
      return false;
    }
  };
  function attestProblems(markdown: string): string[] {
    return invocations(markdown).found.filter((s) => s.launcher && s.words[0]!.w === 'attest').flatMap((s) => {
      const sequence = sequenceOf(s);
      return PLATFORM_SETS.some((p) => accepts(sequence, p)) ? [] : [`${s.text}: no platforms take the sequence ${sequence.join(' ')}`];
    });
  }
  it('writes the review sequences attest accepts for web, iOS and both, the same in the command table and the playbook', () => {
    const row = body.split('\n').find((l) => l.startsWith('| `attest'))!;
    const found = (t: string) => invocations(t).found.filter((s) => s.launcher && s.words[0]!.w === 'attest');
    const attests = (t: string) => found(t).map((s) => s.text);
    expect(found(row).map((s, k) => accepts(sequenceOf(s), PLATFORM_SETS[k]!))).toEqual([true, true, true]);
    expect(found(row).slice(1).map((s, k) => accepts(sequenceOf(s), ([['android'], ['web', 'android']] as Platforms[])[k]!))).toEqual([true, true]);
    expect(row).toMatch(/`android`/);
    expect(attests(read('playbooks/new-component.md')).length).toBeGreaterThan(0);
    for (const step of attests(read('playbooks/new-component.md'))) expect(attests(row)).toContain(step);
    expect(files.filter((x) => x.endsWith('.md')).flatMap((f) => attestProblems(readFileSync(f, 'utf8')))).toEqual([]);
    // test input: the unslop review before polish swapped
    expect(attestProblems('`npx izzy-ds attest Button --impeccable 1.0.0 --commands harden audit polish unslop audit --p0 0 --p1 0`')).not.toEqual([]);
  });

  // Every apply reads the same way (PR #96 review P02): the developer approves the diff, the agent runs the printed line
  // exactly, and never adds --yes; SKILL.md's "Applying a plan" holds the rest.
  const APPLY = 'Wait for the developer to approve this diff, then run the printed `apply --plan <digest>` line exactly ([Applying a plan](../SKILL.md#applying-a-plan)).';
  function applyProblems(text: string): string[] {
    const sentences = text.split(/\n\s*\n/).flatMap((p) => p.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z`*])/));
    const yes = sentences.filter((x) => x.includes('--yes') && !/\b[Nn]ever (?:add|pass)\b|names `--yes`/.test(x)).map((x) => `--yes: ${x}`);
    // a step that runs the apply line says it in the shared words
    const own = sentences.filter((x) => /\b(?:run|runs)\b[^.]*(?:`next:` line|apply line|`apply --plan)/.test(x) && !/\bno apply line\b|Run no apply line|Show no apply line|There is no apply line/.test(x) && !text.includes(APPLY)).map((x) => `own wording: ${x}`);
    return [...yes, ...own];
  }
  it('says every apply in the shared words, and never tells the agent to add --yes', () => {
    expect(body).toMatch(/^## Applying a plan$/m);
    for (const rel of PLAYBOOKS) {
      expect(read(rel), rel).toContain(APPLY);
      expect(applyProblems(read(rel)), rel).toEqual([]);
    }
    // SKILL.md defines the wording itself; it never tells the agent to add --yes either
    expect(applyProblems(body).filter((x) => x.startsWith('--yes'))).toEqual([]);
  });
  it.each([
    ['an added --yes', 'If `apply` stops to ask, add `--yes` after the developer approved.'],
    ['its own apply wording', 'Show the diff, then run the `next:` line it printed.'],
  ])('fails a text with %s', (_name, text) => {
    expect(applyProblems(text)).not.toEqual([]);
  });

  it('lists every built command in the table, and the not-built line names exactly NOT_BUILT', () => {
    for (const name of builtCommands) expect(body, name).toMatch(new RegExp(`^\\| \`${name}[ \`]`, 'm'));
    const line = body.split('\n').find((l) => l.startsWith('Not built in this version:'));
    // with every command built there is no such line; with any left, it names exactly those
    if (notBuilt.length === 0) expect(line).toBeUndefined();
    else {
      expect(line).toBeDefined();
      const named = [...line!.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]!).sort();
      expect(named).toEqual(notBuilt);
    }
    // a not-built command never appears as a table row an agent would run
    for (const name of notBuilt) expect(body).not.toMatch(new RegExp(`^\\| \`${name}[ \`]`, 'm'));
  });

  it('documents every key of the proposal types in its section of reference/proposal.md', () => {
    const doc = read('reference/proposal.md');
    const sections = doc.split(/^## /m).slice(1);
    const sectionOf = (title: string) => sections.find((s) => s.startsWith(`${title}\n`) || s.startsWith(`${title} `));
    const expected: [string, readonly string[]][] = [
      ['Proposal', PROPOSAL_KEYS],
      ['ProposalCluster', CLUSTER_KEYS],
      ['ProposalMember', MEMBER_KEYS],
    ];
    for (const [title, keys] of expected) {
      const section = sectionOf(title);
      expect(section, `a "## ${title}" section`).toBeDefined();
      for (const key of keys) expect(section, `${title}.${key}`).toContain(`\`${key}\``);
    }
  });
});

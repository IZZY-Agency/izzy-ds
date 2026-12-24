// The edits the Android install makes to the project's own Gradle files (Plan 6 Task 11): the settings file (the kit's
// `includeBuild` in `pluginManagement`) and the module's build file (the plugin, the `izzyDs` block, the instrumented
// tests' Compose BOM). Each edit is made at the offsets of tokens the lexer found, only where exactly one block of the
// wanted kind is found, and every other shape is refused with the lines to add by hand. After an edit the result is read
// again: the added statements must be found where they should be, and everything outside the inserted text must be
// byte-equal to the input; otherwise the install is refused.
import path from 'node:path';
import { kotlinIdentifier, kotlinString } from '../../core/escape.js';
import { AndroidInstallError } from './install-io.js';
import { accessorOf, moduleOf, versionOf, type Catalog } from './install-catalog.js';
import { KIT_ID, unreadable } from './install-project.js';
import { blocksNamed, closeOf, conditionOf, dialectOf, GradleScriptError, lexGradle, mentions, startsStatement, statementsOf, type Block, type Dialect, type Token } from './gradle-script.js';

interface Insert {
  at: number;
  text: string;
}

const groovyString = (s: string): string => {
  if (/[\r\n]/.test(s)) throw new Error('a line break in a Groovy string');
  return `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
};
const quote = (d: Dialect, s: string): string => (d === 'kotlin' ? kotlinString(s) : groovyString(s));

const eolOf = (text: string): string => {
  const nl = text.indexOf('\n');
  return nl > 0 && text[nl - 1] === '\r' ? '\r\n' : '\n';
};
// The start of the line holding `offset`; on the first line, after a byte-order mark (which stays at byte zero).
const lineStart = (text: string, offset: number): number => {
  const at = text.lastIndexOf('\n', offset - 1) + 1;
  return at === 0 && text.charCodeAt(0) === 0xfeff ? 1 : at;
};
const startsLine = (text: string, t: Token): boolean => /^[ \t]*$/.test(text.slice(lineStart(text, t.start), t.start));
const indentOf = (text: string, offset: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];
const unitFor = (indent: string): string => (indent.includes('\t') ? '\t' : '    ');

function splice(text: string, inserts: Insert[]): string {
  let out = text;
  for (const ins of [...inserts].sort((a, b) => b.at - a.at)) out = out.slice(0, ins.at) + ins.text + out.slice(ins.at);
  return out;
}

/** The result is the input with exactly the inserted pieces added: every byte outside them is the input's. */
function equalOutside(before: string, after: string, inserts: Insert[]): boolean {
  let b = 0;
  let a = 0;
  for (const ins of [...inserts].sort((x, y) => x.at - y.at)) {
    const segment = before.slice(b, ins.at);
    if (!after.startsWith(segment, a)) return false;
    a += segment.length;
    if (!after.startsWith(ins.text, a)) return false;
    a += ins.text.length;
    b = ins.at;
  }
  return before.slice(b) === after.slice(a);
}

function relOf(tokens: Token[], text: string, k: number): string {
  return text.slice(tokens[k]!.start, tokens[k]!.end);
}

function lexOrRefuse(file: string, text: string, byHand: string): Token[] {
  try {
    return lexGradle(text, dialectOf(file));
  } catch (err) {
    if (err instanceof GradleScriptError) throw unreadable(file, err, byHand);
    throw err;
  }
}

// ---- the settings file ----------------------------------------------------------------------------------------------

const norm = (s: string): string => path.posix.normalize(s.trim()).replace(/\/+$/, '');
const namesKitDir = (t: Token): boolean => (t.value === null || t.value === undefined ? t.text.includes('.izzy-ds/android') : /(^|\/)\.izzy-ds\/android$/.test(norm(t.value)));

// A direct statement `includeBuild("<path>")` (Kotlin and Groovy) or Groovy's `includeBuild '<path>'`: its string token.
function includeBuildOf(tokens: Token[], a: number, b: number): number | null {
  if (tokens[a]!.text !== 'includeBuild') return null;
  if (tokens[a + 1]?.text === '(' && tokens[a + 2]?.kind === 'string' && tokens[a + 3]?.text === ')' && b === a + 3) return a + 2;
  if (tokens[a + 1]?.kind === 'string' && b === a + 1) return a + 1;
  return null;
}

export interface Planned {
  after: string;
  inserts: Insert[];
}

/** The settings file with the kit's includeBuild in pluginManagement, or null when it is there. */
export function planSettings(file: string, text: string, tokens: Token[], kitDirRel: string): Planned | null {
  const dialect = dialectOf(file);
  const statement = dialect === 'kotlin' ? `includeBuild(${quote(dialect, kitDirRel)})` : `includeBuild ${quote(dialect, kitDirRel)}`;
  const byHand = `add \`${statement}\` as the first line of the \`pluginManagement { }\` block at the top of ${file}.`;
  const blocks = blocksNamed(tokens, 'pluginManagement');
  const called = mentions(tokens, 'pluginManagement');
  if (called.length !== blocks.length || blocks.length > 1) {
    throw new AndroidInstallError(file, `${file}, line ${tokens[called[0] ?? 0]?.line ?? 1}: pluginManagement is not written as exactly one block (\`pluginManagement { … }\`), so izzy-ds cannot tell where its includeBuild belongs. Make this change by hand: ${byHand}`);
  }
  const block = blocks[0];
  if (block !== undefined && !block.topLevel) {
    throw new AndroidInstallError(file, `${file}, line ${tokens[block.nameAt]!.line}: pluginManagement is not a top-level block of the settings file, where Gradle reads it. Make this change by hand: ${byHand}`);
  }
  // the presence check is made on tokens: a direct statement of the one block, nothing else naming the folder
  let present: number | null = null;
  if (block !== undefined) {
    for (const [a, b] of statementsOf(tokens, block)) {
      const s = includeBuildOf(tokens, a, b);
      if (s !== null && tokens[s]!.value !== null && tokens[s]!.value !== undefined && norm(tokens[s]!.value!) === norm(kitDirRel)) present = s;
    }
  }
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind === 'string' && k !== present && namesKitDir(t)) {
      const cond = conditionOf(tokens, k);
      if (cond !== null) {
        throw new AndroidInstallError(file, `${file}, line ${t.line}: the kit's includeBuild is conditional (it runs under the \`${tokens[cond]!.text}\` of line ${tokens[cond]!.line}), so a build where the condition does not hold cannot find the kit's plugin, which the module applies. Make it unconditional: \`${statement}\` as the first line of pluginManagement, outside any if, when or loop, then run the install again.`);
      }
      throw new AndroidInstallError(file, `${file}, line ${t.line}: a string names the kit's folder (${kitDirRel}) in a form izzy-ds does not edit around. Make sure that the one line \`${statement}\` is the first line of pluginManagement, and nothing else in the file names the folder: ${byHand}`);
    }
  }
  if (present !== null) return null;

  const eol = eolOf(text);
  const inserts: Insert[] = [];
  if (block !== undefined) {
    // right after the `{`: a comment on its line stays after the new line; an empty or one-line block is opened over
    // several lines (what followed the `{` goes on the next line)
    const open = tokens[block.open]!;
    const first = tokens[block.open + 1]!;
    const nameIndent = indentOf(text, tokens[block.nameAt]!.start);
    const indent = first.line > open.line && block.close !== block.open + 1 && startsLine(text, first) ? indentOf(text, first.start) : nameIndent + unitFor(indentOf(text, open.start));
    inserts.push({ at: open.end, text: `${eol}${indent}${statement}${first.line === open.line ? `${eol}${nameIndent}` : ''}` });
  } else {
    let k = 0;
    while (k < tokens.length) {
      const t = tokens[k]!;
      const isImport = t.text === 'import' && t.kind === 'ident';
      const isFileAnnotation = t.text === '@' && tokens[k + 1]?.text === 'file';
      if (!isImport && !isFileAnnotation) break;
      k++;
      while (k < tokens.length && !startsStatement(tokens, k)) k++;
    }
    const piece = `pluginManagement {${eol}    ${statement}${eol}}${eol}`;
    if (k >= tokens.length) {
      inserts.push({ at: text.length, text: (text === '' || text.endsWith('\n') ? '' : eol) + piece });
    } else {
      // before the first statement's line, or (a comment before it on its line) right before its first token
      const t = tokens[k]!;
      inserts.push({ at: startsLine(text, t) ? lineStart(text, t.start) : t.start, text: piece });
    }
  }
  const after = splice(text, inserts);
  verify(file, text, after, inserts, (t, tk) => planSettings(file, t, tk, kitDirRel) === null, byHand);
  return { after, inserts };
}

function verify(file: string, before: string, after: string, inserts: Insert[], found: (text: string, tokens: Token[]) => boolean, byHand: string): void {
  let ok = equalOutside(before, after, inserts);
  if (ok) {
    try {
      const again = lexGradle(after, dialectOf(file));
      ok = found(after, again);
    } catch {
      ok = false;
    }
  }
  if (!ok) throw new AndroidInstallError(file, `${file}: izzy-ds could not make this edit and read the result back for certain, so it changed nothing. Make the change by hand: ${byHand}`);
}

// ---- the module's build file ----------------------------------------------------------------------------------------

export interface ModulePlan {
  kitOwnToken: number | null; // the token index of the module's own `id("agency.izzy.ds.android")` string
  namespace: string;
  planned: Planned | null;
  next: string[];
}

export interface ModuleInput {
  file: string;
  text: string;
  tokens: Token[];
  libs: Catalog | null;
  izzyDs: { tokensDir: string; renderMatrix: string; packageDir: string }; // module-relative paths
}

function onlyBlock(file: string, tokens: Token[], name: string, byHand: string, missing?: string): Block {
  const top = blocksNamed(tokens, name).filter((b) => b.topLevel);
  if (top.length === 0 && missing !== undefined) throw new AndroidInstallError(file, missing);
  if (top.length !== 1) {
    throw new AndroidInstallError(file, `${file}: found ${top.length} top-level \`${name} { }\` blocks, and izzy-ds edits a build file only where there is exactly one (a plugin applied another way, or in a block of another kind, it cannot place safely). The install is refused whole, never half: ${byHand}`);
  }
  return top[0]!;
}

/** The module's namespace: the one literal `namespace` of its one top-level `android { }` block. */
export function namespaceOf(file: string, tokens: Token[], byHand: string): { namespace: string; line: number } {
  const android = blocksNamed(tokens, 'android').filter((b) => b.topLevel);
  const write = dialectOf(file) === 'kotlin' ? 'namespace = "<your package>"' : "namespace = '<your package>'";
  const fail = (why: string) =>
    new AndroidInstallError(
      file,
      `${file}: ${why}. izzy-ds needs the module's namespace as one plain string to name the gallery's package, and does not guess it. ` +
        `If a convention plugin sets the namespace, repeat the value it sets in the module: write \`${write}\` directly in the \`android { }\` block of ${file} (add the block if there is none); Gradle takes it as the same setting, and the convention stays where it is. Or ${byHand}`,
    );
  if (android.length !== 1) throw fail(`found ${android.length} top-level \`android { }\` blocks`);
  const found: Token[] = [];
  for (const [a, b] of statementsOf(tokens, android[0]!)) {
    if (tokens[a]!.text !== 'namespace') continue;
    const value = tokens[a + 1]?.text === '=' ? tokens[a + 2] : tokens[a + 1];
    const end = tokens[a + 1]?.text === '=' ? a + 2 : a + 1;
    if (value?.kind === 'string' && b === end) found.push(value);
    else throw fail(`line ${tokens[a]!.line}: the namespace is not one plain string`);
  }
  if (found.length !== 1) throw fail(`found ${found.length} \`namespace\` statements in the android block`);
  const t = found[0]!;
  if (t.value === null || t.value === undefined) throw fail(`line ${t.line}: the namespace holds a template`);
  const segments = t.value.split('.');
  if (!segments.every((s) => /^[A-Za-z][A-Za-z0-9_]*$/.test(s))) throw fail(`line ${t.line}: ${JSON.stringify(t.value)} is not a package name`);
  for (const s of segments) {
    try {
      kotlinIdentifier(s);
    } catch {
      throw fail(`line ${t.line}: ${JSON.stringify(t.value)} is not a package name`);
    }
  }
  return { namespace: t.value, line: t.line };
}

const exactKit = (tokens: Token[], a: number, b: number): number | null => {
  if (tokens[a]!.text !== 'id') return null;
  if (tokens[a + 1]?.text === '(' && tokens[a + 2]?.kind === 'string' && tokens[a + 2]!.value === KIT_ID && tokens[a + 3]?.text === ')' && b === a + 3) return a + 2;
  if (tokens[a + 1]?.kind === 'string' && tokens[a + 1]!.value === KIT_ID && b === a + 1) return a + 1;
  return null;
};

export interface Bom {
  x: string; // the source text of the BOM expression
  block: Block;
  line: number;
  coords: { module: string; version: string | null } | null; // null: izzy-ds cannot read which BOM it is
}

const COMPOSE_BOM = 'androidx.compose:compose-bom';

// The coordinates of a platform(...) argument: a literal `group:name[:version]`, or a library of the readable libs catalog.
export function coordsOf(x: Token[], libs: Catalog | null): Bom['coords'] {
  if (x.length === 1 && x[0]!.kind === 'string') {
    const v = x[0]!.value;
    if (v === null || v === undefined) return null;
    const parts = v.split(':');
    return parts.length < 2 ? null : { module: parts.slice(0, 2).join(':'), version: parts[2] ?? null };
  }
  if (libs === null || x[0]?.text !== 'libs' || x.some((t, i) => (i % 2 === 0 ? t.kind !== 'ident' : t.text !== '.'))) return null;
  const accessor = x.filter((_, i) => i % 2 === 0).slice(1).map((t) => t.text).join('.');
  const entry = [...(libs.tables.libraries?.entries() ?? [])].find(([key]) => accessorOf(key) === accessor);
  const module = entry === undefined ? null : moduleOf(entry[1]);
  return entry === undefined || module === null ? null : { module, version: versionOf(libs, entry[1]).text };
}

// The Compose BOMs of the implementation dependencies (the app's), and every platform(...) of the instrumented tests'
// that is a Compose BOM or can't be read (it might be one).
export function composeBoms(input: Pick<ModuleInput, 'tokens' | 'text' | 'libs'>): { boms: Bom[]; tests: Bom[] } {
  const { tokens, text, libs } = input;
  const boms: Bom[] = [];
  const tests: Bom[] = [];
  for (const block of blocksNamed(tokens, 'dependencies').filter((b) => b.topLevel)) {
    for (const [a, b] of statementsOf(tokens, block)) {
      const name = tokens[a]!.text;
      if (name !== 'implementation' && name !== 'androidTestImplementation') continue;
      const p = tokens[a + 1]?.text === '(' ? a + 2 : a + 1;
      if (tokens[p]?.text !== 'platform' || tokens[p + 1]?.text !== '(') continue;
      const close = closeOf(tokens, p + 1);
      if (close > b) continue;
      const x = tokens.slice(p + 2, close);
      if (x.length === 0) continue;
      const bom: Bom = { x: text.slice(x[0]!.start, x.at(-1)!.end), block, line: tokens[a]!.line, coords: coordsOf(x, libs) };
      if (name === 'androidTestImplementation') {
        if (bom.coords === null || bom.coords.module === COMPOSE_BOM) tests.push(bom);
      } else if (bom.coords?.module === COMPOSE_BOM && !boms.some((m) => m.x.replace(/\s+/g, '') === bom.x.replace(/\s+/g, ''))) boms.push(bom);
    }
  }
  return { boms, tests };
}

const sameBom = (a: Bom, b: Bom): boolean =>
  a.x.replace(/\s+/g, '') === b.x.replace(/\s+/g, '') || (a.coords !== null && b.coords !== null && a.coords.version !== null && a.coords.module === b.coords.module && a.coords.version === b.coords.version);
const coordsText = (b: Bom): string => (b.coords === null ? 'izzy-ds cannot read which BOM it is' : `${b.coords.module}${b.coords.version === null ? ', its version unread' : `:${b.coords.version}`}`);

// A previewPackages statement that sets no package, its tokens joined: `.set(emptyList())`, `.set(listOf<String>())`,
// `= mutableListOf()`, Groovy's `.set([])`, `.empty()`.
const EMPTY_LIST = /^previewPackages(?:\.set\((?:(?:emptyList|listOf|mutableListOf|arrayListOf)(?:<[A-Za-z.?]+>)?\(\)|\[\])\)|=(?:(?:emptyList|listOf|mutableListOf|arrayListOf)(?:<[A-Za-z.?]+>)?\(\)|\[\])|\.empty\(\))$/;

// The four settings of the izzyDs block, as the install writes them.
function izzySettings(d: Dialect, paths: ModuleInput['izzyDs'], namespace: string): { name: string; line: string; path: boolean }[] {
  const q = (s: string) => quote(d, s);
  return [
    { name: 'tokensDir', line: `tokensDir.set(layout.projectDirectory.dir(${q(paths.tokensDir)}))`, path: true },
    { name: 'renderMatrix', line: `renderMatrix.set(layout.projectDirectory.file(${q(paths.renderMatrix)}))`, path: true },
    { name: 'previewPackages', line: d === 'kotlin' ? `previewPackages.set(listOf(${q(namespace)}))` : `previewPackages.set([${q(namespace)}])`, path: false },
    { name: 'packageDir', line: `packageDir.set(layout.projectDirectory.dir(${q(paths.packageDir)}))`, path: true },
  ];
}

function izzyBlock(d: Dialect, eol: string, paths: ModuleInput['izzyDs'], namespace: string): string {
  return ['izzyDs {', ...izzySettings(d, paths, namespace).map((s) => `    ${s.line}`), '}'].join(eol) + eol;
}

/**
 * An installed izzyDs block, read on a later run (never edited: it is the developer's): a setting the kit needs that
 * is missing, or a path that is not the one the install writes now, is a `next` line with the exact line to write.
 */
function izzyBlockNext(input: ModuleInput, block: Block, namespace: string): string[] {
  const { file, text, tokens } = input;
  const d = dialectOf(file);
  const next: string[] = [];
  const statements = statementsOf(tokens, block);
  for (const want of izzySettings(d, input.izzyDs, namespace)) {
    const found = statements.filter(([a]) => tokens[a]!.text === want.name);
    if (found.length === 0) {
      next.push(`${file}, line ${tokens[block.nameAt]!.line}: the izzyDs block does not set ${want.name}, which the kit needs. izzy-ds never edits that block: add the line \`${want.line}\` to it.`);
      continue;
    }
    if (!want.path) {
      // previewPackages: a list the developer filled is theirs; one that is provably empty, the kit rejects
      for (const [a, b] of found) {
        const written = tokens.slice(a, b + 1).map((t) => t.text).join('');
        if (EMPTY_LIST.test(written)) next.push(`${file}, line ${tokens[a]!.line}: izzyDs.${want.name} is empty (\`${text.slice(tokens[a]!.start, tokens[b]!.end)}\`), and the kit needs the packages whose previews it renders: it stops the build on an empty list. izzy-ds never edits the izzyDs block: write \`${want.line}\` there (or the packages of your previews).`);
      }
      continue;
    }
    const key = lexGradle(want.line, d).map((t) => t.text).join(' ');
    for (const [a, b] of found) {
      if (tokens.slice(a, b + 1).map((t) => t.text).join(' ') === key) continue;
      next.push(`${file}, line ${tokens[a]!.line}: izzyDs.${want.name} is \`${text.slice(tokens[a]!.start, tokens[b]!.end)}\`, not the path the install writes now. izzy-ds never edits the izzyDs block: if the kit should read the path the config gives, write \`${want.line}\` there.`);
    }
  }
  return next;
}

/** The module's build file with the plugin, the izzyDs block and the instrumented tests' BOM, or null when all are there. */
export function planModule(input: ModuleInput): ModulePlan {
  const { file, text, tokens } = input;
  const dialect = dialectOf(file);
  const pluginLine = dialect === 'kotlin' ? `id("${KIT_ID}")` : `id '${KIT_ID}'`;
  const byHand = `in ${file}, add \`${pluginLine}\` to the \`plugins { }\` block, add an \`izzyDs { }\` block (tokensDir, renderMatrix, previewPackages, packageDir; see the kit's guide), and add \`androidTestImplementation(platform(<your Compose BOM>))\` to \`dependencies { }\`.`;
  const { namespace } = namespaceOf(file, tokens, byHand);
  const block = `plugins {\n    ${pluginLine}\n}`;
  const plugins = onlyBlock(
    file,
    tokens,
    'plugins',
    byHand,
    `${file} has no top-level \`plugins { }\` block (its plugins are applied another way, such as apply(plugin = …)), and izzy-ds adds the kit's plugin only to one. Add this block at the top of ${file} (after a buildscript block, if there is one, and before every other statement), then run the install again:\n\n${block}\n\nThe install is refused whole, never half.`,
  );
  const eol = eolOf(text);
  const inserts: Insert[] = [];
  const next: string[] = [];

  // 1. the plugin
  let own: number | null = null;
  for (const [a, b] of statementsOf(tokens, plugins)) {
    const s = exactKit(tokens, a, b);
    if (s !== null) own = s;
  }
  if (own === null) {
    inserts.push(beforeClose(text, tokens, plugins, pluginLine, eol));
  }

  // 2. izzyDs
  const izzyMentions = mentions(tokens, 'izzyDs');
  const izzyBlocks = blocksNamed(tokens, 'izzyDs');
  if (izzyMentions.length > 0 && !(izzyMentions.length === 1 && izzyBlocks.length === 1 && izzyBlocks[0]!.topLevel)) {
    throw new AndroidInstallError(file, `${file}, line ${tokens[izzyMentions[0]!]!.line}: izzyDs is written other than as one top-level \`izzyDs { }\` block, and izzy-ds will not add a second configuration next to it. Make it one block (tokensDir, renderMatrix, previewPackages, packageDir) or remove it, and run the install again.`);
  }
  if (izzyMentions.length === 0) {
    inserts.push({ at: text.length, text: `${text.endsWith('\n') ? '' : eol}${eol}${izzyBlock(dialect, eol, input.izzyDs, namespace)}` });
  } else {
    next.push(...izzyBlockNext(input, izzyBlocks[0]!, namespace));
  }

  // 3. the instrumented tests' BOM
  const { boms, tests } = composeBoms(input);
  if (boms.length > 1) {
    throw new AndroidInstallError(file, `${file}: found ${boms.length} different Compose BOMs in the implementation dependencies (${boms.map((b) => b.x).join(', ')}), and izzy-ds will not pick one. Keep one BOM, or add \`androidTestImplementation(platform(<the one the app uses>))\` by hand.`);
  }
  const others = boms.length === 1 ? tests.filter((t) => !sameBom(t, boms[0]!)) : tests;
  if (tests.length > 0) {
    // a test BOM is there: the same one is enough; another one, or one izzy-ds can't read, is the developer's to settle
    if (boms.length === 1) {
      for (const t of others) {
        next.push(`${file}, line ${t.line}: \`androidTestImplementation(platform(${t.x}))\` is already there (${coordsText(t)}), not the app's Compose BOM (${coordsText(boms[0]!)}): izzy-ds left it as it is and added none. Check that the instrumented tests use the Compose BOM the app uses.`);
      }
    }
  } else if (boms.length === 0) {
    next.push(`${file}: izzy-ds found no Compose BOM in the implementation dependencies, so it did not add \`androidTestImplementation(platform(<the app's Compose BOM>))\`. Add it to the dependencies block: without it an emulator run fails with the kit's message naming it.`);
  } else {
    const bom = boms[0]!;
    {
      const line = dialect === 'kotlin' ? `androidTestImplementation(platform(${bom.x}))` : `androidTestImplementation platform(${bom.x})`;
      inserts.push(beforeClose(text, tokens, bom.block, line, eol));
    }
  }

  const ownBefore = own;
  if (inserts.length === 0) return { kitOwnToken: ownBefore, namespace, planned: null, next };
  const after = splice(text, inserts);
  verify(file, text, after, inserts, (t, tk) => {
    const again = planModule({ ...input, text: t, tokens: tk });
    return again.planned === null && again.kitOwnToken !== null;
  }, byHand);
  return { kitOwnToken: ownBefore, namespace, planned: { after, inserts }, next };
}

// A line added as the last statement of a block: before the line of its `}`, or (a `}` that does not start its line, a
// one-line block) right before the `}`, which then goes on a line of its own.
function beforeClose(text: string, tokens: Token[], block: Block, line: string, eol: string): Insert {
  const close = tokens[block.close]!;
  const indent = blockIndent(text, tokens, block);
  if (startsLine(text, close)) return { at: lineStart(text, close.start), text: `${indent}${line}${eol}` };
  return { at: close.start, text: `${eol}${indent}${line}${eol}${indentOf(text, close.start)}` };
}

function blockIndent(text: string, tokens: Token[], block: Block): string {
  const last = statementsOf(tokens, block).at(-1);
  if (last !== undefined && startsLine(text, tokens[last[0]]!)) return indentOf(text, tokens[last[0]]!.start);
  const closeIndent = indentOf(text, tokens[block.close]!.start);
  return closeIndent + unitFor(closeIndent);
}

export { lexOrRefuse, relOf };

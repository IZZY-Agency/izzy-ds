// The edits the Android install makes to the project's own Gradle files (Plan 6 Task 11): the settings file (the kit's
// `includeBuild` in `pluginManagement`) and the module's build file (the plugin, the `izzyDs` block, the instrumented
// tests' Compose BOM). Each edit is made at the offsets of tokens the lexer found, only where exactly one block of the
// wanted kind is found, and every other shape is refused with the lines to add by hand. After an edit the result is read
// again: the added statements must be found where they should be, and everything outside the inserted text must be
// byte-equal to the input; otherwise the install is refused.
import path from 'node:path';
import { kotlinIdentifier, kotlinString } from '../../core/escape.js';
import { AndroidInstallError } from './install-io.js';
import { accessorOf, moduleOf, type Catalog } from './install-catalog.js';
import { KIT_ID, unreadable } from './install-project.js';
import { blocksNamed, closeOf, dialectOf, GradleScriptError, lexGradle, mentions, startsStatement, statementsOf, type Block, type Dialect, type Token } from './gradle-script.js';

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
const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;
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
      throw new AndroidInstallError(file, `${file}, line ${t.line}: a string names the kit's folder (${kitDirRel}) in a form izzy-ds does not edit around. Make sure that the one line \`${statement}\` is the first line of pluginManagement, and nothing else in the file names the folder: ${byHand}`);
    }
  }
  if (present !== null) return null;

  const eol = eolOf(text);
  const inserts: Insert[] = [];
  if (block !== undefined) {
    const open = tokens[block.open]!;
    const after = tokens[block.open + 1]!;
    const nl = text.indexOf('\n', open.end);
    if (nl < 0 || after.line <= open.line || text.slice(open.end, nl).includes('/*')) {
      throw new AndroidInstallError(file, `${file}, line ${open.line}: the pluginManagement block does not end its first line with \`{\`, so izzy-ds cannot add a line to it safely. Make this change by hand: ${byHand}`);
    }
    const first = tokens[block.open + 1]!;
    const indent = first.line > open.line && block.close !== block.open + 1 && startsLine(text, first) ? indentOf(text, first.start) : indentOf(text, tokens[block.nameAt]!.start) + unitFor(indentOf(text, open.start));
    inserts.push({ at: nl + 1, text: `${indent}${statement}${eol}` });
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
      const t = tokens[k]!;
      if (!startsLine(text, t)) throw new AndroidInstallError(file, `${file}, line ${t.line}: the first statement does not start its line, so izzy-ds cannot put a pluginManagement block before it. Make this change by hand: add a \`pluginManagement { }\` block holding \`${statement}\` at the top of ${file}.`);
      inserts.push({ at: lineStart(text, t.start), text: piece });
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

function onlyBlock(file: string, tokens: Token[], name: string, byHand: string): Block {
  const top = blocksNamed(tokens, name).filter((b) => b.topLevel);
  if (top.length !== 1) {
    throw new AndroidInstallError(file, `${file}: found ${top.length} top-level \`${name} { }\` blocks, and izzy-ds edits a build file only where there is exactly one (a plugin applied another way, or in a block of another kind, it cannot place safely). The install is refused whole, never half: ${byHand}`);
  }
  return top[0]!;
}

/** The module's namespace: the one literal `namespace` of its one top-level `android { }` block. */
export function namespaceOf(file: string, tokens: Token[], byHand: string): { namespace: string; line: number } {
  const android = blocksNamed(tokens, 'android').filter((b) => b.topLevel);
  const fail = (why: string) =>
    new AndroidInstallError(file, `${file}: ${why}. izzy-ds needs the module's namespace as one plain string to name the gallery's package, and does not guess it. Write \`namespace = "<your package>"\` directly in the \`android { }\` block of ${file}, or ${byHand}`);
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

interface Bom {
  x: string; // the source text of the BOM expression
  block: Block;
}

function composeBoms(input: ModuleInput): { boms: Bom[]; present: Set<string> } {
  const { tokens, text, libs } = input;
  const boms: Bom[] = [];
  const present = new Set<string>();
  const isCompose = (x: Token[]): boolean => {
    if (x.length === 1 && x[0]!.kind === 'string') return x[0]!.value?.startsWith('androidx.compose:compose-bom') ?? false;
    if (libs === null || x[0]?.text !== 'libs' || x.some((t, i) => (i % 2 === 0 ? t.kind !== 'ident' : t.text !== '.'))) return false;
    const accessor = x.filter((_, i) => i % 2 === 0).slice(1).map((t) => t.text).join('.');
    const entry = [...(libs.tables.libraries?.entries() ?? [])].find(([key]) => accessorOf(key) === accessor);
    return entry !== undefined && moduleOf(entry[1]) === 'androidx.compose:compose-bom';
  };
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
      const source = text.slice(x[0]!.start, x.at(-1)!.end);
      const key = x.map((t) => t.text).join(' ');
      if (name === 'androidTestImplementation') present.add(key);
      else if (isCompose(x) && !boms.some((m) => m.x.replace(/\s+/g, '') === source.replace(/\s+/g, ''))) boms.push({ x: source, block });
    }
  }
  return { boms, present };
}

function izzyBlock(d: Dialect, eol: string, paths: ModuleInput['izzyDs'], namespace: string): string {
  const q = (s: string) => quote(d, s);
  const lines =
    d === 'kotlin'
      ? [
          'izzyDs {',
          `    tokensDir.set(layout.projectDirectory.dir(${q(paths.tokensDir)}))`,
          `    renderMatrix.set(layout.projectDirectory.file(${q(paths.renderMatrix)}))`,
          `    previewPackages.set(listOf(${q(namespace)}))`,
          `    packageDir.set(layout.projectDirectory.dir(${q(paths.packageDir)}))`,
          '}',
        ]
      : [
          'izzyDs {',
          `    tokensDir.set(layout.projectDirectory.dir(${q(paths.tokensDir)}))`,
          `    renderMatrix.set(layout.projectDirectory.file(${q(paths.renderMatrix)}))`,
          `    previewPackages.set([${q(namespace)}])`,
          `    packageDir.set(layout.projectDirectory.dir(${q(paths.packageDir)}))`,
          '}',
        ];
  return lines.join(eol) + eol;
}

/** The module's build file with the plugin, the izzyDs block and the instrumented tests' BOM, or null when all are there. */
export function planModule(input: ModuleInput): ModulePlan {
  const { file, text, tokens } = input;
  const dialect = dialectOf(file);
  const pluginLine = dialect === 'kotlin' ? `id("${KIT_ID}")` : `id '${KIT_ID}'`;
  const byHand = `in ${file}, add \`${pluginLine}\` to the \`plugins { }\` block, add an \`izzyDs { }\` block (tokensDir, renderMatrix, previewPackages, packageDir; see the kit's guide), and add \`androidTestImplementation(platform(<your Compose BOM>))\` to \`dependencies { }\`.`;
  const { namespace } = namespaceOf(file, tokens, byHand);
  const plugins = onlyBlock(file, tokens, 'plugins', byHand);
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
    const close = tokens[plugins.close]!;
    if (!startsLine(text, close)) throw new AndroidInstallError(file, `${file}, line ${close.line}: the closing brace of the plugins block is not on a line of its own, so izzy-ds cannot add a line before it safely. The install is refused whole, never half: ${byHand}`);
    inserts.push({ at: lineStart(text, close.start), text: `${blockIndent(text, tokens, plugins)}${pluginLine}${eol}` });
  }

  // 2. izzyDs
  const izzyMentions = mentions(tokens, 'izzyDs');
  const izzyBlocks = blocksNamed(tokens, 'izzyDs');
  if (izzyMentions.length > 0 && !(izzyMentions.length === 1 && izzyBlocks.length === 1 && izzyBlocks[0]!.topLevel)) {
    throw new AndroidInstallError(file, `${file}, line ${tokens[izzyMentions[0]!]!.line}: izzyDs is written other than as one top-level \`izzyDs { }\` block, and izzy-ds will not add a second configuration next to it. Make it one block (tokensDir, renderMatrix, previewPackages, packageDir) or remove it, and run the install again.`);
  }
  if (izzyMentions.length === 0) {
    inserts.push({ at: text.length, text: `${text.endsWith('\n') ? '' : eol}${eol}${izzyBlock(dialect, eol, input.izzyDs, namespace)}` });
  }

  // 3. the instrumented tests' BOM
  const { boms, present } = composeBoms(input);
  if (boms.length > 1) {
    throw new AndroidInstallError(file, `${file}: found ${boms.length} different Compose BOMs in the implementation dependencies (${boms.map((b) => b.x).join(', ')}), and izzy-ds will not pick one. Keep one BOM, or add \`androidTestImplementation(platform(<the one the app uses>))\` by hand.`);
  }
  if (boms.length === 0) {
    next.push(`${file}: izzy-ds found no Compose BOM in the implementation dependencies, so it did not add \`androidTestImplementation(platform(<the app's Compose BOM>))\`. Add it to the dependencies block: without it an emulator run fails with the kit's message naming it.`);
  } else {
    const bom = boms[0]!;
    if (!present.has(tokensKey(dialect, bom.x))) {
      const close = tokens[bom.block.close]!;
      if (!startsLine(text, close)) throw new AndroidInstallError(file, `${file}, line ${close.line}: the closing brace of the dependencies block is not on a line of its own, so izzy-ds cannot add a line before it safely. The install is refused whole, never half: ${byHand}`);
      const line = dialect === 'kotlin' ? `androidTestImplementation(platform(${bom.x}))` : `androidTestImplementation platform(${bom.x})`;
      inserts.push({ at: lineStart(text, close.start), text: `${blockIndent(text, tokens, bom.block)}${line}${eol}` });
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

// The token key of an expression's source text, as composeBoms keys the instrumented tests' platform(...) statements.
function tokensKey(dialect: Dialect, source: string): string {
  return lexGradle(source, dialect).map((t) => t.text).join(' ');
}

function blockIndent(text: string, tokens: Token[], block: Block): string {
  const last = statementsOf(tokens, block).at(-1);
  if (last !== undefined && startsLine(text, tokens[last[0]]!)) return indentOf(text, tokens[last[0]]!.start);
  const closeIndent = indentOf(text, tokens[block.close]!.start);
  return closeIndent + unitFor(closeIndent);
}

export { lexOrRefuse, relOf };

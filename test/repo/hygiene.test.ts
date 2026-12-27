// test/repo/hygiene.test.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

// Every workflow file, parsed: the pin and checkout rules hold for each one, not only ci.yml.
const WORKFLOW_DIR = '.github/workflows';
const workflows = readdirSync(WORKFLOW_DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort()
  .map((f) => {
    const raw = readFileSync(`${WORKFLOW_DIR}/${f}`, 'utf8');
    const wf = parse(raw);
    return { file: f, raw, wf, jobs: Object.values<any>(wf.jobs ?? {}) };
  });
const ci = workflows.find((w) => w.file === 'ci.yml')!;
const isLocal = (u: string) => u.startsWith('./');
const usesOf = (wf: unknown) =>
  (JSON.stringify(wf).match(/"uses":"[^"]+"/g) ?? []).map((u) => u.slice(8, -1)).filter((u) => !isLocal(u));

// Files allowed to import a node:fs write API. One entry per line: the path, then `// <reason>`.
const WRITE_ALLOWLIST = [
  'src/core/safe-fs.ts', // the contained, atomic writer every repo write goes through (spec §9.6)
  'src/lifecycle/user-dir.ts', // the per-user izzy-ds folder outside every repo: mkdir of its parent, one level at a time on the path the ownership check resolved, and rmdir of a level this run made, while empty and still the one it made, when the check after making it fails (Task 3, round 15), mkdir/chmod 0700 of the state folder, mkdir/rmdir of its lock folders (the record locks and the per-repo apply lock), rename of a lock folder (into place with its owner inside, away to release it, and a dead takeover lock to a name made from its owner, issue #300) and of a record file from its lock folder into place, unlink of a symlink planted at a lock temp name (never followed), and chmod 0600 of a record file it has just written inside that folder, never a file anywhere else (Plan 3 Tasks 2-3); and in a checkout's .izzy-ds, the checkout claim .izzy-ds/apply.lock alone (Codex review A1-2): mkdir of a missing .izzy-ds through safe-fs, the same lock primitive for the claim and its takeover lock (mkdir, chmod 0755 and rmdir of their folders, the owner record written through safe-fs and chmod 0644, rename into place and away, unlink of a symlink planted at a claim temp name), and, as root, lchown of the .izzy-ds it made, the claim folder and its owner record to the owner of the folder that holds them, never through a link
  'src/lifecycle/plan/apply.ts', // removes .izzy-ds/staging/<hex> folders, <hex> a plan digest's 64 hex only (rm, recursive) after resolveInside, once no folder on that path is a symlink, and rmdirs an empty folder its plan created (on rollback, only one whose recorded identity it still is), the empty temp folder mkdirSafe made for one under the name the apply derives (tempNameFor, never a pattern), and an empty .izzy-ds/staging, never one reached through a symlink; a staging folder marked kept (a rollback's conflicts) stays; every backup, write, restore and file delete goes through safe-fs, its temp files swept by their derived names only, in .izzy-ds too; known limits: a team file holding exactly the bytes the apply wrote, at a path the apply created, is taken for the apply's; with no birth time a team folder that took a placed folder's inode is taken for it; and where inodes are reused, a folder that was there when the apply began, removed and made again with its old inode, is taken for the original; and, as root finishing its own transaction, lchowns a file or folder it has just written or restored to the owner of the folder that holds it, never through a link; and chmods, only when they are its own and their mode differs, the folders under .izzy-ds that hold the journal and owner.json to 0755 (the journal, owner.json and every staging copy and restore get their mode on the temp file, before the rename, through safe-fs) (Plan 3 Task 3)
  'src/lifecycle/home/git.ts', // the scratch bare repository of a home fetch, outside every repo: mkdtemp under os.tmpdir(), then rm (recursive) of that folder in finally; nothing it fetched is written anywhere else (Plan 3 Task 9)
  'src/adapters/android/tools.ts', // creates the per-user tools cache dir of izzy-ds tools fetch android (outside the repo); the JARs are written with writeFileSafe(cacheDir, …)
  'src/adapters/ios/rendered/result-bundle.ts', // xcodebuild result bundle is a directory, which safe-fs cannot remove: mkdtemp under os.tmpdir(), removed in finally
];
// Files whose dynamic import() may take a computed specifier. One entry per line: the path, then `// <reason>`. It
// waives only that rule: every other rule of the scan still applies to the file.
const LOADER_ALLOWLIST: string[] = [
  'src/adapters/web/tools.ts', // loads the project's own tool packages by resolved path
];
// Files that may take the named import `registerHooks` from node:module, and nothing else from it beyond MODULE_OK.
// One entry per line: the path, then `// <reason>`. It waives only that rule.
const MODULE_HOOKS_ALLOWLIST: string[] = [
  'src/adapters/web/tool-guard.ts', // the trust-boundary hook: while a project tool loads, only untracked node_modules code inside the repo may load (PR #13 ruling)
];
// Every node:fs API that creates, changes or removes something, and `open`: a FileHandle or fd can write, and reads
// outside safe-fs use readFile, readdir, lstat, stat, realpath and existsSync, never open.
const WRITE_BASE = ['writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename', 'mkdir', 'rm', 'unlink',
  'cp', 'rmdir', 'mkdtemp', 'symlink', 'link', 'truncate', 'chmod', 'chown', 'utimes', 'write', 'open', 'writev',
  'lchown', 'lutimes', 'lchmod', 'fchmod', 'fchown', 'futimes', 'ftruncate'];
const WRITE_APIS = [...WRITE_BASE.flatMap((n) => [n, `${n}Sync`]), 'WriteStream'];
const isWrite = (name: string) => WRITE_APIS.includes(name);
// The only fs members code outside WRITE_ALLOWLIST may take: a named import, a destructured key or `<fs>.<name>`.
// Anything else fails, writes or not (`fs.valueOf()`, `mkdtempDisposable`, a write API added in a later Node).
// `realpathSync.native` is a member of realpathSync. WRITE_APIS only words the failure.
const READ_APIS = ['readFile', 'readFileSync', 'readdir', 'readdirSync', 'stat', 'statSync', 'lstat', 'lstatSync',
  'realpath', 'realpathSync', 'existsSync', 'access', 'accessSync', 'opendir', 'opendirSync', 'createReadStream',
  'constants', 'promises', 'Dirent', 'Stats'];
// The READ_APIS that are functions, and how their calls are checked: no spread argument, and the second argument, the
// options, may only be absent, null, undefined, an encoding or an object literal without these keys. access* take a
// mode and existsSync nothing; the callback forms may take, in place of the options, an inline function or a name the
// file declares once as a function (a function declaration, or a `const` holding an arrow or function expression).
const READ_FUNCS = READ_APIS.filter((n) => !['constants', 'promises', 'Dirent', 'Stats'].includes(n));
const NO_OPTIONS = ['access', 'accessSync', 'existsSync'];
const CALLBACK_APIS = ['readFile', 'readdir', 'stat', 'lstat', 'realpath', 'opendir'];
const WRITE_OPTIONS = ['flag', 'flags', 'mode', 'fs'];
const notRead = (name: string) => `\`${name}\` from node:fs isn't in READ_APIS${isWrite(name) ? ': it writes' : ''}`;
// The write scan. Threat model: it guards against accidental or careless writes by contributors, AI agents included:
// code that reaches a write API by an ordinary or semi-ordinary route. What it covers: the fs modules, and the routes
// listed below around them (loaders, node:module, process and its writing or loading members, the global object,
// code-running modules, node:v8). Other built-ins are not scanned. It is not a sandbox against deliberately
// obfuscated code (prototype-chain tricks, `eval` built from strings, `Function.prototype` gymnastics); review is the
// control for that. Within that model it works by whitelist: what it can't prove read-only fails. It reads the syntax
// tree (rolldown's oxc parser, ESTree output), so comments, strings and template literals can neither hide an fs use
// nor fake one. `(x)`, `x?.y` and the TypeScript wrappers (`as`, `!`, `satisfies`, `<T>x`) are seen through.
// - fs bindings are the namespace and default imports of an fs module, its named imports `promises` and `default`,
//   `import x = require(<fs>)`, a declared load of one (`require`, `getBuiltinModule`, `createRequire(…)(…)` or a
//   createRequire result), and `promises`, `default` or `...rest` destructured from any of those;
// - a named import, a destructured key and `<binding>.<name>` must be in READ_APIS; a read function may only be called
//   directly (realpath and realpathSync also as `.native(…)`), without spread arguments, with options that are absent,
//   null, undefined, an encoding, or an object literal without flag, flags, mode, fs or spread (or, for the callback
//   forms, a function);
// - an fs binding, load or `<binding>.promises`/`.default` may appear only as `<value>.<READ_APIS name>` or as a
//   declaration's value (a load, or a destructuring judged like named imports). Anywhere else (an argument, an
//   assignment, a computed member, a spread, `Reflect.*`, a return) it can't be followed, so it fails;
// - nothing that holds fs, a loader or a function taken from fs is exported, and nothing is re-exported from fs;
// - any dynamic `import()` of an fs module fails, whatever it reads: static imports are the house style;
// - loaders: `require`, `getBuiltinModule` (also imported from node:process under any name) and createRequire's results
//   may appear only as the callee of a call whose specifier is a literal, a createRequire result also as a
//   declaration's value, and createRequire itself only as a callee. A dynamic `import()` needs a literal specifier too
//   (LOADER_ALLOWLIST waives that one rule per file). Any use of a member named `require` or `_load` fails, and
//   node:module gives only createRequire, isBuiltin and builtinModules;
// - `process` (an import of node:process, or `P.default` on a namespace import) may appear only as
//   `process.<identifier>`, never `.binding`, `._linkedBinding`, `.dlopen`, `.mainModule` or `.report`; `globalThis` and `global`
//   only as `<global>.<identifier>`, never `.process`, `.eval` or `.Function`;
// - code as data fails: a `data:` or `blob:` specifier, `eval`, `Function`, vm, worker_threads and node:sqlite; so does
//   node:v8 (writeHeapSnapshot) and `process.report` (writeReport), which write files themselves.
//   child_process isn't scanned: spawning belongs to Plan 2's runner and Plan 3's run allowlist;
// - fs, process, require, global and globalThis are reserved: the scan matches them by name, not scope, so src/ may
//   not declare them as locals, parameters or other names (fs only as an fs module, process only from node:process);
// - source the parser refuses fails: it can't be checked.
const FS_MODULES = ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'];
const MODULE_MODULES = ['module', 'node:module'];
const PROCESS_MODULES = ['process', 'node:process'];
// What code may take from node:module, and the process members that load native code or modules.
const MODULE_OK = ['createRequire', 'isBuiltin', 'builtinModules'];
const MODULE_REEXPORTS = ['isBuiltin', 'builtinModules']; // createRequire stays in the file that uses it
const PROCESS_DENY = ['binding', '_linkedBinding', 'dlopen', 'mainModule', 'report']; // report.writeReport() writes a file
// Built-ins outside fs that write files themselves (v8.writeHeapSnapshot); no plan uses them.
const WRITING_MODULES = ['v8', 'node:v8'];
// Modules that run code the scan can't see. child_process isn't scanned: spawning belongs to Plan 2's runner and
// Plan 3's run allowlist.
const CODE_MODULES = ['vm', 'node:vm', 'worker_threads', 'node:worker_threads', 'node:sqlite'];
const isDataUrl = (spec: string) => /^(?:data|blob):/i.test(spec);
const CODE_GLOBALS = ['eval', 'Function'];
const MEMBER_LOADERS = ['require', '_load']; // `module.require(…)`, `new Module().require(…)`, `Module._load(…)`
const FS_HOLDERS = ['promises', 'default']; // members that hold an fs module themselves
const fsMemberOk = (name: string) => READ_APIS.includes(name) || FS_HOLDERS.includes(name);
type Lang = 'js' | 'jsx' | 'ts' | 'tsx';
type Node = { type: string; [key: string]: any };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
// Keys and declarations that hold only TypeScript types: `typeof fs` there is never a value use.
const TYPE_KEYS = ['typeAnnotation', 'typeArguments', 'typeParameters', 'returnType', 'superTypeArguments', 'implements'];
const TYPE_DECLS = ['TSInterfaceDeclaration', 'TSTypeAliasDeclaration'];
// `<parent type>:<key>` places where an Identifier is a name, not a value reference.
const NAMES = ['ImportSpecifier:imported', 'ImportSpecifier:local', 'ImportDefaultSpecifier:local',
  'ImportNamespaceSpecifier:local', 'ExportSpecifier:exported', 'ExportAllDeclaration:exported', 'LabeledStatement:label',
  'BreakStatement:label', 'ContinueStatement:label', 'MetaProperty:meta', 'MetaProperty:property',
  'FunctionDeclaration:id', 'FunctionExpression:id', 'ClassDeclaration:id', 'ClassExpression:id',
  'TSImportEqualsDeclaration:id', 'TSEnumMember:id', 'TSModuleDeclaration:id'];
// Steps from a pattern target up to the declaration it belongs to.
const PATTERN_STEPS = ['ObjectPattern:properties', 'ArrayPattern:elements', 'Property:value', 'RestElement:argument',
  'AssignmentPattern:left', 'TSParameterProperty:parameter'];
// `<parent type>:<key>` places where an Identifier declares a name (besides the pattern targets above).
const DECLARATION_NAMES = ['ImportSpecifier:local', 'ImportDefaultSpecifier:local', 'ImportNamespaceSpecifier:local',
  'FunctionDeclaration:id', 'FunctionExpression:id', 'ClassDeclaration:id', 'ClassExpression:id',
  'TSImportEqualsDeclaration:id', 'TSModuleDeclaration:id', 'TSEnumDeclaration:id'];
// Names the scan matches by name, not scope, so src/ may not declare them: a local `process` or a parameter `fs` would
// be judged as the real one. `fs` may still be declared as an fs module, and `process` as an import of node:process.
const RESERVED = ['fs', 'process', 'require', 'global', 'globalThis'];
const DECLARES = ['VariableDeclarator:id', 'FunctionDeclaration:params', 'FunctionExpression:params',
  'ArrowFunctionExpression:params', 'CatchClause:param'];
const LOADER_KEYS = ['require', 'getBuiltinModule', 'createRequire']; // a loader taken by destructuring
const WRAPPERS = ['ParenthesizedExpression', 'ChainExpression', 'TSAsExpression', 'TSNonNullExpression',
  'TSSatisfiesExpression', 'TSTypeAssertion'];
const nameOf = (n: Node | null | undefined): string =>
  n?.type === 'Identifier' ? n.name : n?.type === 'Literal' && typeof n.value === 'string' ? n.value : '';
// A static module specifier: a string literal, or a template literal without `${}`.
const isStatic = (n: Node | undefined): boolean =>
  (n?.type === 'Literal' && typeof n.value === 'string') || (n?.type === 'TemplateLiteral' && n.expressions.length === 0);
const specifierOf = (n: Node | undefined): string =>
  n?.type === 'Literal' && typeof n.value === 'string' ? n.value
    : n?.type === 'TemplateLiteral' && n.expressions.length === 0 ? n.quasis[0].value.cooked : '';
const isFsModule = (n: Node | undefined) => FS_MODULES.includes(specifierOf(n));
// The names a declaration's target binds: `x`, `{ a, b: { c }, ...d }`, `[e = 1]`.
const boundNames = (t: Node | null): string[] =>
  !t ? []
    : t.type === 'Identifier' ? [t.name]
      : t.type === 'ObjectPattern' ? t.properties.flatMap((p: Node) => boundNames(p.type === 'RestElement' ? p.argument : p.value))
        : t.type === 'ArrayPattern' ? t.elements.flatMap((e: Node | null) => boundNames(e))
          : t.type === 'AssignmentPattern' ? boundNames(t.left)
            : t.type === 'RestElement' ? boundNames(t.argument) : [];

// Why the source fails the scan (it reaches a write API of node:fs or node:fs/promises, or holds an fs module or a
// loader somewhere the scan can't follow; see the rules above), or null when it passes.
// `computedImport` is LOADER_ALLOWLIST's waiver: an import() may take a computed specifier. `moduleHooks` is
// MODULE_HOOKS_ALLOWLIST's: the named import `registerHooks` from node:module. Nothing else is waived.
function scanWrites(code: string, lang: Lang = 'ts', { computedImport = false, moduleHooks = false } = {}): string | null {
  let program: Node;
  try {
    program = parseAst(code, { lang, sourceType: 'module' }) as unknown as Node;
  } catch (err) {
    return `the parser refuses it, so it can't be checked: ${(err as Error).message.split('\n')[0]}`;
  }
  // `line <n>: <what>`, for a failure at node `n`
  const fail = (n: Node, what: string) => `line ${code.slice(0, n.start).split('\n').length}: ${what}`;
  const all: Node[] = [];
  const up = new Map<Node, { parent: Node; key: string }>();
  const visit = (node: Node, parent?: Node, key = '') => {
    if (TYPE_DECLS.includes(node.type)) return;
    all.push(node);
    if (parent) up.set(node, { parent, key });
    for (const [k, v] of Object.entries(node))
      if (!TYPE_KEYS.includes(k)) for (const child of Array.isArray(v) ? v : [v]) if (isNode(child)) visit(child, node, k);
  };
  visit(program);
  // `(x)`, `x?.y` and the TypeScript wrappers (`x as T`, `x!`, `x satisfies T`, `<T>x`) wrap a value without changing it
  const isWrapper = (n: Node) => WRAPPERS.includes(n.type);
  const unwrap = (n: Node): Node => (isWrapper(n) ? unwrap(n.expression) : n);
  // Where `n` sits, seen through any wrappers around it.
  const placeOf = (n: Node) => {
    let at = up.get(n);
    while (at && isWrapper(at.parent)) at = up.get(at.parent);
    return at;
  };

  const fsBindings = new Set<string>();
  const makers = new Set<string>(); // createRequire, under any name
  const requirers = new Set<string>(['require']); // require, and what createRequire returns, under any name
  const processNames = new Set<string>(['process']); // the process global, and imports of node:process
  const getBuiltins = new Set<string>(['getBuiltinModule']); // getBuiltinModule, and named imports of it from node:process
  const moduleNs = new Set<string>(); // namespace and default imports of node:module, and declared loads of it
  const readLocals = new Map<string, string>(); // a local name of a READ_FUNCS function -> the function
  // `<name>` or `<anything>.<name>` (`['<name>']` too) for a member name
  const memberName = (n: Node): string => (n.computed ? specifierOf(n.property) : n.property.name ?? '');
  const isMaker = (n: Node): boolean => {
    n = unwrap(n);
    return n.type === 'Identifier' ? makers.has(n.name) : n.type === 'MemberExpression' && memberName(n) === 'createRequire';
  };
  const isRequirer = (n: Node): boolean => {
    n = unwrap(n);
    return n.type === 'Identifier' ? requirers.has(n.name) : n.type === 'CallExpression' && isMaker(n.callee);
  };
  const isGetBuiltin = (n: Node): boolean => {
    n = unwrap(n);
    return n.type === 'Identifier' ? getBuiltins.has(n.name)
      : n.type === 'MemberExpression' && memberName(n) === 'getBuiltinModule';
  };
  // `require(<fs>)`, `process.getBuiltinModule(<fs>)`, `createRequire(…)(<fs>)`, `req(<fs>)`
  const isFsLoad = (n: Node): boolean => {
    n = unwrap(n);
    return n.type === 'CallExpression' && isFsModule(n.arguments[0]) && (isRequirer(n.callee) || isGetBuiltin(n.callee));
  };
  // A load of node:module: `require('node:module')`, `getBuiltinModule('module')`, …
  const isModuleLoad = (n: Node): boolean => {
    n = unwrap(n);
    return n.type === 'CallExpression' && MODULE_MODULES.includes(specifierOf(n.arguments[0])) &&
      (isRequirer(n.callee) || isGetBuiltin(n.callee));
  };
  // The module a value `import X = require('<module>')` names, or undefined.
  const importEqualsSource = (n: Node): Node | undefined =>
    n.type === 'TSImportEqualsDeclaration' && n.importKind !== 'type' && n.moduleReference.type === 'TSExternalModuleReference'
      ? n.moduleReference.expression : undefined;
  const holdsFs = (n: Node): boolean => {
    n = unwrap(n);
    if (n.type === 'Identifier') return fsBindings.has(n.name);
    const holderMember = n.type === 'MemberExpression' && !n.computed && FS_HOLDERS.includes(n.property.name);
    return isFsLoad(n) || (holderMember && holdsFs(n.object));
  };
  // The fs bindings a destructuring of an fs module declares: `promises`/`default` taken whole, and `...rest`.
  const bindPattern = (p: Node) => {
    for (const prop of p.properties) {
      if (prop.type === 'RestElement') {
        if (prop.argument.type === 'Identifier') fsBindings.add(prop.argument.name);
        continue;
      }
      if (prop.computed || !FS_HOLDERS.includes(nameOf(prop.key))) continue;
      const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
      if (target.type === 'Identifier') fsBindings.add(target.name);
      else if (target.type === 'ObjectPattern') bindPattern(target);
    }
    // and the read functions it takes, under their local names
    for (const prop of p.properties) {
      if (prop.type !== 'Property' || prop.computed || !READ_FUNCS.includes(nameOf(prop.key))) continue;
      const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
      if (target.type === 'Identifier') readLocals.set(target.name, nameOf(prop.key));
    }
  };

  for (const n of all) {
    if (n.type === 'ImportDeclaration' && n.importKind !== 'type') {
      for (const s of n.specifiers) {
        if (s.importKind === 'type') continue;
        const whole = s.type !== 'ImportSpecifier'; // a namespace or default import
        if (isFsModule(n.source) && (whole || FS_HOLDERS.includes(nameOf(s.imported)))) fsBindings.add(s.local.name);
        if (isFsModule(n.source) && !whole && READ_FUNCS.includes(nameOf(s.imported))) readLocals.set(s.local.name, nameOf(s.imported));
        // `.createRequire` on a namespace or default import is a maker through isMaker's member rule
        if (MODULE_MODULES.includes(specifierOf(n.source)) && !whole && nameOf(s.imported) === 'createRequire')
          makers.add(s.local.name);
        if (PROCESS_MODULES.includes(specifierOf(n.source)) && (whole || nameOf(s.imported) === 'default'))
          processNames.add(s.local.name);
        if (PROCESS_MODULES.includes(specifierOf(n.source)) && nameOf(s.imported) === 'getBuiltinModule')
          getBuiltins.add(s.local.name);
        if (MODULE_MODULES.includes(specifierOf(n.source)) && whole) moduleNs.add(s.local.name);
      }
    }
    // `import X = require('…')` is a namespace import of that module, for every module rule
    const required = importEqualsSource(n);
    if (required && isFsModule(required)) fsBindings.add(n.id.name);
    if (required && MODULE_MODULES.includes(specifierOf(required))) moduleNs.add(n.id.name);
    if (required && PROCESS_MODULES.includes(specifierOf(required))) processNames.add(n.id.name);
  }
  // follow declarations until no new name appears: `const req = createRequire(…)`, `const fs = req('fs')`, …
  for (let size = -1; size !== fsBindings.size + makers.size + requirers.size; ) {
    size = fsBindings.size + makers.size + requirers.size;
    for (const d of all) {
      if (d.type !== 'VariableDeclarator' || !d.init) continue;
      if (d.id.type === 'Identifier') {
        if (isMaker(d.init)) makers.add(d.id.name);
        if (isRequirer(d.init)) requirers.add(d.id.name);
        if (isFsLoad(d.init)) fsBindings.add(d.id.name);
        if (isModuleLoad(d.init)) moduleNs.add(d.id.name);
      } else if (d.id.type === 'ObjectPattern' && holdsFs(d.init)) bindPattern(d.id);
    }
  }

  // Why a destructuring of an fs module fails, judged like named imports: every key taken from the module (and from
  // `promises`/`default` in it, at any depth) must be in READ_APIS, and no key may be computed. null when it passes.
  const patternFault = (p: Node): string | null => {
    for (const prop of p.properties) {
      if (prop.type === 'RestElement') continue;
      if (prop.computed) return 'a computed key destructured from an fs module';
      const key = nameOf(prop.key);
      if (!fsMemberOk(key)) return notRead(key);
      const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
      if (target.type === 'ObjectPattern') {
        const inner = FS_HOLDERS.includes(key) ? patternFault(target) : null; // under `constants`, any key
        if (inner) return inner;
      } else if (target.type !== 'Identifier') return 'an fs member destructured into something other than a name';
    }
    return null;
  };
  // Why a value that holds an fs module fails where it sits, or null: it may appear only as `<value>.<READ_APIS
  // name>` or as a declaration's value (a load, or a destructuring judged like named imports).
  const usageFault = (n: Node): string | null => {
    const at = placeOf(n);
    if (at?.key === 'object' && at.parent.type === 'MemberExpression') {
      if (at.parent.computed) return 'a computed member of an fs module';
      return fsMemberOk(at.parent.property.name) ? null : notRead(at.parent.property.name);
    }
    if (at?.key === 'init' && at.parent.type === 'VariableDeclarator') {
      const { id } = at.parent;
      if (id.type === 'Identifier') return isFsLoad(n) ? null : 'an fs module assigned to another name';
      if (id.type === 'ObjectPattern') return patternFault(id);
    }
    return "an fs module used where the scan can't follow it (passed on, assigned, spread, returned or exported)";
  };
  // True when the local `name` holds fs, a loader, or a function taken from fs.
  const holdsCapability = (name: string) => fsBindings.has(name) || readLocals.has(name) || requirers.has(name) ||
    makers.has(name) || processNames.has(name) || getBuiltins.has(name) || moduleNs.has(name);
  const exportsCapability = (name: string) => `exports \`${name}\`, which holds fs, a loader or a function taken from fs`;
  // `process`, an import of node:process, or `P.default` on a namespace import of it.
  const processLike = (m: Node): boolean => (m.type === 'Identifier' && processNames.has(m.name) && isReference(m)) ||
    (m.type === 'MemberExpression' && !m.computed && m.property.name === 'default' && processLike(unwrap(m.object)));
  // The READ_FUNCS function `n` names (`<fs>.readFile`, or a local from a named import or a destructuring), or ''.
  const readFnOf = (n: Node): string => {
    if (n.type === 'Identifier') return isReference(n) ? readLocals.get(n.name) ?? '' : '';
    if (n.type === 'MemberExpression' && !n.computed && READ_FUNCS.includes(n.property.name) && holdsFs(n.object))
      return n.property.name;
    return '';
  };
  // A name the file declares exactly once, as a function declaration or a `const` holding an arrow or function
  // expression: a callback that can't hold `{ flag: 'w' }`.
  const isDeclaredFunction = (name: string): boolean => {
    const decls = all.filter((d) => d.type === 'Identifier' && d.name === name && up.has(d) &&
      (DECLARATION_NAMES.includes(`${up.get(d)!.parent.type}:${up.get(d)!.key}`) || isDeclared(d)));
    if (decls.length !== 1) return false;
    const { parent: p, key } = up.get(decls[0]!)!;
    if (p.type === 'FunctionDeclaration' && key === 'id') return true;
    const init = p.type === 'VariableDeclarator' && key === 'id' && p.init ? unwrap(p.init) : undefined;
    return up.get(p)?.parent.kind === 'const' && (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression');
  };
  // Why the options a read call passes could write, or null.
  const optionsFault = (o: Node | undefined, callbackOk: boolean): string | null => {
    if (!o) return null;
    o = unwrap(o);
    if (isStatic(o)) return null;
    if ((o.type === 'Literal' && o.value === null && o.raw === 'null') || (o.type === 'Identifier' && o.name === 'undefined')) return null;
    if (callbackOk && (o.type === 'ArrowFunctionExpression' || o.type === 'FunctionExpression')) return null;
    if (callbackOk && o.type === 'Identifier' && isDeclaredFunction(o.name)) return null;
    if (o.type !== 'ObjectExpression') return "options that aren't a literal";
    for (const prop of o.properties) {
      if (prop.type !== 'Property') return 'spread options';
      if (prop.computed) return 'a computed option key';
      if (WRITE_OPTIONS.includes(nameOf(prop.key))) return `the option \`${nameOf(prop.key)}\``;
    }
    return null;
  };
  // Why a read function used at `n` fails, or null: it must be called directly (realpath and realpathSync also as
  // `.native(…)`), with read-only options.
  const readCallFault = (n: Node, api: string): string | null => {
    let at = placeOf(n);
    if ((api === 'realpath' || api === 'realpathSync') && at?.key === 'object' && at.parent.type === 'MemberExpression' &&
      !at.parent.computed && at.parent.property.name === 'native') at = placeOf(at.parent);
    if (!(at?.key === 'callee' && at.parent.type === 'CallExpression'))
      return `\`${api}\` from node:fs used other than as a direct call, so its options can't be checked`;
    if (at.parent.arguments.some((a: Node) => a.type === 'SpreadElement'))
      return `\`${api}\` from node:fs called with a spread argument, which can carry options the scan can't see`;
    if (NO_OPTIONS.includes(api)) return null;
    const why = optionsFault(at.parent.arguments[1], CALLBACK_APIS.includes(api));
    return why ? `\`${api}\` from node:fs called with ${why}: options may only be an encoding, or an object literal ` +
      `without ${WRITE_OPTIONS.join(', ')} or spread` : null;
  };
  // Where a loader may appear: as the callee of a call (whose specifier the call check proves literal; createRequire
  // itself takes any argument), and a createRequire result also as the value of a declaration (`const req = …`).
  const loaderUsedSafely = (n: Node): boolean => {
    const at = placeOf(n);
    if (at?.key === 'callee' && at.parent.type === 'CallExpression') return true;
    return n.type === 'CallExpression' && at?.key === 'init' && at.parent.type === 'VariableDeclarator' &&
      at.parent.id.type === 'Identifier';
  };
  // A pattern target that a declaration or parameter list declares.
  const isDeclared = (n: Node): boolean => {
    for (let at = up.get(n); at; at = up.get(at.parent)) {
      const step = `${at.parent.type}:${at.key}`;
      if (DECLARES.includes(step)) return true;
      if (!PATTERN_STEPS.includes(step)) return false;
    }
    return false;
  };
  // True when the reserved name declared at `n` is declared as what it already is.
  const reservedOk = (n: Node): boolean => {
    const { parent: p, key } = up.get(n)!;
    const source = ['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier'].includes(p.type)
      ? up.get(p)!.parent.source : undefined;
    const whole = p.type === 'ImportDefaultSpecifier' || p.type === 'ImportNamespaceSpecifier';
    if (n.name === 'fs') {
      if (source) return isFsModule(source) && (whole || FS_HOLDERS.includes(nameOf(p.imported)));
      if (p.type === 'TSImportEqualsDeclaration') return isFsModule(p.moduleReference.expression);
      return p.type === 'VariableDeclarator' && key === 'id' && !!p.init && isFsLoad(p.init);
    }
    if (n.name === 'process') {
      if (p.type === 'TSImportEqualsDeclaration') return PROCESS_MODULES.includes(specifierOf(p.moduleReference.expression));
      return !!source && PROCESS_MODULES.includes(specifierOf(source)) && (whole || nameOf(p.imported) === 'default');
    }
    return false;
  };
  const isReference = (n: Node): boolean => {
    const at = up.get(n)!;
    const step = `${at.parent.type}:${at.key}`;
    if (!at.parent.computed && ['MemberExpression:property', 'Property:key', 'PropertyDefinition:key',
      'MethodDefinition:key', 'AccessorProperty:key'].includes(step)) return false;
    if (NAMES.includes(step)) return false;
    // `export { x } from 'm'` names m's export, not a local; `export type { x }` and `export { type x }` name a type
    if (step === 'ExportSpecifier:local' && (up.get(at.parent)?.parent.source || at.parent.exportKind === 'type' ||
      up.get(at.parent)?.parent.exportKind === 'type')) return false;
    return !isDeclared(n);
  };

  // A name imported from fs and declared again: the scan matches names, so the second one would be judged as fs.
  const fsImportLocals = new Set(all.filter((n) => n.type === 'ImportDeclaration' && n.importKind !== 'type' && isFsModule(n.source))
    .flatMap((n) => n.specifiers.filter((s: Node) => s.type === 'ImportSpecifier' && s.importKind !== 'type').map((s: Node) => s.local.name)));
  for (const n of all) {
    if (n.type !== 'Identifier' || !fsImportLocals.has(n.name) || !up.has(n)) continue;
    const step = `${up.get(n)!.parent.type}:${up.get(n)!.key}`;
    if (step !== 'ImportSpecifier:local' && (DECLARATION_NAMES.includes(step) || isDeclared(n)))
      return fail(n, `\`${n.name}\` is imported from node:fs and declared again here; rename one`);
  }

  for (const n of all) {
    if (n.type === 'ImportDeclaration' && n.importKind !== 'type' && isFsModule(n.source)) {
      const bad = n.specifiers.find((s: Node) => s.type === 'ImportSpecifier' && s.importKind !== 'type' && !fsMemberOk(nameOf(s.imported)));
      if (bad) return fail(bad, notRead(nameOf(bad.imported)));
    }
    // nothing that holds fs, a loader or a function taken from fs leaves the module: re-exports from fs, exported
    // declarations, `export { x }` and default exports
    if (n.type === 'ExportNamedDeclaration' && n.exportKind !== 'type' && isFsModule(n.source ?? undefined) &&
      n.specifiers.some((s: Node) => s.exportKind !== 'type'))
      return fail(n, "re-exports from an fs module: what it hands on can't be checked where it is used");
    if (n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'VariableDeclaration')
      for (const d of n.declaration.declarations)
        for (const name of boundNames(d.id)) if (holdsCapability(name)) return fail(d, exportsCapability(name));
    if (n.type === 'ExportNamedDeclaration' && !n.source && n.exportKind !== 'type')
      for (const s of n.specifiers)
        if (s.exportKind !== 'type' && holdsCapability(nameOf(s.local))) return fail(s, exportsCapability(nameOf(s.local)));
    if (n.type === 'ExportDefaultDeclaration' && unwrap(n.declaration).type === 'Identifier' &&
      holdsCapability(unwrap(n.declaration).name)) return fail(n, exportsCapability(unwrap(n.declaration).name));
    if (n.type === 'ExportAllDeclaration' && n.exportKind !== 'type' && isFsModule(n.source))
      return fail(n, 're-exports an fs module whole');
    // a loader re-exported to another file: from node:module anything but isBuiltin and builtinModules, from
    // node:process getBuiltinModule, default and the PROCESS_DENY members, and `export *` of either
    if (n.type === 'ExportNamedDeclaration' && n.exportKind !== 'type' && n.source) {
      const spec = specifierOf(n.source);
      const bad = n.specifiers.find((s: Node) => s.exportKind !== 'type' &&
        ((MODULE_MODULES.includes(spec) && !MODULE_REEXPORTS.includes(nameOf(s.local))) ||
          (PROCESS_MODULES.includes(spec) && ['getBuiltinModule', 'default', ...PROCESS_DENY].includes(nameOf(s.local)))));
      if (bad) return fail(bad, `re-exports \`${nameOf(bad.local)}\` from ${spec}, a loader or writer`);
    }
    if (n.type === 'ExportAllDeclaration' && n.exportKind !== 'type' &&
      [...MODULE_MODULES, ...PROCESS_MODULES].includes(specifierOf(n.source)))
      return fail(n, `re-exports ${specifierOf(n.source)} whole, loaders included`);
    if (n.type === 'ImportExpression' && isFsModule(n.source)) return fail(n, 'imports an fs module dynamically');
    if (n.type === 'ImportExpression' && !isStatic(n.source) && !computedImport)
      return fail(n, "import() with a specifier that isn't a literal (only files in LOADER_ALLOWLIST may)");
    // a loader called with a specifier that isn't a literal
    if (n.type === 'CallExpression' && (isRequirer(n.callee) || isGetBuiltin(n.callee)) && !isStatic(n.arguments[0]))
      return fail(n, "a loader called with a specifier that isn't a literal");
    // a loader anywhere but where loaderUsedSafely allows it, or taken by destructuring
    const loader = n.type === 'Identifier'
      ? isReference(n) && (requirers.has(n.name) || makers.has(n.name) || getBuiltins.has(n.name))
      : n.type === 'MemberExpression' ? isGetBuiltin(n) || isMaker(n)
        : n.type === 'CallExpression' && isMaker(n.callee);
    if (loader && !loaderUsedSafely(n)) return fail(n, 'a loader used other than as a direct call with a literal specifier');
    if (n.type === 'Property' && !n.computed && up.get(n)?.parent.type === 'ObjectPattern' && LOADER_KEYS.includes(nameOf(n.key)))
      return fail(n, `destructures the loader ${nameOf(n.key)}`);
    // a reserved name declared as anything but what it already is
    if (n.type === 'Identifier' && RESERVED.includes(n.name) && up.has(n) &&
      (DECLARATION_NAMES.includes(`${up.get(n)!.parent.type}:${up.get(n)!.key}`) || isDeclared(n)) && !reservedOk(n))
      return fail(n, `\`${n.name}\` is a reserved name in src/: the scan matches it by name, not scope, so it can't be declared here`);
    // code as data: a `data:`/`blob:` specifier or a module that runs code, static or dynamic; `eval` and `Function`
    const source = ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(n.type)
      ? n.source : n.type === 'CallExpression' && (isRequirer(n.callee) || isGetBuiltin(n.callee)) ? n.arguments[0]
        : importEqualsSource(n);
    // A declaration-level `import type`/`export type` is erased. One whose every specifier is type-only binds nothing,
    // but verbatimModuleSyntax keeps it as `import {} from '…'`, which still runs a data:/blob: module.
    const erased = n.importKind === 'type' || n.exportKind === 'type';
    const bindsNothing = (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration') && n.specifiers.length > 0 &&
      n.specifiers.every((s: Node) => s.importKind === 'type' || s.exportKind === 'type');
    const spec = source && !erased ? specifierOf(source) : '';
    if (spec && (isDataUrl(spec) || (!bindsNothing && CODE_MODULES.includes(spec))))
      return fail(n, `loads ${JSON.stringify(spec)}, which runs code the scan can't see`);
    if (spec && !bindsNothing && WRITING_MODULES.includes(spec)) return fail(n, `loads ${JSON.stringify(spec)}, which writes files`);
    if (n.type === 'Identifier' && CODE_GLOBALS.includes(n.name) && isReference(n)) return fail(n, `\`${n.name}\` runs code the scan can't see`);
    // a member loader, called or taken: `module.require(…)`, `new Module().require(…)`, `const r = Module._load`
    if (n.type === 'MemberExpression' && MEMBER_LOADERS.includes(memberName(n))) // `.require` and `['require']` alike
      return fail(n, `uses a member loader \`.${memberName(n)}\``);
    // node:module: only the named imports MODULE_OK, and only `<module>.<MODULE_OK name>` on a namespace, default or load
    if (n.type === 'ImportDeclaration' && n.importKind !== 'type' && MODULE_MODULES.includes(specifierOf(n.source))) {
      const allowed = moduleHooks ? [...MODULE_OK, 'registerHooks'] : MODULE_OK;
      const bad = n.specifiers.find((s: Node) => s.type === 'ImportSpecifier' && s.importKind !== 'type' && !allowed.includes(nameOf(s.imported)));
      if (bad) return fail(bad, `\`${nameOf(bad.imported)}\` from node:module isn't one of ${MODULE_OK.join(', ')}`);
    }
    // node:process: a named import of a denied member (`import { report } from 'node:process'`) fails like `.report`
    if (n.type === 'ImportDeclaration' && n.importKind !== 'type' && PROCESS_MODULES.includes(specifierOf(n.source))) {
      const bad = n.specifiers.find((s: Node) => s.type === 'ImportSpecifier' && s.importKind !== 'type' && PROCESS_DENY.includes(nameOf(s.imported)));
      if (bad) return fail(bad, `imports \`${nameOf(bad.imported)}\` from ${specifierOf(n.source)}, which loads or writes outside the scan`);
    }
    if (n.type === 'ImportExpression' && MODULE_MODULES.includes(specifierOf(n.source))) return fail(n, 'imports node:module dynamically');
    if ((n.type === 'Identifier' && moduleNs.has(n.name) && isReference(n)) || (n.type === 'CallExpression' && isModuleLoad(n))) {
      const at = placeOf(n);
      const declared = n.type === 'CallExpression' && at?.key === 'init' && at.parent.type === 'VariableDeclarator' &&
        at.parent.id.type === 'Identifier';
      const member = at?.key === 'object' && at.parent.type === 'MemberExpression' && !at.parent.computed;
      if (!declared && !(member && MODULE_OK.includes(at.parent.property.name)))
        return fail(n, `node:module used other than as \`<module>.${MODULE_OK.join('|')}\``);
    }
    // `process` (and `P.default` on a namespace import of node:process) only as `process.<identifier>`, never one of
    // the members that load native code or modules
    if (processLike(n)) {
      const at = placeOf(n);
      if (!(at?.key === 'object' && at.parent.type === 'MemberExpression' && !at.parent.computed))
        return fail(n, '`process` used other than as `process.<identifier>`');
      if (PROCESS_DENY.includes(at.parent.property.name))
        return fail(n, `\`process.${at.parent.property.name}\` ${at.parent.property.name === 'report' ? 'writes files' : 'loads code'}`);
    }
    // the global object only as `<global>.<identifier>`, and never `.process`, which the rule above can't see through
    if (n.type === 'Identifier' && (n.name === 'globalThis' || n.name === 'global') && isReference(n)) {
      const at = placeOf(n);
      if (!(at?.key === 'object' && at.parent.type === 'MemberExpression' && !at.parent.computed))
        return fail(n, `\`${n.name}\` used other than as \`${n.name}.<identifier>\``);
      if (nameOf(at.parent.property) === 'process') return fail(n, `reaches \`process\` through \`${n.name}\``);
      if (CODE_GLOBALS.includes(nameOf(at.parent.property))) return fail(n, `\`${n.name}.${nameOf(at.parent.property)}\` runs code the scan can't see`);
    }
    // `export import fs = require('fs')`, `export import M = require('node:module')`
    if (n.type === 'TSImportEqualsDeclaration' && holdsCapability(n.id.name) &&
      up.get(n)?.parent.type === 'ExportNamedDeclaration') return fail(n, exportsCapability(n.id.name));
    const holder = n.type === 'Identifier' ? fsBindings.has(n.name) && isReference(n)
      : n.type === 'CallExpression' ? isFsLoad(n)
        : n.type === 'MemberExpression' && holdsFs(n);
    const fault = holder ? usageFault(n) : null;
    if (fault) return fail(n, fault);
    const api = readFnOf(n);
    const readFault = api ? readCallFault(n, api) : null;
    if (readFault) return fail(n, readFault);
  }
  return null;
}
const importsWriteApi = (code: string, lang: Lang = 'ts'): boolean => scanWrites(code, lang) !== null;

// An exact version: no range, tag, wildcard, `||`, git or github spec.
const isExactPin = (v: string) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v);
// The package.json fields whose versions must be exact pins.
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
// `<field>: <name>@<version>` for every dependency of `pkg` that isn't an exact pin.
const unpinned = (pkg: Record<string, unknown>): string[] =>
  DEP_FIELDS.flatMap((field) => Object.entries((pkg[field] ?? {}) as Record<string, string>)
    .filter(([, v]) => !isExactPin(v))
    .map(([name, v]) => `${field}: ${name}@${v}`));

// The trigger names of a workflow's `on:`, whether it is a string, an array or a map.
const triggersOf = (on: unknown): string[] =>
  typeof on === 'string' ? [on] : Array.isArray(on) ? on.map(String) : Object.keys((on ?? {}) as object);

// Spec §13's credits list: the items under its "`CREDITS.md` and the README credit" bullet.
function specCredits(): string[] {
  const spec = readFileSync('docs/design/2026-10-26-izzy-ds-design.md', 'utf8').split('\n');
  const head = spec.findIndex((l, i) => l.startsWith('- `CREDITS.md` and the README credit') &&
    spec.slice(0, i).reverse().find((h) => h.startsWith('## ')) === '## 13. Licensing and credits');
  const items: string[] = [];
  for (const line of head === -1 ? [] : spec.slice(head + 1)) {
    if (!line.startsWith('  - ')) break;
    items.push(line.slice(4));
  }
  return items;
}
// The top-level list items of a Markdown text, without their `- `.
const listItems = (md: string) => md.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
// Markdown reduced to its text: link targets, emphasis and code ticks dropped.
const plain = (md: string) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');
// The phrases a spec credit is made of, split where the spec itself separates them (an em dash, a comma, a colon,
// parentheses, 'and'), e.g. 'Google Labs — DESIGN.md format and CLI.' -> ['Google Labs', 'DESIGN.md format', 'CLI'].
const phrases = (item: string) =>
  plain(item).replace(/\.$/, '').split(/\s*(?:—|,|:|\(|\)|\band\b)\s*/).filter((p) => p !== '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // for use inside a RegExp
// True when `text` contains `phrase` as whole words, in any letter case.
const mentions = (text: string, phrase: string) =>
  new RegExp(`(?<!\\w)${esc(phrase)}(?!\\w)`, 'i').test(text);

// The MIT License as choosealicense.com publishes it (_licenses/mit.txt in github/choosealicense.com), with this
// repo's copyright line.
const MIT = `MIT License

Copyright (c) 2026 IZZY Agency

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

describe('repo hygiene', () => {
  it('pins every action in every workflow to a full commit SHA, with the tag in a trailing comment', () => {
    expect(ci).toBeDefined();
    expect(workflows.flatMap((w) => usesOf(w.wf)).length).toBeGreaterThan(0);
    for (const { file, raw, wf } of workflows) {
      for (const u of usesOf(wf)) expect(u, file).toMatch(/@[0-9a-f]{40}$/);
      for (const line of raw.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l) && !/uses:\s*\.\//.test(l)))
        expect(line, file).toMatch(/uses: \S+@[0-9a-f]{40} # \S+/);
    }
  });
  it('runs PR checks read-only, on pull_request only', () => {
    expect(triggersOf(ci.wf.on)).toContain('pull_request');
    expect(triggersOf(ci.wf.on)).not.toContain('pull_request_target');
    // test inputs for the trigger reader
    expect(triggersOf('push')).toEqual(['push']);
    expect(triggersOf(['push', 'pull_request_target'])).toContain('pull_request_target');
    expect(ci.wf.permissions).toEqual({ contents: 'read' });
    for (const job of ci.jobs) if ('permissions' in job) expect(job.permissions).toEqual({ contents: 'read' });
  });
  it('never persists checkout credentials, in any workflow', () => {
    const checkouts = workflows.flatMap(({ file, jobs }) => jobs
      .flatMap((job) => job.steps ?? [])   // a reusable-workflow job has no steps
      .filter((step: any) => String(step.uses ?? '').startsWith('actions/checkout@'))
      .map((step: any) => ({ file, step })));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const { file, step } of checkouts) expect(step.with?.['persist-credentials'], file).toBe(false);
  });
  it('pins every package.json dependency exactly', () => {
    // test inputs for the pin check
    for (const ok of ['1.2.3', '0.0.0', '5.0.0-beta.1']) expect(isExactPin(ok), ok).toBe(true);
    for (const bad of ['*', 'latest', '^1.2.3', '~1.2.3', '1.x', '1', '>=1.0.0', '1.2.3 || 2.0.0', 'git+https://x/y.git', 'github:a/b', ''])
      expect(isExactPin(bad), bad).toBe(false);
    // test inputs for the field coverage: one range in each field that must be pinned
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
      expect(unpinned({ [field]: { x: '^1.0.0', y: '1.0.0' } }), field).toEqual([`${field}: x@^1.0.0`]);
    expect(unpinned(JSON.parse(readFileSync('package.json', 'utf8')))).toEqual([]);
  });
  it('imports node:fs write APIs only in allowlisted files', () => {
    // test inputs for the scanner itself
    const yes = [
      "import { writeFile } from 'node:fs/promises';",
      "import { mkdirSync as m } from 'node:fs';",
      "import * as fs from 'node:fs';\nfs.renameSync(a, b);",
      "import { promises as p } from 'node:fs';\np.rm(a);",
      "import fs from 'fs';\nfs.promises.writeFile(a, b);",
      "import { cp, chmodSync } from 'node:fs';",
      "const fs = require('node:fs');\nfs.writeFileSync(a, b);",
      "const { rmdir } = require('fs/promises');",
      "require('fs').symlinkSync(a, b);",
      "const { mkdtemp } = await import('node:fs/promises');",
      "(await import('fs')).truncate(a);",
      "import('fs').then((m) => m.utimes(a, b, c));",
      "export { writeFile } from 'node:fs/promises';",
      "export { link as l } from 'fs';",
      "import fs from 'node:fs';\nconst { writeFile } = fs;",
      "import fs from 'node:fs';\nconst { rm } = fs.promises;",
      "import { promises } from 'node:fs';\nconst { writeFile } = promises;",
      "import fs from 'node:fs';\nconst { promises: p } = fs;\nconst { chown } = p;",
      "import fs from 'node:fs';\nconst p = fs.promises;\np.write(a);",
      "import fs from 'node:fs'\nfs.writeSync(fd, b)\nimport { x } from './x'",
      // nested destructuring, at any depth
      "import { promises: { rm } } from 'node:fs';",
      "import fs from 'node:fs';\nconst { promises: { rm } } = fs;",
      "const { promises: { writeFile: w } } = require('node:fs');",
      "import * as fs from 'node:fs';\nconst { promises: { readFile, rm = null } } = fs;",
      "import fs from 'node:fs';\nconst {\n  promises: {\n    mkdir,\n  },\n} = fs;",
      "import * as ns from 'node:fs';\nconst { default: { writeFile } } = ns;",
      "import fs from 'node:fs';\nconst { promises: { rm } }: typeof fs = fs;",
      // other ways to reach a write API
      "import { default as fs } from 'node:fs';\nfs.rmSync(a);",
      "import fs from 'node:fs';\nconst { readFile, ...rest } = fs;\nrest.writeFile(a, b);",
      "const w = require('fs').promises.writeFile;",
      "import fs from 'node:fs';\nfs['writeFile'](a, b);",
      "import fs from 'node:fs';\nfs.promises?.['rm'](a);",
      "export { promises } from 'node:fs';",
      "run(require('node:fs'));", // fs handed on where it can't be followed
      // open and its FileHandle, and the fd/link/stream write APIs (C4)
      "import { openSync, readFileSync } from 'node:fs';",
      "import { open } from 'node:fs/promises';\nconst fh = await open(p, 'w');\nawait fh.write(b);",
      "import fs from 'node:fs';\nconst fd = fs.openSync(p, 'w');",
      "import { open as o } from 'node:fs/promises';",
      ...['writev', 'lchown', 'lutimes', 'lchmod', 'fchmod', 'fchown', 'futimes', 'ftruncate'].flatMap((n) => [
        `import { ${n} } from 'node:fs';`,
        `import fs from 'node:fs';\nfs.${n}Sync(fd);`,
      ]),
      "import fs from 'node:fs';\nconst s = new fs.WriteStream(p);",
      "import { WriteStream } from 'node:fs';",
      // process.getBuiltinModule() and createRequire()() are require() by another name
      "process.getBuiltinModule('node:fs').writeFileSync(a, b);",
      "const fs = process.getBuiltinModule('fs');\nfs.rmSync(a);",
      "const { promises: { rm } } = process.getBuiltinModule('node:fs');",
      "run(process.getBuiltinModule('node:fs/promises'));",
      "import { createRequire } from 'node:module';\ncreateRequire(import.meta.url)('fs').rmSync(a);",
      "import { createRequire } from 'node:module';\nconst fs = createRequire(import.meta.url)('node:fs');\nfs.writeFileSync(a, b);",
      "import { createRequire } from 'node:module';\nconst { unlink } = createRequire(fileURLToPath(new URL('.', import.meta.url)))('fs/promises');",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('node:fs').rmSync(a);",
      // comments inside import braces, or between `fs` and the member
      "import { /* the one we need */ rm } from 'node:fs';",
      "import {\n  readFile, // don't use the others\n  rm,\n} from 'node:fs/promises';",
      "import fs from 'node:fs';\nfs./* x */rmSync(a);",
      "import fs from 'node:fs';\nfs // x\n  .rmSync(a);",
      "import fs from 'node:fs';\nfs/* x */.promises/* y */.rm(a);",
      "import fs from 'node:fs';\nfs?./* x */['rm'](a);",
      // a '//' inside a string or a regex literal is not a comment
      "const u = 'https://example.com'; import { rm } from 'node:fs';",
      "const re = /\\/\\//; import { rm } from 'node:fs';",
      // lexical bypasses of the old scan: a regex literal after `)`, a comment inside `${}`
      "if (ok) /[/*]/.test(s);\nimport { rm } from 'node:fs';\n// */",
      "const s = `${/* ` */ 1}\n/*`;\nimport { rm } from 'node:fs';\nconst t = `*/`;",
      // createRequire under another name, and every alias of what it returns
      "import { createRequire as makeRequire } from 'node:module';\nmakeRequire(import.meta.url)('node:fs').rmSync(a);",
      "import { createRequire } from 'node:module';\nconst cr = createRequire;\nconst req = cr(import.meta.url);\nconst r2 = req;\nr2('fs').rmSync(a);",
      "import mod from 'node:module';\nmod.createRequire(import.meta.url)('fs').rmSync(a);",
      // an fs binding anywhere but `<binding>.<non-write name>`: it can't be followed from there
      "import fs from 'node:fs';\nlet g;\ng = fs;\ng.rmSync(a);",
      "import fs from 'node:fs';\nconst g = fs;\ng.rmSync(a);",
      "import fs from 'node:fs';\nconst k = 'rmSync';\nfs[k](a);",
      "import fs from 'node:fs';\nReflect.get(fs, 'rmSync')(a);",
      "import * as fs from 'node:fs';\nconst o = { ...fs };\no.rmSync(a);",
      "import fs from 'node:fs';\nexport function f() { return fs; }",
      "import fs from 'node:fs';\nexport { fs };",
      "import fs from 'node:fs';\nexport default fs;",
      "import fs from 'node:fs';\nconst o = { fs };",
      "import fs from 'node:fs';\nfs.promises['readFile'](a);", // computed, even with a read name
      "import fs from 'node:fs';\nconst { ['rm']: r } = fs;",
      "import fs from 'node:fs';\nconst p = fs.promises;\np.readFile(a);",
      "export * from 'node:fs';",
      "export * as fs from 'node:fs/promises';",
      "import fs = require('node:fs');\nfs.rmSync(a);",
      // not valid syntax: a file the parser refuses can't be checked, so it fails the scan
      "import { promises: { rm } } from 'node:fs';",
      // a loader with a specifier that isn't a literal: it can't be proved not to be fs
      "const name = 'node:fs';\nrequire(name).readFileSync(a);",
      "process.getBuiltinModule(m).readFileSync(a);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq(name).readFileSync(a);",
      "const m = await import(name);",
      "await import(`node:${'fs'}`);",
      // a loader anywhere but a direct call with a literal specifier
      "const r = require;\nr('node:fs').readFileSync(a);",
      "run(require);",
      "require.resolve('pkg');",
      "const g = process.getBuiltinModule;\ng('node:fs').readFileSync(a);",
      "const { getBuiltinModule } = process;\ngetBuiltinModule('node:fs').readFileSync(a);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nrun(req);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq.resolve('pkg');",
      "import { createRequire } from 'node:module';\nrun(createRequire);",
      "process.getBuiltinModule('node:module').createRequire(import.meta.url)('node:fs').rmSync(a);",
      // `process` anywhere but `process.<identifier>`: getBuiltinModule could be reached through it
      "process[k]('node:fs').readFileSync(a);",
      "process['getBuiltinModule']('node:fs').readFileSync(a);",
      "Reflect.get(process, 'getBuiltinModule')('node:fs').readFileSync(a);",
      "run(process);",
      "const p = process;\np.getBuiltinModule('node:fs').readFileSync(a);",
      "let p;\np = process;",
      "const { getBuiltinModule: g } = process;",
      "const { env } = process;",
      "import proc from 'node:process';\nproc[k]('node:fs').readFileSync(a);",
      // the global object reaches `process` around the rule above
      "globalThis.process[k]('node:fs').readFileSync(a);",
      "global.process.getBuiltinModule('node:fs').rmSync(a);",
      "globalThis['process'].getBuiltinModule('node:fs').rmSync(a);",
      "const g = globalThis;\ng.process.getBuiltinModule('node:fs').rmSync(a);",
      // S1: only READ_APIS: a member that isn't a write can still reach fs, and new write exports appear
      "import fs from 'node:fs';\nfs.valueOf();",
      "import { FileWriteStream } from 'node:fs';",
      "import { mkdtempDisposable } from 'node:fs/promises';",
      "import fs from 'node:fs';\nfs.mkdtempDisposableSync(p);",
      "const { watch } = require('node:fs');",
      "import fs from 'node:fs';\nconst { promises: { glob } } = fs;",
      // S2: a read call may take only read-only options: absent, an encoding, or an object literal without
      // flag, flags, mode or fs and without spread
      "import { readFileSync } from 'node:fs';\nreadFileSync(p, { flag: 'w' });",
      "import fs from 'node:fs';\nfs.createReadStream(p, { flags: 'w' });",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, { encoding: 'utf8', mode: 0o600 });",
      "import fs from 'node:fs';\nfs.readFileSync(p, { fs: custom });",
      "import fs from 'node:fs';\nfs.readFileSync(p, opts);",
      "import fs from 'node:fs';\nfs.readFileSync(p, { ...opts });",
      "import fs from 'node:fs';\nfs.readFileSync(p, { [k]: 'w' });",
      "const { readFileSync } = require('node:fs');\nreadFileSync(p, { flag: 'a' });",
      // ... and a read API used other than as a direct call, whose options can't be checked
      "import fs from 'node:fs';\nconst r = fs.readFileSync;\nr(p, { flag: 'w' });",
      "import { createReadStream } from 'node:fs';\nrun(createReadStream);",
      // S3: exporting anything that holds fs, a loader, or a function taken from fs
      "export const fs = process.getBuiltinModule('node:fs');",
      "export const { readFile } = require('node:fs');",
      "export const { promises } = require('node:fs');",
      "import { createRequire } from 'node:module';\nexport const req = createRequire(import.meta.url);",
      "import { readFile } from 'node:fs/promises';\nexport { readFile as read };",
      "const fs = require('node:fs');\nexport default fs;",
      "export { readFile } from 'node:fs/promises';", // a read API re-exported: its callers' options can't be checked
      // S4: loader aliases and member loaders
      "import { getBuiltinModule as get } from 'node:process';\nget(m).readFileSync(a);",
      "import { getBuiltinModule as get } from 'node:process';\nget('node:fs').rmSync(a);",
      "module.require('node:fs');",
      "import { Module } from 'node:module';",
      "import mod from 'node:module';\nnew mod.Module().require('node:fs');",
      "import mod from 'node:module';\nmod._load('node:fs');",
      "const r = module.require;\nr('node:fs');",
      "import { Module } from 'node:module';\nconst l = Module._load;",
      // a denied process member taken by a named import
      "import { report } from 'node:process';\nreport.writeReport(p);",
      "import { binding as b } from 'process';\nb('fs');",
      "import mod from 'node:module';\nmod.findSourceMap(x);",
      "import mod from 'node:module';\nrun(mod);",
      "const m = require('node:module');\nm.Module;",
      "process.binding('fs');",
      "process._linkedBinding('fs');",
      "process.dlopen(m, p);",
      "process.mainModule.require('node:fs');",
      "import * as P from 'node:process';\nP.default[k]('node:fs');",
      "import * as P from 'node:process';\nP.default.binding('fs');",
      // S5: code as data, and modules that run code the scan can't see
      "import x from 'data:text/javascript,export default 1';",
      "await import('data:text/javascript,1');",
      "await import(`blob:nodedata:abc`);",
      "export * from 'data:text/javascript,1';",
      "eval('1');",
      "const e = eval;",
      "new Function('return 1')();",
      "Function('return 1')();",
      "globalThis.eval('1');",
      "import vm from 'node:vm';",
      "import { Worker } from 'worker_threads';",
      "import { DatabaseSync } from 'node:sqlite';",
      "require('vm');",
      "await import('node:worker_threads');",
      "export { Script } from 'vm';",
      // S8: fs, process, require, global and globalThis are reserved names: the scan matches them by name, not scope
      "function f(fs) { return fs.x; }",
      "const process = spawn('x');",
      "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
      "try { x(); } catch (global) { y(); }",
      "const globalThis = {};",
      "import fs from './my-fs.js';",
      "const { fs } = deps;",
      "class process {}",
      "const f = (require) => 1;",
      // A1: a member loader named by a static bracket key
      "module['require']('node:fs');",
      "module?.['require']('node:fs');",
      "getModule()[`_load`]('node:fs');",
      // A2: a spread argument can carry options the scan can't see
      "import fs from 'node:fs';\nconst args = [p, { flag: 'w' }];\nfs.readFileSync(...args);",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, ...rest);",
      "import fs from 'node:fs';\nfs.existsSync(...a);",
      // A3: a loader re-exported to another file
      "export { createRequire } from 'node:module';",
      "export { createRequire as cr } from 'module';",
      "export { default as M } from 'node:module';",
      "export { getBuiltinModule } from 'node:process';",
      "export { default as proc } from 'node:process';",
      "export { binding } from 'node:process';",
      "export * from 'node:module';",
      "export * as p from 'node:process';",
      "export { require };",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nexport { req };",
      // A4: every module rule applies to TypeScript's `import X = require('…')`
      "import W = require('node:worker_threads');",
      "import V = require('vm');",
      "import D = require('data:text/javascript,1');",
      "import M = require('node:module');\nM.Module;",
      "import P = require('node:process');\nP.binding('fs');",
      "import M = require('node:module');\nexport { M };",
      "export import M = require('node:module');",
      // a type-only specifier still imports a data: module under verbatimModuleSyntax (`import {} from 'data:…'`)
      "import { type X } from 'data:text/javascript,1';",
      // A6: an identifier in the options position must be a function the file declares once, for a callback API
      "import { readFile } from 'node:fs';\nlet done = opts;\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nconst done = { flag: 'w' };\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nreadFile(p, opts, cb);",
      "import fs from 'node:fs';\nfunction done() {}\nfs.readFileSync(p, done);", // readFileSync takes no callback
      "import { readFile } from 'node:fs';\nfunction done() {}\nconst done2 = 1;\nfunction f(done) { readFile(p, done); }",
      "import fs from 'node:fs';\nfs.realpath.native(p, { flag: 'w' });",
      // A11: built-ins outside fs that write files
      "process.report.writeReport('x');",
      "import P from 'node:process';\nP.report.writeReport();",
      "import v8 from 'node:v8';\nv8.writeHeapSnapshot();",
      "import { writeHeapSnapshot } from 'v8';",
      "await import('node:v8');",
      "require('v8');",
      "import V = require('node:v8');",
      "export * from 'node:v8';",
      // ... and seen through for writes too
      "import fs from 'node:fs';\n(fs as any).rmSync(a);",
      "import fs from 'node:fs';\nfs!.writeFileSync(a, b);",
      "const fs = require('node:fs') as typeof import('node:fs');\nfs.rmSync(a);",
    ];
    const no = [
      "globalThis.structuredClone(x);",
      "import { readFile, lstat } from 'node:fs/promises';",
      "const fs = require('node:fs');\nfs.readFileSync(a);",
      "const { readFile } = require('fs/promises');",
      "import fs from 'node:fs';\nconst { stat } = fs.promises;",
      "import path from 'node:path';\nconst writeFile = 1;\npath.rm(a);",
      "const x = require('./fs');\nx.writeFile(a);",
      "import fs from 'node:fs';\nconst { promises: { readFile, stat } } = fs;",
      "import { promises as p } from 'node:fs';\nconst { constants: { O_RDONLY } } = p;",
      "const { promises: { readFile } } = require('node:fs');",
      "require('node:fs').readFileSync(a);",
      "const { readFile, ...rest } = require('node:fs');\nrest.readFileSync(a);",
      "import { readFile } from 'node:fs/promises';\nconst x = { promises: { rm: 1 } };",
      "const m = await import('./fs.js');\nconst p = await import('node:path');",
      "const { readFileSync } = process.getBuiltinModule('node:fs');",
      "import { createRequire } from 'node:module';\nconst { readFileSync } = createRequire(import.meta.url)('node:fs');",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('./fs').rmSync(a);",
      "process.getBuiltinModule('node:path').join(a, b);",
      // a mention only in a comment: no import, no call
      "// await import('node:fs')\nexport const x = 1;",
      "/* const { rm } = await import('fs'); */\nexport const x = 1;",
      "/**\n * Never `import { writeFile } from 'node:fs'` here.\n */\nexport const x = 1;",
      "import fs from 'node:fs';\n// fs.writeFileSync(a, b)\nfs.readFileSync(a);",
      "import { readFile } from 'node:fs/promises'; // not rm, not open\nconst rm = 1;",
      // false failures of the old scan: a parenthesised load, type-only imports, mentions in strings and types
      "(process.getBuiltinModule('fs')).readFileSync(a);",
      "import type { WriteStream } from 'node:fs';",
      "import { type WriteStream, readFileSync } from 'node:fs';",
      "import fs from 'node:fs';\ntype W = typeof fs.writeFileSync;\nlet w: typeof fs.rmSync;\nfs.readFileSync(a);",
      "const s = \"import { rm } from 'node:fs'\";",
      "const s = `${/* rm */ 1}`;\nimport { readFile } from 'node:fs/promises';",
      "import { createRequire as makeRequire } from 'node:module';\nmakeRequire(import.meta.url)('node:fs').readFileSync(a);",
      // the name `fs` as a property name or key is not the binding
      "import fs from 'node:fs';\nconst o = { fs: 1 };\no.fs;\nfs.readFileSync(a);",
      "const { promises: p } = require('node:fs');\np.readFile(a);",
      // loaders called directly with a literal specifier (a template literal without `${}` is one)
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('./x.js');",
      "require('./x.js');\nconst p = await import(`node:path`);",
      // `process.<identifier>`, also through an import of node:process
      "process.env.CI;\nprocess.exitCode = 2;\nprocess.stderr.write('x');\nprocess.getBuiltinModule?.('node:path');",
      "import proc from 'node:process';\nproc.argv;",
      // every READ_APIS name, and realpathSync.native
      "import { readFile, readFileSync, readdir, readdirSync, stat, statSync, lstat, lstatSync, realpath, realpathSync, existsSync, " +
        "access, accessSync, opendir, opendirSync, createReadStream, constants, promises, Dirent, Stats } from 'node:fs';",
      "import fs from 'node:fs';\nfs.realpathSync.native(p);\nfs.constants.R_OK;\nfs.promises.opendir(p);",
      // read calls with read-only options
      "import fs from 'node:fs';\nfs.readFileSync(p, 'utf8');\nfs.readFileSync(p, { encoding: 'utf8' });\n" +
        "fs.readdirSync(p, { withFileTypes: true });\nfs.realpathSync.native(p);\nfs.accessSync(p, fs.constants.R_OK);",
      "import { readFile } from 'node:fs';\nreadFile(p, (err, d) => d);",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, `utf8`);\nawait readFile(p);",
      // exporting data read through fs is fine
      "import { readFile } from 'node:fs/promises';\nexport const text = await readFile(p, 'utf8');",
      // node:module's allowed members, and node:process's default through a namespace import
      "import { createRequire, isBuiltin, builtinModules } from 'node:module';\nisBuiltin('fs');\nbuiltinModules.length;",
      "import mod from 'node:module';\nmod.isBuiltin('x');\nmod.builtinModules;\nmod.createRequire(import.meta.url)('./x.js');",
      "import * as P from 'node:process';\nP.default.env.CI;",
      // `eval` and `Function` as property names, and child_process, which the scan leaves to Plan 2's runner
      "const o = { eval: 1, Function: 2 };\no.eval;\nclass A { Function() {} }",
      "import { spawn } from 'node:child_process';",
      // a reserved name declared as what it already is: fs from an fs module, process from node:process
      "import process from 'node:process';\nprocess.env.CI;",
      "import { promises as fs } from 'node:fs';\nawait fs.readFile(p);",
      "const fs = process.getBuiltinModule('node:fs');\nfs.existsSync(p);",
      // re-exports that carry no loader
      "export { isBuiltin, builtinModules } from 'node:module';\nexport { env } from 'node:process';",
      "import M = require('node:module');\nM.isBuiltin('fs');\nimport P = require('node:process');\nP.env.CI;",
      // A5: type-only declarations and specifiers carry no runtime value
      "export { type Dirent } from 'node:fs';",
      "export type { Dirent, Stats } from 'node:fs';",
      "import type { Context } from 'node:vm';",
      "import { type Context } from 'node:vm';",
      "import type * as V from 'node:worker_threads';",
      "import type { Module } from 'node:module';\nexport type { Module };",
      "export type * from 'node:module';",
      "import fs from 'node:fs';\nexport type { fs };",
      "import * as fsp from 'node:fs/promises';\nexport { type fsp };",
      "import { readFile } from 'node:fs/promises';\nexport type { readFile };",
      "import type { X } from 'data:text/javascript,1';",
      "import type T = require('node:vm');",
      // A6: the safe read overloads: null or undefined options, a declared callback, async realpath.native
      "import fs from 'node:fs';\nfs.readFileSync(p, null);\nfs.readFileSync(p, undefined);",
      "import { readFile } from 'node:fs';\nfunction done(err, d) {}\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nconst done = (err, d) => d;\nreadFile(p, 'utf8', done);\nreadFile(p, done);",
      "import fs from 'node:fs';\nfs.realpath.native(p, 'utf8', done);\nfunction done() {}",
      "import { realpath } from 'node:fs';\nrealpath.native(p, (e, r) => r);",
      "import type { HeapInfo } from 'node:v8';",
      // TypeScript wrappers change no value: `as`, `!`, `satisfies` and `<T>x` are seen through
      "import fs from 'node:fs';\n(fs as typeof fs).readFileSync(a);",
      "import fs from 'node:fs';\nfs!.readFileSync(a);",
      "import fs from 'node:fs';\n(fs satisfies object).readFileSync(a);",
      "import fs from 'node:fs';\n(<typeof fs>fs).readFileSync(a);",
      "(process as NodeJS.Process).env.CI;",
    ];
    // a dynamic import() of an fs module fails the scan whatever it reads: static imports are the house style
    const dynamic = [
      "const { readdir } = await import('node:fs/promises');",
      "import('fs').then((m) => m.readFileSync(a));",
      "const fs = await import('fs');",
      'await import("node:fs");',
      "import ( 'fs/promises' )",
      'await import(`node:fs`);',
    ];
    for (const src of [...yes, ...dynamic]) expect(importsWriteApi(src), src).toBe(true);
    for (const src of no) expect(importsWriteApi(src), src).toBe(false);
    // the reason names the API and the list
    expect(scanWrites("import { mkdtempDisposable } from 'node:fs/promises';")).toBe(
      "line 1: `mkdtempDisposable` from node:fs isn't in READ_APIS");
    expect(scanWrites("import fs from 'node:fs';\nfs.rmSync(a);")).toBe("line 2: `rmSync` from node:fs isn't in READ_APIS: it writes");
    expect(scanWrites("import fs from 'node:fs';\nfs.readFileSync(p, { flag: 'w' });")).toBe(
      'line 2: `readFileSync` from node:fs called with the option `flag`: options may only be an encoding, or an object ' +
      'literal without flag, flags, mode, fs or spread');
    expect(scanWrites("export const fs = process.getBuiltinModule('node:fs');")).toBe(
      'line 1: exports `fs`, which holds fs, a loader or a function taken from fs');
    expect(scanWrites('function f(fs) {}')).toBe(
      "line 1: `fs` is a reserved name in src/: the scan matches it by name, not scope, so it can't be declared here");
    // A10: a name imported from fs and declared again says so
    expect(scanWrites("import { stat } from 'node:fs/promises';\nrows.map(({ stat }) => stat.size);")).toBe(
      'line 2: `stat` is imported from node:fs and declared again here; rename one');
    expect(scanWrites("import { readFile } from 'node:fs/promises';\nfunction f() { const readFile = 1; return readFile; }")).toBe(
      'line 2: `readFile` is imported from node:fs and declared again here; rename one');
    // LOADER_ALLOWLIST waives only the literal-specifier rule for import(), and nothing else
    const waived = { computedImport: true };
    expect(scanWrites('const m = await import(spec);', 'ts', waived)).toBe(null);
    expect(scanWrites('const m = await import(`./${x}.js`);\nm.default;', 'ts', waived)).toBe(null);
    for (const src of ["const m = await import(spec);\nimport { rmSync } from 'node:fs';", 'require(name);',
      "await import('node:fs');", "import fs from 'node:fs';\nfs.readFileSync(p, { flag: 'w' });", 'eval(spec);'])
      expect(scanWrites(src, 'ts', waived), src).not.toBe(null);
    expect(scanWrites('const m = await import(spec);')).not.toBe(null); // not waived
    // MODULE_HOOKS_ALLOWLIST waives only the named import registerHooks: any other file importing it still fails
    const hooks = "import { registerHooks } from 'node:module';\nregisterHooks({ resolve: (s, c, next) => next(s, c) });";
    expect(scanWrites(hooks)).toBe("line 1: `registerHooks` from node:module isn't one of createRequire, isBuiltin, builtinModules");
    expect(scanWrites(hooks, 'ts', { moduleHooks: true })).toBe(null);
    for (const src of ["import mod from 'node:module';\nmod.registerHooks({});", "import { register } from 'node:module';",
      "import { registerHooks, Module } from 'node:module';", "process.getBuiltinModule('node:module').registerHooks({});"])
      expect(scanWrites(src, 'ts', { moduleHooks: true }), src).not.toBe(null);
    expect(MODULE_HOOKS_ALLOWLIST).toEqual(['src/adapters/web/tool-guard.ts']);
    // semicolon-free code: the import clause must not run across two imports
    expect(importsWriteApi("import { readFile } from 'node:fs/promises'\nimport { rm } from './local'")).toBe(false);
    expect(importsWriteApi("import { x } from './local'\nimport { readFile } from 'node:fs/promises'\nconst rm = 1")).toBe(false);
    expect(importsWriteApi("import { a } from './a'\nimport { rm } from 'node:fs/promises'")).toBe(true);
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((f) => `src/${f.split('\\').join('/')}`)
      .filter((f) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && statSync(f).isFile());
    const langOf = (f: string): Lang => (f.endsWith('.tsx') ? 'tsx' : /\.[mc]?ts$/.test(f) ? 'ts' : 'js');
    for (const f of [...WRITE_ALLOWLIST, ...LOADER_ALLOWLIST, ...MODULE_HOOKS_ALLOWLIST]) expect(files, f).toContain(f);
    const failures = files.filter((f) => !WRITE_ALLOWLIST.includes(f))
      .map((f) => [f, scanWrites(readFileSync(f, 'utf8'), langOf(f), { computedImport: LOADER_ALLOWLIST.includes(f), moduleHooks: MODULE_HOOKS_ALLOWLIST.includes(f) })] as const)
      .filter(([, why]) => why !== null)
      .map(([f, why]) => `${f}: ${why}`);
    expect(failures).toEqual([]);
    // the scan still sees the one real writer, which the allowlist exempts
    expect(importsWriteApi(readFileSync('src/core/safe-fs.ts', 'utf8'))).toBe(true);
    // native.ts reads and hashes only through safe-fs: no open, no write
    expect(importsWriteApi(readFileSync('src/core/native.ts', 'utf8'))).toBe(false);
    // glob.ts only reads directories
    expect(importsWriteApi(readFileSync('src/core/glob.ts', 'utf8'))).toBe(false);
  });
  // A test's own `finally` doesn't run when it times out (vitest moves on and ends the worker), so a temp folder made
  // with a raw mkdtemp is left behind. Tests make them only through test/helpers/temp.ts, whose tempDir registers the
  // removal with vitest. The scan reads the parsed source: any identifier or property of that name counts (an import,
  // a call, `fs.<name>`), a mention in a string or a comment doesn't.
  it('makes temp folders in test/ only through test/helpers/temp.ts', () => {
    const TEMP_HELPER = 'test/helpers/temp.ts';
    const named = /^mkdte[m]p/; // mkdtemp, mkdtempSync, mkdtempDisposable, mkdtempDisposableSync
    const uses = (code: string, lang: Lang): number[] => {
      const lines: number[] = [];
      const visit = (node: Node) => {
        const hit = (node.type === 'Identifier' && named.test(String(node.name))) ||
          (node.type === 'MemberExpression' && node.computed && node.property?.type === 'Literal' && named.test(String(node.property.value)));
        if (hit) lines.push(code.slice(0, node.start).split('\n').length);
        for (const v of Object.values(node)) for (const child of Array.isArray(v) ? v : [v]) if (isNode(child)) visit(child);
      };
      visit(parseAst(code, { lang, sourceType: 'module' }) as unknown as Node);
      return [...new Set(lines)].sort((a, b) => a - b); // an import specifier is two identifiers on one line
    };
    // the scan itself: what it counts and what it doesn't
    expect(uses("import { mkdtemp } from 'node:fs/promises';", 'ts')).toEqual([1]);
    expect(uses("import fs from 'node:fs';\nfs.mkdtempSync(p);", 'ts')).toEqual([2]);
    expect(uses("import * as fs from 'node:fs';\nfs['mkdtemp'](p);", 'ts')).toEqual([2]);
    expect(uses("const s = 'mkdtemp'; // mkdtemp in a comment", 'ts')).toEqual([]);
    // test/ without its fixtures (test inputs, installed packages among them) or any node_modules
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const at = `${dir}/${e.name}`;
        if (e.isDirectory()) return at === 'test/fixtures' || e.name === 'node_modules' ? [] : walk(at);
        return e.isFile() && /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) && at !== TEMP_HELPER ? [at] : [];
      });
    const files = walk('test');
    expect(files).toContain('test/repo/hygiene.test.ts');
    const offenders = files.flatMap((f) => uses(readFileSync(f, 'utf8'), f.endsWith('.tsx') ? 'tsx' : /\.[mc]?ts$/.test(f) ? 'ts' : 'js').map((l) => `${f}:${l}`));
    expect(offenders).toEqual([]);
    expect(uses(readFileSync(TEMP_HELPER, 'utf8'), 'ts').length).toBeGreaterThan(0); // the helper is the one maker
  });

  it("credits spec §13's list item for item in CREDITS.md, and the same list in the README", () => {
    // test inputs for the phrase splitter
    expect(phrases('Google Labs — DESIGN.md format and CLI.')).toEqual(['Google Labs', 'DESIGN.md format', 'CLI']);
    expect(phrases('Prior art: Buoy, VoltAgent/awesome-design-md, Open Design.')).toEqual(['Prior art', 'Buoy', 'VoltAgent/awesome-design-md', 'Open Design']);
    const spec = specCredits();
    const credits = listItems(readFileSync('CREDITS.md', 'utf8'));
    expect(spec.length).toBeGreaterThan(0);
    expect(credits).toHaveLength(spec.length);
    spec.forEach((item, i) => {
      for (const phrase of phrases(item))
        expect(mentions(plain(credits[i]!), phrase), `CREDITS.md item ${i + 1} lacks ${JSON.stringify(phrase)}`).toBe(true);
    });
    // §13: 'with links and licences'
    for (const [i, item] of credits.entries()) expect(item, `CREDITS.md item ${i + 1}`).toMatch(/\]\(https:\/\/[^)]+\)/);
    expect(credits.join('\n')).toContain('(Apache-2.0');
    const readme = readFileSync('README.md', 'utf8');
    expect(readme).toContain('\n## Credits\n');
    const section = readme.slice(readme.indexOf('\n## Credits\n') + 1).split('\n## ')[0]!;
    expect(listItems(section)).toEqual(credits);
  });
  it('is MIT licensed to IZZY Agency', () => {
    expect(readFileSync('LICENSE', 'utf8')).toBe(MIT);
  });
});

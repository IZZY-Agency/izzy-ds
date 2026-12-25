// Whether the app has the Compose the kit's test sources need (issue #211): they import androidx.compose.ui.test.junit4.v2,
// which ui-test-junit4 has from COMPOSE_MIN.uiTest on. The kit adds that library with no version, so the app decides it.
// Read from the module's build file and the default version catalog, without a build, and never more than an `info`: a BOM,
// or a version on a dependency, is a floor and not what Gradle resolves. An app on an older BOM compiles the kit when any
// library brings a newer Compose UI, whose group constrains ui-test-junit4 to its own version. So the install, which refuses
// an Android Gradle plugin it reads as too old, refuses nothing here, and says it where it says what it can't tell: a next
// line.
// The kit's unit tests and its instrumented tests are judged apart, as the Android Gradle plugin 9.4.1 resolves them:
//   - the unit tests take the app's configurations and the test ones;
//   - the instrumented tests' runtime classpath takes only the androidTest ones, so an app BOM alone gives the kit's library
//     no version there. The plugin then pins what the app resolved: an older version there is raised to the app's, and a
//     newer one than the app's does not resolve.
import type { SetupNote } from '../../core/adapter.js';
import type { AppModule } from './app-needs.js';
import { blocksNamed, constraintsIn, declarationsIn, closeOf, type Declaration, type Token } from './gradle-script.js';
import { accessorOf, moduleOf, versionOf, type CatalogEntry, type TomlValue } from './install-catalog.js';
import type { ProjectFiles } from './install-io.js';
import { COMPOSE_MIN, type CatalogRef } from './install-project.js';

const UI_GROUP = 'androidx.compose.ui:';
const UI_TEST = `${UI_GROUP}ui-test-junit4`;
const BOM = 'androidx.compose:compose-bom';
/** What the kit needs, in words. */
export const COMPOSE_NEED = `${UI_TEST} ${COMPOSE_MIN.uiTest} or later, which the Compose BOM (${BOM}) has from ${COMPOSE_MIN.bom} on`;

type Kind = 'unit' | 'instrumented';
type From = 'app' | 'test' | 'androidTest' | 'any';
interface Reach {
  from: From;
  sure: boolean; // false: whether it reaches the selected variant's tests can't be told
}

/** One place that gives the module a version of Compose UI, or may. */
interface Given extends Reach {
  bom: boolean;
  taken: string; // where the module takes it: file and line
  file: string; // where its version is written
  line: number;
  what: string; // its group:name, or in words what could not be read
  read: boolean; // `what` is a group:name
  version: string | null;
  strict: boolean; // enforcedPlatform, strictly or `!!`: Gradle may keep it below a newer request
  enough: boolean | null; // null: can't be told
  why: string; // for null, in words
}

// Whether a version is the minimum or later. Null for all but three plain numbers, for Gradle orders 1.11 below 1.11.0 and
// 1.11.0.1 above it, and for a pre-release of the minimum.
function reaches(version: string | null, min: string, bom: boolean): boolean | null {
  const m = (bom ? /^(\d{4})\.(\d{2})\.(\d{2})()$/ : /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[A-Za-z][A-Za-z0-9.-]*)?$/).exec(version ?? '');
  if (m === null) return null;
  const want = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const part = Number(m[i + 1]);
    if (part !== want[i]) return part > want[i]!;
  }
  return m[4] === undefined || m[4] === '' ? true : null;
}

const lowerFirst = (s: string): string => `${s.slice(0, 1).toLowerCase()}${s.slice(1)}`;

// Which tests of the variant a configuration reaches: null for none of them. The source sets of freeDebug are main, debug,
// free and freeDebug, each with a test and an androidTest one (developer.android.com, "Configure build variants").
function reachOf(on: string, variant: string, tokens: Token[]): Reach | null {
  const m = /^(?:(androidTest|test)(?=[A-Z]))?(.*?)(?:[iI]mplementation|[aA]pi)$/.exec(on);
  if (m === null) return /^(testFixtures|screenshotTest)|^(?!test|androidTest).*[cC]ompileOnly$/.test(on) ? null : { from: 'any', sure: false };
  const from = (m[1] ?? 'app') as From;
  const set = lowerFirst(m[2]!);
  const flavours = lowerFirst(variant.replace(/debug$/i, ''));
  if (['', 'debug', variant, flavours].includes(set)) return { from, sure: true };
  if (/^(testFixtures|screenshotTest)|^release$|Release$/.test(set)) return null;
  const name = set.replace(/Debug$/, '');
  // a variant of several flavours does not tell their names, so one whose name is in it may be of it
  if (/[A-Z]/.test(flavours) && flavours.toLowerCase().includes(name.toLowerCase())) return { from, sure: false };
  const declared = ['productFlavors', 'buildTypes'].flatMap((b) => blocksNamed(tokens, b)).some((b) => tokens.slice(b.open, b.close).some((t) => (t.kind === 'string' ? t.value : t.text) === name));
  return declared ? null : { from, sure: false };
}

// The argument of `platform(…)`, `enforcedPlatform(…)` or `dependencies.platform(…)` at the start of `x`.
function platformArgument(x: Token[]): { arg: Token[]; enforced: boolean } | null {
  const p = x[0]?.text === 'dependencies' && x[1]?.text === '.' ? 2 : 0;
  if (!['platform', 'enforcedPlatform'].includes(x[p]?.text ?? '') || x[p + 1]?.text !== '(') return null;
  return { arg: x.slice(p + 2, closeOf(x, p + 1)), enforced: x[p]!.text === 'enforcedPlatform' };
}

// The platform of `val name = platform(…)` (Groovy: `def` or `Dependency name = …`), the form developer.android.com shows
// for a BOM that several configurations take. Null unless exactly one place sets the name.
function platformNamed(tokens: Token[], name: string): ReturnType<typeof platformArgument> {
  const set = tokens.flatMap((t, k) => (t.kind === 'ident' && t.text === name && tokens[k - 1]?.text !== '.' && tokens[k + 1]?.text === '=' ? [k + 2] : []));
  return set.length === 1 ? platformArgument(tokens.slice(set[0]!)) : null;
}

const librariesOf = (libs: CatalogRef | null): [string, CatalogEntry][] => [...(libs?.catalog.tables.libraries?.entries() ?? [])];

// The libraries that `libs.a.b` or `libs.bundles.a` names in the catalog; empty when izzy-ds can read none.
function catalogued(x: Token[], libs: CatalogRef | null): CatalogEntry[] {
  if (libs === null || x[0]?.text !== 'libs' || x.some((t, i) => (i % 2 === 0 ? t.kind !== 'ident' : t.text !== '.'))) return [];
  const parts = x.filter((_, i) => i % 2 === 0).slice(1).map((t) => t.text);
  const named = (accessor: string) => librariesOf(libs).filter(([key]) => accessorOf(key) === accessor).map(([, entry]) => entry);
  if (parts[0] !== 'bundles') return named(parts.join('.'));
  const bundle = [...(libs.catalog.tables.bundles?.entries() ?? [])].find(([key]) => accessorOf(key) === parts.slice(1).join('.'))?.[1].value;
  return (Array.isArray(bundle) ? bundle : []).flatMap((key) => named(accessorOf(String(key))));
}

/** A version as one place writes it: `text` is null when there is one that can't be read. */
interface Written {
  text: string | null;
  strict: boolean;
}

// `1.10.6!!` is strict (docs.gradle.org, "Declaring Versions and Ranges").
const written = (text: string): Written => (/^[^!]+!!$/.test(text) ? { text: text.slice(0, -2), strict: true } : { text, strict: text.includes('!!') });

// The version of a catalog entry, a rich one included; null when it has none.
function catalogVersion(libs: CatalogRef, entry: CatalogEntry): Written | null {
  const plain = versionOf(libs.catalog, entry);
  if (plain.text !== null) return written(plain.text);
  if (!plain.unreadable) return null;
  const isTable = (v: TomlValue | undefined): v is { [key: string]: TomlValue } => typeof v === 'object' && !Array.isArray(v);
  let v = isTable(entry.value) ? entry.value.version : undefined;
  if (isTable(v) && typeof v.ref === 'string') v = libs.catalog.tables.versions?.get(v.ref)?.value;
  if (!isTable(v)) return { text: null, strict: false };
  if (v.strictly !== undefined) return { text: typeof v.strictly === 'string' ? v.strictly : null, strict: true };
  return { text: typeof v.require === 'string' ? v.require : null, strict: false };
}

// What the block after a declaration changes: its version (`version { strictly("…") }`), or that it is no whole library.
function customised(tokens: Token[]): { version: Written | null; partial: boolean } {
  const call = (name: string) => tokens.findIndex((t, k) => t.kind === 'ident' && t.text === name && tokens[k - 1]?.text !== '.');
  const partial = tokens.some((t, k) => t.kind === 'ident' && ((t.text === 'artifact' && ['{', '('].includes(tokens[k + 1]?.text ?? '')) || t.text === 'isTransitive' || t.text === 'transitive'));
  const block = tokens.findIndex((t, k) => t.kind === 'ident' && t.text === 'version' && tokens[k + 1]?.text === '{');
  if (block < 0) return { version: null, partial };
  const [strictly, require] = [call('strictly'), call('require')];
  const at = strictly >= 0 ? strictly : require;
  const value = at < 0 ? undefined : tokens[tokens[at + 1]?.text === '(' ? at + 2 : at + 1];
  return { version: { text: (value?.kind === 'string' ? value.value : null) ?? null, strict: strictly >= 0 }, partial };
}

const MENTIONS = /^["']*androidx\.compose(:compose-bom|\.ui\b)|^["']+androidx\.compose["']+$/;

// What one statement gives of Compose UI's version: nothing when it is of another library, or reaches no test of the variant.
function givenBy({ moduleFile, moduleTokens, libs, variant }: AppModule, { on, args, line: onLine, tokens }: Declaration, constraint: boolean): Given[] {
  const reach = reachOf(on, variant, moduleTokens);
  if (reach === null || on === 'constraints') return [];
  const { version: own, partial } = customised(tokens);
  const at = { ...reach, taken: `${moduleFile}, line ${onLine}` };
  const unread = (what: string): Given => ({ ...at, bom: false, file: moduleFile, line: onLine, what, read: false, version: null, strict: false, enough: null, why: '' });
  const given = (what: string, version: Written | null, enforced: boolean, file: string, line: number, artifact = false): Given[] => {
    const bom = [BOM, `${BOM}-alpha`, `${BOM}-beta`].includes(what);
    if (!bom && !what.startsWith(UI_GROUP)) return [];
    const v = own ?? version;
    if (v === null && !bom) return []; // no version of its own: a BOM decides it
    const strict = enforced || v?.strict === true;
    const text = v?.text ?? null;
    let enough = reaches(text, bom ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest, bom);
    let why = text === null ? ', whose version izzy-ds cannot read' : '';
    // an alpha or beta BOM holds later libraries than the stable one of its date, so an earlier date decides nothing
    if (enough === false && bom && what !== BOM) enough = null;
    if (artifact || partial) [enough, why] = [null, `${why}, only an artifact or without its dependencies`];
    if (!reach.sure) [enough, why] = [null, `${why}, on ${on}, which izzy-ds cannot tell reaches these tests`];
    return [{ ...at, bom, file: own === null ? file : moduleFile, line: own === null ? line : onLine, what, read: true, version: text, strict, enough, why }];
  };
  let known = false; // every argument is a library izzy-ds can name
  const found = args.flatMap((x) => {
    const platform = platformArgument(x) ?? (x.length === 1 && x[0]!.kind === 'ident' ? platformNamed(moduleTokens, x[0]!.text) : null);
    const arg = platform?.arg ?? x;
    const enforced = platform?.enforced === true;
    if (arg.length === 1 && arg[0]!.kind === 'string') {
      const { value, text, line } = arg[0]!;
      if (value === null || value === undefined) {
        const what = /androidx\.compose(?::compose-bom(?:-alpha|-beta)?|\.ui:[A-Za-z0-9-]+)(?=:)/.exec(text)?.[0];
        return what === undefined ? [] : given(what, { text: null, strict: false }, enforced, moduleFile, line);
      }
      known = true;
      const [group, name, version, ...rest] = value.split(':');
      const artifact = rest.length > 0 || value.includes('@');
      return given(`${group}:${name?.split('@')[0]}`, version === undefined || version === '' ? null : written(version.split('@')[0]!), enforced, moduleFile, line, artifact);
    }
    const entries = catalogued(arg, libs);
    if (entries.length > 0) known = true;
    else if (platform !== null) return [unread(`platform(${arg.map((t) => t.text).join('')}), which izzy-ds cannot resolve and may be a Compose BOM`)];
    return entries.flatMap((entry) => {
      const what = moduleOf(entry);
      return what === null ? [] : given(what, catalogVersion(libs!, entry), enforced, libs!.file, versionOf(libs!.catalog, entry).line);
    });
  });
  if (found.length > 0 || known) return found;
  const set = tokens.findIndex((t) => t.text === '=');
  if (['val', 'def', 'Dependency'].includes(on) && set > 0 && platformNamed(moduleTokens, tokens[set - 1]!.text) !== null) return []; // read where it is taken
  if (constraint) return [unread('a constraint izzy-ds cannot read')];
  return tokens.some((t) => t.kind === 'string' && MENTIONS.test(t.text)) ? [unread('Compose in a form izzy-ds does not read')] : [];
}

const distinct = (all: string[]): string[] => [...new Set(all)];
const TESTS: Record<Kind, string> = { unit: 'unit', instrumented: 'instrumented' };

/** What the declarations that reach one kind of test decide. */
type Verdict = 'enough' | 'old' | 'missing' | 'disagree' | 'unknown';
function judge(kind: Kind, all: Given[]): { verdict: Verdict; of: Given[] } {
  const own = kind === 'unit' ? 'test' : 'androidTest';
  const of = all.filter((g) => ['app', own, 'any'].includes(g.from));
  const from = (f: From) => of.filter((g) => g.from === f);
  const app = from('app');
  const newer = of.filter((g) => g.enough === true);
  // a strict version below the minimum, or one that can't be read, may hold against any newer request
  if (newer.length > 0 && of.some((g) => g.strict && g.enough !== true)) return { verdict: 'disagree', of };
  if (kind === 'unit') {
    if (newer.length > 0) return { verdict: 'enough', of };
  } else {
    const versioned = from(own).filter((g) => g.read && g.sure);
    if (versioned.some((g) => g.enough === true && g.what === UI_TEST)) return { verdict: 'enough', of };
    if (app.some((g) => g.enough === true)) {
      if (versioned.length > 0) return { verdict: 'enough', of };
      if (from(own).length === 0 && from('any').length === 0) return { verdict: 'missing', of };
    } else if (newer.length > 0 && app.some((g) => g.enough === false)) return { verdict: 'disagree', of };
  }
  return { verdict: of.length > 0 && of.every((g) => g.enough === false) ? 'old' : 'unknown', of };
}

/** Who prints the note: the install says all it read, doctor, which is run again and again, one line where it read nothing. */
export type SaidBy = 'install' | 'doctor';

/** The notes on the Compose version: none when what was read is enough, or the module does not compile the kit's sources. */
export async function composeNotes(files: ProjectFiles, app: AppModule, by: SaidBy): Promise<SetupNote[]> {
  const { module, gradleRoot, moduleFile, moduleTokens, libs, libsUnread, variant } = app;
  if (!app.wired) return [];
  // the options take any text here, and a configuration's name is made of it
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(variant)) {
    return [{ status: 'info', message: `could not tell whether ${module} has the Compose the kit needs (${COMPOSE_NEED}): platforms.android.options.variant ${JSON.stringify(variant)} is not a variant's name.` }];
  }
  const all = [...declarationsIn(moduleTokens).flatMap((d) => givenBy(app, d, false)), ...constraintsIn(moduleTokens).flatMap((d) => givenBy(app, d, true))];
  const gradle = (await files.list(gradleRoot)).some((e) => !e.dir && e.name === 'gradlew') ? './gradlew' : 'gradle';
  // the unit tests' compiler reads the first; that the instrumented tests have no version at all shows only on the second
  const commandOf = (kind: Kind) =>
    `\`${gradle} ${module}:dependencyInsight --configuration ${variant}${kind === 'unit' ? 'UnitTestCompile' : 'AndroidTestRuntime'}Classpath --dependency ui-test-junit4 -P${kind === 'unit' ? '' : 'android.testInstrumentationRunnerArguments.'}izzyds.run=check\``;
  const place = (g: Given) => `${g.file}, line ${g.line}`;

  const note = (verdict: Exclude<Verdict, 'enough'>, kinds: Kind[], of: Given[]): string => {
    const tests = `${module}'s ${kinds.map((k) => TESTS[k]).join(' and ')} tests`;
    const run = `run ${kinds.map(commandOf).join(' and ')} in ${gradleRoot}`;
    const below = "with an older one the kit's own test files do not compile (`Unresolved reference 'v2'`)";
    // a version line several configurations take is said once, with each place that takes it
    const set = (g: Given) =>
      `${place(g)} ${g.read ? `sets ${g.what} to ${g.version ?? 'a version izzy-ds cannot read'}` : `has ${g.what}`}${g.strict ? ' strictly' : ''}` +
      (g.file === moduleFile ? '' : ` (taken at ${distinct(of.filter((o) => place(o) === place(g)).map((o) => o.taken)).join(' and ')})`);
    if (verdict === 'old') {
      const boms = of.filter((g) => g.bom);
      const old = boms.length > 0 ? boms : of;
      const min = boms.length > 0 ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest;
      return (
        `${distinct(old.map(set)).join('; ')}, and for ${tests} the kit needs ${COMPOSE_NEED}: ${below}. ` +
        `Change ${distinct(old.map((g) => `${g.version} to ${min} or later in ${place(g)}`)).join(', and ')}. ` +
        `It is enough as it is only when another dependency of ${module} brings a newer Compose UI, which only a build tells: ${run}.`
      );
    }
    if (verdict === 'missing') {
      return (
        `nothing izzy-ds read gives ${tests} a version of ${UI_TEST}, which the kit adds without one: the app's (${distinct(of.map(set)).join('; ')}) does not reach their runtime classpath. ` +
        `Add \`androidTestImplementation(platform(<the app's Compose BOM>))\` to the dependencies block of ${moduleFile}, unless a convention plugin does: ${run}.`
      );
    }
    if (verdict === 'disagree') {
      return `${distinct(of.map(set)).join('; ')}: they disagree, and only a build tells which one ${tests} get. The kit needs ${COMPOSE_NEED}: ${below}. To see it, ${run}; then make them agree on a version that is new enough.`;
    }
    if (of.length === 0 && libsUnread === null && by === 'doctor') {
      return `${run}, and check that each shows ${UI_TEST} ${COMPOSE_MIN.uiTest} or later (Compose BOM ${COMPOSE_MIN.bom} or later): izzy-ds found no Compose version in ${moduleFile}.`;
    }
    const why =
      of.length > 0
        ? distinct(of.map((g) => `${g.taken} has ${g.what}${g.version === null ? '' : ` ${g.version}`}${g.why}`))
        : [
            `izzy-ds read ${moduleFile}${libs === null ? '' : ` and ${libs.file}`}, and found no Compose BOM and no version of Compose UI in the module's dependencies`,
            ...librariesOf(libs)
              .filter(([, entry]) => moduleOf(entry) === BOM)
              .map(([, entry]) => versionOf(libs!.catalog, entry))
              .map((v) => `${libs!.file}, line ${v.line} has the Compose BOM${v.text === null ? '' : ` ${v.text}`}, and nothing izzy-ds read gives it to ${module}`),
          ];
    return (
      `could not tell whether ${tests} have the Compose the kit needs (${COMPOSE_NEED}; ${below}): ${[...why, ...(libsUnread === null ? [] : [libsUnread])].join('; ')}. ` +
      `A convention plugin, another build file or a library may set it, which only a build tells: ${run}. If it shows one older than ${COMPOSE_MIN.uiTest}, raise the Compose BOM to ${COMPOSE_MIN.bom} or later.`
    );
  };

  const [unit, instrumented] = [judge('unit', all), judge('instrumented', all)];
  const judged: { verdict: Verdict; kinds: Kind[]; of: Given[] }[] =
    unit.verdict === instrumented.verdict
      ? [{ verdict: unit.verdict, kinds: ['unit', 'instrumented'], of: all }]
      : [{ ...unit, kinds: ['unit'] }, { ...instrumented, kinds: ['instrumented'] }];
  return judged.flatMap(({ verdict, kinds, of }) => (verdict === 'enough' ? [] : [{ status: 'info' as const, message: note(verdict, kinds, of) }]));
}

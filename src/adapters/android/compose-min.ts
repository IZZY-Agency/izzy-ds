// Whether the app has the Compose the kit's test sources need (issue #211): they import androidx.compose.ui.test.junit4.v2,
// which ui-test-junit4 has from COMPOSE_MIN.uiTest on. The kit adds that library with no version, so the app decides it.
// Read from the module's build file and the default version catalog, without a build, and never more than an `info`: a BOM,
// or a version on a dependency, is a floor and not what Gradle resolves. An app on an older BOM compiles the kit when any
// library brings a newer Compose UI, whose group constrains ui-test-junit4 to its own version. So the install, which refuses
// an Android Gradle plugin it reads as too old, refuses nothing here, and says it where it says what it can't tell: a next
// line.
// The reader does not work out which declaration Gradle lets win. What reaches a test classpath is plain (an ordinary
// dependency or platform with one whole version) or special (a constraint, a strict or rich version, an enforced platform,
// or what can't be read), and for the unit tests and the instrumented tests apart:
//   - a plain version that is new enough, and nothing special: nothing to say;
//   - every plain version too old, and nothing special: the line to change;
//   - all else: could not tell, each special declaration by its line, and the Gradle command that shows the answer.
// The unit tests take the app's configurations and the test ones. The instrumented tests' runtime classpath takes only the
// androidTest ones, on which the Android Gradle plugin (9.4.1, measured) pins what the app resolved: so an app BOM alone
// gives the kit's library no version there, and a version there that is newer than the app's is not one to count on.
import type { SetupNote } from '../../core/adapter.js';
import type { AppModule } from './app-needs.js';
import { blocksNamed, closureCalls, constraintsIn, declarationsIn, closeOf, mentions, type Declaration, type Token } from './gradle-script.js';
import { accessorOf, moduleOf, versionOf, type CatalogEntry } from './install-catalog.js';
import type { ProjectFiles } from './install-io.js';
import { COMPOSE_MIN, VARIANT_SHAPERS, type CatalogRef } from './install-project.js';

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
interface Given {
  from: From;
  bom: boolean;
  taken: string; // where the module takes it: file and line
  file: string; // where its version is written
  line: number;
  what: string; // its group:name, or in words what could not be read
  version: string | null;
  newer: boolean; // a plain version, the minimum or later
  special: string | null; // why it decides nothing by itself, in words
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
  if (/^(testFixtures|screenshotTest)(?=[A-Z])/.test(on)) return null; // source sets of their own, not `test` ones
  const m = /^(?:(androidTest|test)(?=[A-Z]))?(.*?)(?:[iI]mplementation|[aA]pi)$/.exec(on);
  if (m === null) return /^(?!test|androidTest).*[cC]ompileOnly$/.test(on) ? null : { from: 'any', sure: false };
  const from = (m[1] ?? 'app') as From;
  const set = lowerFirst(m[2]!);
  const flavours = lowerFirst(variant.replace(/debug$/i, ''));
  if (['', 'debug', variant, flavours].includes(set)) return { from, sure: true };
  if (/^release$|Release$/.test(set)) return null;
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

// What the block after a declaration, or the constraints block around it, makes of its version: null for nothing.
function specialBlock(tokens: Token[], constraint: boolean): string | null {
  const has = (name: string, ...then: string[]) => tokens.some((t, k) => t.kind === 'ident' && t.text === name && then.includes(tokens[k + 1]?.text ?? ''));
  if (constraint) return 'in a constraint';
  if (has('version', '{')) return 'with a version block';
  return closureCalls({ tokens }, 'artifact') || has('isTransitive', '=') || has('transitive', '=') ? 'only an artifact or without its dependencies' : null;
}

const MENTIONS = /^["']*androidx\.compose(:compose-bom|\.ui\b)|^["']+androidx\.compose["']+$/;

// What one statement gives of Compose UI's version: nothing when it is of another library, or reaches no test of the variant.
function givenBy({ moduleFile, moduleTokens, libs, variant }: AppModule, { on, args, line: onLine, tokens }: Declaration, constraint: boolean): Given[] {
  const reach = reachOf(on, variant, moduleTokens);
  if (reach === null || on === 'constraints') return [];
  const block = specialBlock(tokens, constraint);
  const at = { from: reach.from, taken: `${moduleFile}, line ${onLine}` };
  const unread = (what: string): Given => ({ ...at, bom: false, file: moduleFile, line: onLine, what, version: null, newer: false, special: 'which izzy-ds cannot read' });
  // `version` is null for none, and `unread` says there is one that is not a plain string
  const given = (what: string, version: string | null, isUnread: boolean, enforced: boolean, file: string, line: number, artifact = false): Given[] => {
    const bom = [BOM, `${BOM}-alpha`, `${BOM}-beta`].includes(what);
    if (!bom && !what.startsWith(UI_GROUP)) return [];
    if (version === null && !isUnread && !bom && block !== 'with a version block') return []; // no version of its own: a BOM decides it
    const newer = reaches(version, bom ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest, bom);
    const special =
      !reach.sure ? `on ${on}, which izzy-ds cannot tell reaches these tests`
      : enforced ? 'enforced'
      : artifact ? 'only an artifact or without its dependencies'
      : block !== null ? block
      : newer === null ? 'whose version izzy-ds cannot read as one plain version'
      : newer === false && bom && what !== BOM ? 'whose libraries are later than those of the stable BOM of its date'
      : null;
    return [{ ...at, bom, file, line, what, version, newer: newer === true, special }];
  };
  let known = false; // an argument is a library izzy-ds can name
  const found = args.flatMap((x) => {
    const platform = platformArgument(x) ?? (x.length === 1 && x[0]!.kind === 'ident' ? platformNamed(moduleTokens, x[0]!.text) : null);
    const arg = platform?.arg ?? x;
    const enforced = platform?.enforced === true;
    if (arg.length === 1 && arg[0]!.kind === 'string') {
      const { value, text, line } = arg[0]!;
      if (value === null || value === undefined) {
        const what = /androidx\.compose(?::compose-bom(?:-alpha|-beta)?|\.ui:[A-Za-z0-9-]+)(?=:)/.exec(text)?.[0];
        if (what !== undefined) return given(what, null, true, enforced, moduleFile, line);
      } else {
        known = true;
        const [group, name, version, ...rest] = value.split('@')[0]!.split(':');
        return given(`${group}:${name}`, version === undefined || version === '' ? null : version, false, enforced, moduleFile, line, rest.length > 0 || value.includes('@'));
      }
    }
    const entries = catalogued(arg, libs);
    if (entries.length > 0) known = true;
    else if (platform !== null) return [unread(`${enforced ? 'enforcedPlatform' : 'platform'}(${arg.map((t) => t.text).join('')})`)];
    return entries.flatMap((entry) => {
      const what = moduleOf(entry);
      const v = versionOf(libs!.catalog, entry);
      return what === null ? [] : given(what, v.text, v.unreadable, enforced, libs!.file, v.line);
    });
  });
  if (found.length > 0 || known) return found;
  const set = tokens.findIndex((t) => t.text === '=');
  if (['val', 'def', 'Dependency'].includes(on) && set > 0 && platformNamed(moduleTokens, tokens[set - 1]!.text) !== null) return []; // read where it is taken
  if (constraint) return [unread('a constraint')];
  return tokens.some((t) => t.kind === 'string' && MENTIONS.test(t.text)) ? [unread('a mention of Compose')] : [];
}

const distinct = (all: string[]): string[] => [...new Set(all)];

/** What the declarations that reach one kind of test decide (the header). `add`: the instrumented tests have none of their own. */
type Verdict = 'silence' | 'change' | 'add' | 'could not tell';
function judge(kind: Kind, all: Given[]): { verdict: Verdict; of: Given[] } {
  const own = kind === 'unit' ? 'test' : 'androidTest';
  const of = all.filter((g) => ['app', own, 'any'].includes(g.from));
  if (of.length === 0 || of.some((g) => g.special !== null)) return { verdict: 'could not tell', of };
  if (of.every((g) => !g.newer)) return { verdict: 'change', of };
  if (kind === 'unit') return { verdict: 'silence', of };
  if (!of.some((g) => g.from === 'app' && g.newer)) return { verdict: 'could not tell', of };
  return { verdict: of.some((g) => g.from === own) ? 'silence' : 'add', of };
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

  // the command for each kind: the unit tests' compiler reads the one classpath, and that the instrumented tests have no
  // version at all shows only on the other. Flavours leave <variant>AndroidTest there; the other shapers may not
  // no gap to say here: it only picks the wrapper or an installed Gradle for the command, and the settings were read there
  const gradle = (await files.list(gradleRoot, [])).some((e) => !e.dir && e.name === 'gradlew') ? './gradlew' : 'gradle';
  const insight = (configuration: string, run: string) => `\`${gradle} ${module}:dependencyInsight --configuration ${configuration} --dependency ui-test-junit4 -P${run}=check\``;
  const shaper = VARIANT_SHAPERS.find((name) => !['productFlavors', 'flavorDimensions'].includes(name) && mentions(moduleTokens, name).length > 0);
  const commandOf = (kind: Kind): string => {
    if (kind === 'unit') return insight(`${variant}UnitTestCompileClasspath`, 'izzyds.run');
    const run = 'android.testInstrumentationRunnerArguments.izzyds.run';
    if (shaper === undefined) return insight(`${variant}AndroidTestRuntimeClasspath`, run);
    return `(${moduleFile} uses ${shaper}, which may change the instrumented tests' variant: \`${gradle} ${module}:tasks --all\` lists it as connected<Variant>AndroidTest) ${insight('<variant>AndroidTestRuntimeClasspath', run)}`;
  };

  const note = (verdict: Exclude<Verdict, 'silence'>, kinds: Kind[], of: Given[]): string => {
    const tests = `${module}'s ${kinds.join(' and ')} tests`;
    const run = `run ${kinds.map(commandOf).join(' and ')} in ${gradleRoot}`;
    const below = "with an older one the kit's own test files do not compile (`Unresolved reference 'v2'`)";
    const place = (g: Given) => `${g.file}, line ${g.line}`;
    // a version line several configurations take is said once, with each place that takes it
    const set = (g: Given) =>
      `${place(g)} sets ${g.what} to ${g.version}` + (g.file === moduleFile ? '' : ` (taken at ${distinct(of.filter((o) => place(o) === place(g)).map((o) => o.taken)).join(' and ')})`);
    if (verdict === 'change') {
      const boms = of.filter((g) => g.bom);
      const old = boms.length > 0 ? boms : of;
      const min = boms.length > 0 ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest;
      return (
        `${distinct(old.map(set)).join('; ')}, and for ${tests} the kit needs ${COMPOSE_NEED}: ${below}. ` +
        `Change ${distinct(old.map((g) => `${g.version} to ${min} or later in ${place(g)}`)).join(', and ')}. ` +
        `It is enough as it is only when another dependency of ${module} brings a newer Compose UI, which only a build tells: ${run}.`
      );
    }
    if (verdict === 'add') {
      const line = of.some((g) => g.bom && g.newer) ? "`androidTestImplementation(platform(<the app's Compose BOM>))`" : `\`androidTestImplementation(platform("${BOM}:${COMPOSE_MIN.bom}"))\` or a later BOM`;
      return (
        `nothing izzy-ds read gives ${tests} a version of ${UI_TEST}, which the kit adds without one: the app's (${distinct(of.map(set)).join('; ')}) does not reach their runtime classpath. ` +
        `Add ${line} to the dependencies block of ${moduleFile}, unless a convention plugin does: ${run}.`
      );
    }
    const see = `${run}, and check that ${kinds.length > 1 ? 'each' : 'it'} shows ${UI_TEST} ${COMPOSE_MIN.uiTest} or later`;
    if (of.length === 0 && libsUnread === null && by === 'doctor') return `${see} (Compose BOM ${COMPOSE_MIN.bom} or later): izzy-ds found no Compose version in ${moduleFile}.`;
    const why =
      of.length > 0
        ? distinct([...of.filter((g) => g.special !== null), ...of.filter((g) => g.special === null)].map((g) => `${g.taken} has ${g.what}${g.version === null ? '' : ` ${g.version}`}${g.special === null ? '' : `, ${g.special}`}`))
        : [
            `izzy-ds read ${moduleFile}${libs === null ? '' : ` and ${libs.file}`}, and found no Compose BOM and no version of Compose UI in the module's dependencies`,
            ...librariesOf(libs)
              .filter(([, entry]) => moduleOf(entry) === BOM)
              .map(([, entry]) => versionOf(libs!.catalog, entry))
              .map((v) => `${libs!.file}, line ${v.line} has the Compose BOM${v.text === null ? '' : ` ${v.text}`}, and nothing izzy-ds read gives it to ${module}`),
          ];
    return `could not tell whether ${tests} have the Compose the kit needs (${COMPOSE_NEED}; ${below}): ${[...why, ...(libsUnread === null ? [] : [libsUnread])].join('; ')}. Only a build tells what they get: ${see}.`;
  };

  const [unit, instrumented] = [judge('unit', all), judge('instrumented', all)];
  const judged: { verdict: Verdict; kinds: Kind[]; of: Given[] }[] =
    unit.verdict === instrumented.verdict
      ? [{ verdict: unit.verdict, kinds: ['unit', 'instrumented'], of: all }]
      : [{ ...unit, kinds: ['unit'] }, { ...instrumented, kinds: ['instrumented'] }];
  return judged.flatMap(({ verdict, kinds, of }) => (verdict === 'silence' ? [] : [{ status: 'info' as const, message: note(verdict, kinds, of) }]));
}

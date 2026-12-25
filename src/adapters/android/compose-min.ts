// Whether the app has the Compose the kit's test sources need (issue #211): they import androidx.compose.ui.test.junit4.v2,
// which ui-test-junit4 has from COMPOSE_MIN.uiTest on. The kit adds that library with no version, so the app decides it.
// Read from the module's build file and the default version catalog, without a build, and never more than an `info`: a BOM,
// or a version on a dependency, is a floor and not what Gradle resolves. An app on an older BOM compiles the kit when any
// library brings a newer Compose UI, whose group constrains ui-test-junit4 to its own version. So the install, which refuses
// an Android Gradle plugin it reads as too old, refuses nothing here, and says it where it says what it can't tell: a next
// line.
import type { SetupNote } from '../../core/adapter.js';
import type { AppModule } from './app-needs.js';
import { closeOf, declarationsIn, type Token } from './gradle-script.js';
import { accessorOf, moduleOf, versionOf, type CatalogEntry } from './install-catalog.js';
import { COMPOSE_MIN, type CatalogRef } from './install-project.js';

const UI_GROUP = 'androidx.compose.ui:';
const UI_TEST = `${UI_GROUP}ui-test-junit4`;
const BOM = 'androidx.compose:compose-bom';
/** What the kit needs, in words. */
export const COMPOSE_NEED = `${UI_TEST} ${COMPOSE_MIN.uiTest} or later, which the Compose BOM (${BOM}) has from ${COMPOSE_MIN.bom} on`;

type Reach = 'app' | 'test' | 'androidTest' | 'elsewhere';

/** One place that gives the module a version of Compose UI, or may. */
interface Given {
  reach: Reach;
  bom: boolean;
  taken: string; // where the module takes it: file and line
  file: string; // where its version is written
  line: number;
  what: string; // its group:name, or in words what could not be resolved
  version: string | null;
  enough: boolean | null; // null: can't be told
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

function reachOf(on: string, variant: string): Reach {
  const flavours = variant.replace(/Debug$/, '');
  if (['implementation', 'api', ...['debug', variant, flavours].flatMap((p) => [`${p}Implementation`, `${p}Api`])].includes(on)) return 'app';
  if (on === 'testImplementation' || on === 'testDebugImplementation') return 'test';
  return on === 'androidTestImplementation' || on === 'androidTestDebugImplementation' ? 'androidTest' : 'elsewhere';
}

// The argument of `platform(…)`, `enforcedPlatform(…)` or `dependencies.platform(…)` at the start of `x`.
function platformArgument(x: Token[]): Token[] | null {
  const p = x[0]?.text === 'dependencies' && x[1]?.text === '.' ? 2 : 0;
  if (!['platform', 'enforcedPlatform'].includes(x[p]?.text ?? '') || x[p + 1]?.text !== '(') return null;
  return x.slice(p + 2, closeOf(x, p + 1));
}

// The platform of `val name = platform(…)` (Groovy: `def` or `Dependency name = …`), the form developer.android.com shows
// for a BOM that several configurations take. Null unless exactly one place sets the name.
function platformNamed(tokens: Token[], name: string): Token[] | null {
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

// What one argument of a configuration gives of Compose UI's version.
function givenBy({ moduleFile, moduleTokens, libs, variant }: AppModule, x: Token[], on: string, onLine: number): Given[] {
  const platform = platformArgument(x) ?? (x.length === 1 && x[0]!.kind === 'ident' ? platformNamed(moduleTokens, x[0]!.text) : null);
  const arg = platform ?? x;
  const at = { reach: reachOf(on, variant), taken: `${moduleFile}, line ${onLine}` };
  const given = (what: string, version: string | null, unread: boolean, file: string, line: number): Given[] => {
    const bom = [BOM, `${BOM}-alpha`, `${BOM}-beta`].includes(what);
    if (!bom && !what.startsWith(UI_GROUP)) return [];
    if (version === null && !unread && !bom) return []; // no version of its own: a BOM decides it
    const enough = reaches(version, bom ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest, bom);
    // an alpha or beta BOM holds later libraries than the stable one of its date, so an earlier date decides nothing
    return [{ ...at, bom, file, line, what, version, enough: enough === false && bom && what !== BOM ? null : enough }];
  };
  if (arg.length === 1 && arg[0]!.kind === 'string') {
    const { value, text, line } = arg[0]!;
    if (value === null || value === undefined) {
      const what = /androidx\.compose(?::compose-bom(?:-alpha|-beta)?|\.ui:[A-Za-z0-9-]+)(?=:)/.exec(text)?.[0];
      return what === undefined ? [] : given(what, null, true, moduleFile, line);
    }
    const [group, name, version] = value.split(':');
    return given(`${group}:${name}`, version ?? null, false, moduleFile, line);
  }
  const entries = catalogued(arg, libs);
  if (platform !== null && entries.length === 0) {
    const what = `platform(${arg.map((t) => t.text).join('')}), which izzy-ds cannot resolve and may be a Compose BOM`;
    return [{ ...at, bom: true, file: moduleFile, line: onLine, what, version: null, enough: null }];
  }
  return entries.flatMap((entry) => {
    const what = moduleOf(entry);
    const v = versionOf(libs!.catalog, entry);
    return what === null ? [] : given(what, v.text, v.unreadable, libs!.file, v.line);
  });
}

const distinct = (all: string[]): string[] => [...new Set(all)];

/** The note on the Compose version, or null when what was read is enough, or the module does not compile the kit's sources. */
export function composeNote(app: AppModule): SetupNote | null {
  const { module, moduleFile, moduleTokens, libs, libsUnread, variant } = app;
  if (!app.wired) return null;
  const all = declarationsIn(moduleTokens).flatMap(({ on, args, line }) => (/^release/.test(on) ? [] : args.flatMap((x) => givenBy(app, x, on, line))));
  const enoughOn = (reach: Reach) => all.some((g) => g.reach === reach && g.enough === true);
  if (enoughOn('app') || (enoughOn('test') && enoughOn('androidTest'))) return null;

  const below = "with an older one the kit's own test files do not compile (`Unresolved reference 'v2'`)";
  const check = `Gradle's \`${module}:dependencies --configuration ${variant}RuntimeClasspath\` shows the version of ${UI_GROUP}ui, and ${UI_TEST} is never older than that`;
  if (all.length > 0 && all.every((g) => g.enough === false)) {
    const boms = all.filter((g) => g.bom);
    const old = boms.length > 0 ? boms : all;
    const min = boms.length > 0 ? COMPOSE_MIN.bom : COMPOSE_MIN.uiTest;
    // a version line several configurations take is said once, with each place that takes it
    const takers = (g: Given) => distinct(old.filter((o) => o.file === g.file && o.line === g.line).map((o) => o.taken));
    const sets = distinct(old.map((g) => `${g.file}, line ${g.line} sets ${g.what} to ${g.version}${g.file === moduleFile ? '' : ` (taken at ${takers(g).join(' and ')})`}`));
    const change = distinct(old.map((g) => `${g.version} to ${min} or later in ${g.file}, line ${g.line}`));
    return {
      status: 'info',
      message:
        `${sets.join('; ')}, and the kit needs ${COMPOSE_NEED}: ${below}. Change ${change.join(', and ')}. ` +
        `It is enough as it is only when another dependency of ${module} brings a newer Compose UI, which only a build tells: ${check}.`,
    };
  }
  const why =
    all.length > 0
      ? distinct(all.map((g) => `${g.taken} has ${g.what}${g.version !== null ? ` ${g.version}` : g.what.startsWith('platform(') ? '' : ', whose version izzy-ds cannot read'}${g.reach === 'elsewhere' ? `, on a configuration izzy-ds does not follow` : ''}`))
      : [
          `izzy-ds read ${moduleFile}${libs === null ? '' : ` and ${libs.file}`}, and found no Compose BOM and no version of Compose UI in the module's dependencies`,
          ...librariesOf(libs)
            .filter(([, entry]) => moduleOf(entry) === BOM)
            .map(([, entry]) => versionOf(libs!.catalog, entry))
            .map((v) => `${libs!.file}, line ${v.line} has the Compose BOM${v.text === null ? '' : ` ${v.text}`}, and nothing izzy-ds read gives it to ${module}`),
        ];
  return {
    status: 'info',
    message:
      `could not tell whether ${module} has the Compose the kit needs (${COMPOSE_NEED}; ${below}): ${[...why, ...(libsUnread === null ? [] : [libsUnread])].join('; ')}. ` +
      `A convention plugin, another build file or a library may set it, which only a build tells: ${check}. If it is older than ${COMPOSE_MIN.uiTest}, raise the Compose BOM to ${COMPOSE_MIN.bom} or later.`,
  };
}

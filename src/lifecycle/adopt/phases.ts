// The phases of `izzy-ds adopt` and the flags each takes, in one table (review D08): adopt.ts validates against it and
// builds its help from it, the wire plan's next steps and every recovery that names a setup command render from it
// (setupLine, setupRetry), so a flag or role is accepted, documented and suggested in one place.
import type { Platform } from '../../core/types.js';
import { printedWord, printShell } from '../shell.js';
import { PREFIX_FLAG, PREFIX_SENTENCE } from '../prefix.js';
import { A11Y_LEVELS, ROLES, SCAFFOLD_REQUIRED } from '../scaffold-flags.js';
import type { AgentId } from '../plan/types.js';

export type SetupFlag = 'role' | 'locales' | 'sourceLocale' | 'a11y' | 'prefix' | 'owners' | 'outputs' | 'agents' | 'platforms' | 'packageDir';
export type AdoptPhase = 'scan' | 'propose' | 'wire' | 'import' | 'home' | 'baseline' | 'level';

export const ADOPT_PHASES: Record<AdoptPhase, { flag: string | null; takes: readonly string[]; roles?: readonly (typeof ROLES)[number][]; required?: readonly SetupFlag[] }> = {
  scan: { flag: null, takes: [] },
  propose: { flag: '--propose', takes: [] },
  wire: { flag: '--wire', takes: ['agents', 'platforms', 'packageDir'] },
  // a consumer is set up with --home, which names its home; --import is for the repository that holds the design system
  import: { flag: '--import', takes: ['role', 'locales', 'sourceLocale', 'a11y', 'prefix', 'owners', 'outputs', 'agents', 'platforms', 'packageDir', 'option'], roles: ['home', 'both'], required: ['role', 'locales', 'sourceLocale', 'a11y'] },
  // a consumer builds no token outputs (its home does) and its role is fixed: no --role, no --outputs
  home: { flag: '--home', takes: ['locales', 'sourceLocale', 'a11y', 'prefix', 'owners', 'agents', 'platforms', 'packageDir', 'option'], roles: ['consumer'], required: ['locales', 'sourceLocale', 'a11y'] },
  baseline: { flag: '--baseline', takes: ['reason'] },
  level: { flag: '--level', takes: ['reason'] },
};

export const flagOf = (option: string): string => `--${option.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/** "with --import or --home": the phases that take `option`, for its help line. */
export function phasesTaking(option: string): string {
  const flags = Object.values(ADOPT_PHASES).filter((p) => p.takes.includes(option) && p.flag !== null).map((p) => p.flag!);
  return `with ${flags.length > 1 ? `${flags.slice(0, -1).join(', ')} or ${flags.at(-1)}` : flags[0]}`;
}

const placeholder = (phase: 'import' | 'home', option: SetupFlag): string => {
  if (option === 'role') return `<${ADOPT_PHASES[phase].roles!.join('|')}>`;
  if (option === 'a11y') return `<${A11Y_LEVELS.join('|')}>`;
  return SCAFFOLD_REQUIRED.find((f) => f.option === option)!.placeholder;
};

/** `<cli> adopt --import --role <home|both> …` (or `--home <url>#<ref> …`) with each required flag's placeholder. */
export function setupLine(cli: string, phase: 'import' | 'home', extra = ''): string {
  const head = phase === 'home' ? '--home <url>#<ref>' : '--import';
  return `${cli} adopt ${head}${extra} ${ADOPT_PHASES[phase].required!.map((o) => `${flagOf(o)} ${placeholder(phase, o)}`).join(' ')}`;
}

export interface SetupValues {
  role: string;
  locales: string[];
  sourceLocale: string;
  a11y: string;
  prefix?: string;
  owners?: string[];
  home?: string;
  outputs?: Platform[];
  agents?: AgentId[];
  platforms?: Platform[];
  packageDir?: string;
  options?: readonly string[]; // each --option as given, <platform>.<key>=<value> (issue #143)
}
// Issue #154. Invariant: an argument is one word of the shell the launcher is printed for (printShell), equal to the value.
// A POSIX shell also takes `, : #` (and `=` after the command's name) inside a word as they are; PowerShell reads a leading
// `@` or `#` as syntax and, for a script (not a native program), a bare comma as an array, so there each is quoted (psWord).
// Limit: PowerShell hands a `.cmd` launcher its arguments through cmd.exe as one raw string, in every version (about_Parsing:
// 5.1 always, 7.3 and later for `.cmd`), so a `"` inside a value is right for PowerShell and may still not reach izzy-ds.
const bare = (s: string, plain: RegExp) => (printShell() === 'posix' && plain.test(s) ? s : printedWord(s));
/** One value of a printed setup command, for the reader's shell. */
export const setupWord = (s: string): string => bare(s, /^[A-Za-z0-9@+._/,:#-]+$/);
/** `--option <platform>.<key>=<value>`, its value one word of the reader's shell. */
export const optionArg = (text: string): string => `--option ${bare(text, /^[A-Za-z0-9@+._/,:#=-]+$/)}`;

/**
 * The setup command that runs again with `values` (review D07): `<cli> init --scaffold …` or `<cli> adopt --import …` /
 * `<cli> adopt --home <url>#<ref> …`, with every flag the run was given, so the retry a message prints works as it is.
 * `values.home` must have passed parseHomeSpec (no credentials).
 */
export function setupRetry(cli: string, mode: 'init' | 'adopt', values: SetupValues): string {
  const consumerAdopt = mode === 'adopt' && values.home !== undefined;
  const head = mode === 'init' ? 'init --scaffold' : consumerAdopt ? `adopt --home ${setupWord(values.home!)}` : 'adopt --import';
  const parts: string[] = [];
  const add = (option: string, value: string | undefined) => {
    if (value !== undefined) parts.push(`${flagOf(option)} ${setupWord(value)}`);
  };
  if (!consumerAdopt) add('role', values.role);
  add('locales', values.locales.join(','));
  add('sourceLocale', values.sourceLocale);
  add('a11y', values.a11y);
  add('prefix', values.prefix);
  add('owners', values.owners?.join(','));
  if (mode === 'init' && values.home !== undefined) add('home', values.home);
  if (values.role !== 'consumer' && !consumerAdopt) add('outputs', values.outputs?.join(',')); // a consumer takes no --outputs
  add('agents', values.agents?.join(','));
  add('platforms', values.platforms?.join(','));
  add('packageDir', values.packageDir);
  // each once (review codex-1 #10): planSetup keeps one of an option given twice, and so does every retry it prints
  for (const text of new Set(values.options ?? [])) parts.push(optionArg(text));
  return `${cli} ${head} ${parts.join(' ')}`;
}

/**
 * The wire plan's next steps when `adopt --wire` planned it: PRODUCT.md, the brand (adopt --propose, or by hand where a
 * platform's adoption scan isn't built: `unscannable`, derived from the adapters), then the setup line of each phase.
 * `carried` is the wire's own choices (` --package-dir …`, ` --agents …`, ` --platforms …`); `prefix` is prefix.ts's
 * needsPrefix: setup will refuse to go on without --prefix (issue #140).
 */
export function adoptNextSteps(cli: string, carried: string, unscannable: readonly Platform[], prefix = false): string[] {
  const flag = prefix ? ` ${PREFIX_FLAG}` : '';
  const brand = `Set up the brand: keep an existing tokens/ source, or ${proposalRoute(cli, unscannable)}.`;
  return [
    'Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.',
    brand,
    `Then run ${setupLine(cli, 'import', carried)}${flag}, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, both for one that is both. In a consumer, which uses a home's design system, run ${setupLine(cli, 'home', carried)}${flag} instead.${prefix ? ` ${PREFIX_SENTENCE}` : ''}`,
  ];
}

/**
 * `values` as a re-run gives them once `flag` agrees with the config (review D07): a required flag or --home takes the
 * configured `current`, any other flag is dropped. A retry back to the configured role is built from that role and
 * `pin` (the configured `<url>#<ref>`, when the config has one) and holds only flags that role's setup takes (review
 * codex-2 H13): back to home or both, --home goes (setup refuses it, codex-1 F08); back to consumer, --home is the pin
 * and --outputs goes (a consumer builds no token outputs), so `adopt` retries with --home, never --import.
 */
export function withConfigured<T extends SetupValues>(values: T, flag: string, current: string, pin?: string): T {
  const key = flag.slice(2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) as keyof SetupValues;
  const keep = key === 'home' || (SCAFFOLD_REQUIRED as readonly { option: string }[]).some((f) => f.option === key);
  const value = !keep ? undefined : key === 'locales' ? current.split(',') : current;
  if (key === 'role' && current !== 'consumer') return { ...values, role: value, home: undefined };
  if (key === 'role') return { ...values, role: value, home: pin, outputs: undefined };
  return { ...values, [key]: value };
}

/** Where a proposal comes from in an adopt setup: adopt --propose, or by hand with init --page where the scan isn't built. */
export function proposalRoute(cli: string, unscannable: readonly Platform[]): string {
  return unscannable.length === 0
    ? `run ${cli} adopt --propose and go through the page it writes with the developer`
    : `write .izzy-ds/adoption/proposal.json by hand or with your agent (the ${unscannable.join(' and ')} adoption scan isn't built in this version, so adopt --propose can't write it) and run ${cli} init --page for the developer to approve it`;
}

// Issue #143: an adapter's install refusal that a platform option settles. It says which option (`option`: the key under
// platforms.<platform>.options and a value to show), and it is worded for both states of a setup: `message` with a config
// on disk, which names where to set the key, as every refusal always did; `firstSetup` for a setup that is creating the
// config, where no file exists to edit yet, so planSetup prints the command again with `--option` added instead. A
// refusal that names no option has `firstSetup` equal to its message. The adapters' error classes implement it; setup
// reads only these fields, never the message text.
import { CONFIG_PATH } from './config.js';

/**
 * The option a refusal names (the key under platforms.<platform>.options) and its value in the retry: `example`, a value
 * the installer verified for this project, so the printed command runs as it is; or `placeholder` (<folder>,
 * <path>.xcodeproj, …) with `means`, what the developer puts in its place, for a value that is theirs to choose (review
 * codex-1 #2-#4). This type is the one place that knows which, so the retry's wording and the net that refuses a pasted
 * placeholder (isPlaceholder) can't drift: a placeholder is made only by `yours`, in the form isPlaceholder takes.
 */
export type RefusedOption = { key: string; example: string } | { key: string; placeholder: string; means: string };

const PLACEHOLDER = /^<[^<>]+>(\.xcodeproj)?$/;
/** A value that is still a placeholder a refusal printed: `<…>` whole, or `<…>.xcodeproj`. */
export const isPlaceholder = (value: string): boolean => PLACEHOLDER.test(value);

/** An option whose value is the developer's to choose: `<name>` (with `suffix`, such as .xcodeproj) and what goes there. */
export const yours = (key: string, name: string, means: string, suffix: '' | '.xcodeproj' = ''): RefusedOption => ({ key, placeholder: `<${name}>${suffix}`, means });

/** A refusal's text for a setup with a config on disk (`onDisk` true) or for a first setup (false). */
export type Wording = (onDisk: boolean) => string;

export interface OptionRefusal {
  readonly option?: RefusedOption;
  readonly firstSetup: string;
}

/** " in .izzy-ds/config.json" where that file exists, else nothing: the place a refusal tells the reader to set an option. */
export const inConfig = (onDisk: boolean): string => (onDisk ? ` in ${CONFIG_PATH}` : '');

/** The refusal's two texts from a wording, or one text for both. */
export const worded = (message: string | Wording): { onDisk: string; firstSetup: string } =>
  typeof message === 'string' ? { onDisk: message, firstSetup: message } : { onDisk: message(true), firstSetup: message(false) };

export const namesOption = (e: unknown): e is Error & OptionRefusal & { option: RefusedOption } =>
  e instanceof Error && typeof (e as Partial<OptionRefusal>).firstSetup === 'string' && typeof (e as Partial<OptionRefusal>).option?.key === 'string';

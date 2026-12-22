// Issue #143: an adapter's install refusal that a platform option settles. It says which option (`option`: the key under
// platforms.<platform>.options and a value to show), and it is worded for both states of a setup: `message` with a config
// on disk, which names where to set the key, as every refusal always did; `firstSetup` for a setup that is creating the
// config, where no file exists to edit yet, so planSetup prints the command again with `--option` added instead. A
// refusal that names no option has `firstSetup` equal to its message. The adapters' error classes implement it; setup
// reads only these fields, never the message text.
import { CONFIG_PATH } from './config.js';

export interface RefusedOption {
  /** the key under platforms.<platform>.options */
  key: string;
  /** a value to show in the retry: a real candidate where the refusal has one, else a placeholder such as <folder> */
  example: string;
}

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

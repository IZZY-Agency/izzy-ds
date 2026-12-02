import type { Config } from './config.js';

// The single place the home/consumer layout lives. Paths are repo-relative POSIX.
export interface HomeLayout {
  specs: string;
  foundations: string;
  product: string;
  design: string;
  registryRoot: string;
  tokens: string;
  sidecar: string; // the impeccable sidecar (spec §5.4, §9.4)
}

export const HOME_DIR = '.izzy-ds/home';

/**
 * The folder izzy-ds writes its outputs to, under `homeLayout(config).registryRoot`: the platform token outputs, the
 * registry, the aliases CSS and the home artifact. Every path in it is built from this one name; test/repo/output-dir.test.ts
 * fails on the name written anywhere else in src.
 */
export const OUTPUT_DIR = 'tokens-dist';

const AT_ROOT: HomeLayout = {
  specs: 'specs',
  foundations: 'specs/foundations',
  product: 'PRODUCT.md',
  design: 'DESIGN.md',
  registryRoot: '.',
  tokens: 'tokens',
  sidecar: '.impeccable/design.json',
};

/**
 * The izzy-ds subcommand that restores a file at one of homeLayout's paths (PR #37 review G09): a consumer's are its
 * home's, synced under HOME_DIR, which its build never writes, so sync; a home's (and both's) are its build's outputs.
 * Every message that names the command for a missing home file asks this.
 */
export const homeFilesCommand = (config: Pick<Config, 'role'>): 'sync' | 'build' => (config.role === 'consumer' ? 'sync' : 'build');

// Roles `home` and `both` keep the home at the repo root; `consumer` mounts it under HOME_DIR.
// Platform token outputs live under `<registryRoot>/<OUTPUT_DIR>/`.
export function homeLayout(config: Pick<Config, 'role'>): HomeLayout {
  if (config.role !== 'consumer') return { ...AT_ROOT };
  return {
    specs: `${HOME_DIR}/specs`,
    foundations: `${HOME_DIR}/specs/foundations`,
    product: `${HOME_DIR}/PRODUCT.md`,
    design: `${HOME_DIR}/DESIGN.md`,
    registryRoot: HOME_DIR,
    tokens: `${HOME_DIR}/tokens`,
    sidecar: `${HOME_DIR}/.impeccable/design.json`,
  };
}

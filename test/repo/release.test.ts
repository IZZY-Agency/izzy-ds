// The release workflow, the native manifest script, the release version check and the README's install lines (Plan 3
// Task 20, spec §9.6 and §12). Everything read from this repository is real; every temp folder and every file in it
// is a test input. The scripts run as child processes on temp copies, never on the real native-dist/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadNativeManifest, parseNativeManifest, verifiedNativePath } from '../../src/core/native.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { ROOT, runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';
import { tempDir } from '../helpers/temp.js';

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string; files: string[]; repository?: unknown };
const WORKFLOW_DIR = '.github/workflows';
const RELEASE = '.github/workflows/release.yml';
const releaseRaw = existsSync(path.join(ROOT, RELEASE)) ? read(RELEASE) : '';
const actionOf = (step: any) => String(step.uses ?? '').split('@')[0];
const MANIFEST_SCRIPT = 'scripts/write-native-manifest.mjs';
const VERSION_SCRIPT = 'scripts/check-release-version.mjs';

const write = writeAt;

/** Every way `text` (a release.yml) breaks the release contract (review 1 of PR #80, L01-L03, L15, L16); [] when none. */
// Lines the guards must hold exactly, so a mutant that drops an `exit 1` or weakens a pattern is refused (review 2, M12).
const CI_QUERY = 'run="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=main&per_page=1" --jq \'.workflow_runs[0] // {} | "\\(.status // "none") \\(.conclusion // "none")"\')"';
const CI_LINES = [
  CI_QUERY,
  'case "$run" in',
  '"completed success") ;;',
  '"none none") echo "::error::ci.yml has no push run on main for $GITHUB_SHA"; exit 1 ;;',
  'completed\\ *) echo "::error::ci.yml on main for $GITHUB_SHA ended with ${run#completed }, not success"; exit 1 ;;',
  '*) echo "::error::ci.yml on main for $GITHUB_SHA has not finished: its status is ${run% *}"; exit 1 ;;',
  'esac',
];
/** The exports a scratch project can import with no peer installed: all but package.json and those importing a peer. */
const PEER_ONLY: Record<string, string> = { './stylelint': 'stylelint' }; // evidence/review2/exports-peers.txt
const IMPORTABLE = Object.keys((JSON.parse(read('package.json')) as { exports: Record<string, string> }).exports)
  .filter((k) => k !== './package.json' && !(k in PEER_ONLY))
  .map((k) => k.slice(2));
const SMOKE_LINES = [
  'npm install --prefix "$smoke" --ignore-scripts --no-audit --no-fund "$RUNNER_TEMP/package/izzy-ds-$version.tgz"',
  'printed="$("$smoke/node_modules/.bin/izzy-ds" --version)"',
  'if [ "$printed" != "$version" ]; then echo "::error::the installed izzy-ds prints $printed, not $version"; exit 1; fi',
  `for entry in ${IMPORTABLE.join(' ')}; do`,
  '(cd "$smoke" && node --input-type=module -e "await import(\'izzy-ds/$entry\')") || { echo "::error::izzy-ds/$entry does not import from the installed tarball"; exit 1; }',
  'done',
];
const OUTPUT_LINES = [
  '[[ "$GITHUB_REF_NAME" =~ ^v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$ ]] || { echo "::error::$GITHUB_REF_NAME is not a plain release tag v<major>.<minor>.<patch>"; exit 1; }',
  '[ "$TARBALL" = "izzy-ds-${GITHUB_REF_NAME#v}.tgz" ] || { echo "::error::pack handed on $TARBALL, not izzy-ds-${GITHUB_REF_NAME#v}.tgz"; exit 1; }',
  '[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::pack\'s sha256 is not 64 lower-case hex digits"; exit 1; }',
  '[[ "$ARTIFACT_ID" =~ ^[0-9]+$ ]] || { echo "::error::pack\'s artifact id is not a number"; exit 1; }',
];
const FILE_LINES = [
  '[ -f "$TARBALL" ] && [ ! -L "$TARBALL" ] || { echo "::error::$TARBALL is not a regular file"; exit 1; }',
  'echo "$SHA256  $TARBALL" | sha256sum --check --strict',
];
const PUBLISH = 'npm publish "$TARBALL" --ignore-scripts --registry https://registry.npmjs.org --tag latest';
// What only another system than pack's can verify (docs/releasing.md, "Native jobs"): the platform's native job verifies it
// right after its build and right before its archive, and gives the SHA-256 of what it verified; pack compares that with
// the file it unpacked, after the payload checks and before the manifest. A platform that isn't here gives no output.
const VERIFIED: Record<string, { build: string; id: string; outputs: Record<string, string>; verify: string[]; env: Record<string, string>; compare: string[] }> = {
  ios: {
    build: 'scripts/build-native-ios.sh --no-manifest',
    id: 'checker',
    outputs: { checker_sha256: '${{ steps.checker.outputs.sha256 }}' },
    verify: [
      'checker=native-dist/ios/izzy-ds-swift-check',
      'codesign --verify --architecture arm64 "$checker"',
      'arch -arm64 "$checker" --version',
      'arch -x86_64 "$checker" --version',
      'set -o pipefail',
      'sha256="$(shasum -a 256 "$checker" | cut -d \' \' -f 1)"',
      '[[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::shasum gave no sha256 of the checker"; exit 1; }',
      'echo "sha256=$sha256" >> "$GITHUB_OUTPUT"',
    ],
    env: { SHA256: '${{ needs.native-ios.outputs.checker_sha256 }}' },
    compare: [
      '[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::native-ios gave no sha256 of the checker it verified"; exit 1; }',
      'echo "$SHA256  native-dist/ios/izzy-ds-swift-check" | sha256sum --check --strict',
    ],
  },
};
// What the first release's checklist reads (docs/releasing.md): the id of the tarball of this very attempt, as the upload
// step gave it, and pack's own sha256 of it, which no other place outside the run shows.
const SUMMARY = "printf '`%s`, packed by attempt %s of this run: artifact id `%s`, sha256 `%s`\\n' \"$TARBALL\" \"$GITHUB_RUN_ATTEMPT\" \"$ARTIFACT_ID\" \"$SHA256\" >> \"$GITHUB_STEP_SUMMARY\"";
const linesOf = (run: unknown) => String(run ?? '').split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('# '));

function releaseProblems(text: string): string[] {
  const p: string[] = [];
  const wf = (parse(text) ?? {}) as Record<string, any>;
  const jobs = (wf.jobs ?? {}) as Record<string, any>;
  const eq = (what: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) p.push(`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  };
  const sorted = (xs: unknown) => (Array.isArray(xs) ? [...xs].map(String).sort() : xs);
  const sig = (s: any) => (s.uses ? `uses ${actionOf(s)}` : `run ${String(s.run ?? '').trim().split('\n')[0]}`);
  eq('on', wf.on, { push: { tags: ['v*'] } });
  eq('the top-level permissions', wf.permissions, {});
  eq('concurrency', wf.concurrency, { group: 'release', 'cancel-in-progress': false, queue: 'max' });
  const platforms = (Array.isArray(jobs.pack?.needs) ? [...jobs.pack.needs] : []).map(String).filter((id) => id !== 'verify').map((id) => id.replace(/^native-/, '')).sort();
  const verified = platforms.filter((platform) => platform in VERIFIED);
  // pack's steps after the download sit one further on for each native platform, whose payload check comes in between,
  // and for each one whose native job verified something itself, whose comparison comes after the checks
  const step = (i: number) => jobs.pack?.steps?.[i + platforms.length + verified.length];
  const natives = Object.keys(jobs).filter((id) => !['verify', 'pack', 'publish'].includes(id));
  for (const id of ['verify', 'pack', 'publish']) if (!(id in jobs)) p.push(`no ${id} job`);
  // nothing may skip a required check or let a job run past a failed or skipped one
  if (/\b(?:always|failure|cancelled|success)\s*\(/.test(text)) p.push('a status function in a condition');
  if (text.includes('continue-on-error')) p.push('continue-on-error');
  for (const [id, job] of Object.entries(jobs)) {
    if (id !== 'verify' && 'if' in job) p.push(`${id} has an if`);
    for (const s of job.steps ?? []) if ('if' in s) p.push(`a step of ${id} has an if`);
    if (typeof job['timeout-minutes'] !== 'number') p.push(`${id} has no numeric timeout-minutes`);
    if (id !== 'publish' && ('environment' in job || JSON.stringify(job).includes('id-token') || JSON.stringify(job).includes('npm publish')))
      p.push(`${id} has an environment, id-token or npm publish`);
    for (const s of job.steps ?? []) {
      if (s.uses && !/@[0-9a-f]{40}$/.test(s.uses)) p.push(`${id}: ${s.uses} is not pinned by SHA`);
      if (actionOf(s) === 'actions/checkout' && s.with?.['persist-credentials'] !== false) p.push(`${id}: a checkout persists credentials`);
      if (actionOf(s) === 'actions/setup-node' && s.with?.['package-manager-cache'] !== false) p.push(`${id}: setup-node may cache`);
      if (s.with && 'cache' in s.with) p.push(`${id}: a step caches`);
    }
  }
  eq('verify.if', jobs.verify?.if, "github.ref_type == 'tag' && github.ref_protected");
  eq('verify.permissions', jobs.verify?.permissions, { contents: 'read', actions: 'read' });
  eq('pack.permissions', jobs.pack?.permissions, { contents: 'read' });
  eq('publish.permissions', jobs.publish?.permissions, { contents: 'read', 'id-token': 'write' });
  eq('publish.environment', jobs.publish?.environment, 'npm-release');
  eq('pack.needs', sorted(jobs.pack?.needs), ['verify', ...natives].sort());
  eq('publish.needs', sorted(jobs.publish?.needs), ['pack', 'verify']);
  eq('verify steps', (jobs.verify?.steps ?? []).map(sig), [
    'uses actions/checkout',
    'uses actions/setup-node',
    'run node scripts/check-release-version.mjs "$GITHUB_REF_NAME"',
    'run git merge-base --is-ancestor "$GITHUB_SHA" origin/main',
    `run ${CI_QUERY}`,
  ]);
  eq('verify checkout depth', jobs.verify?.steps?.[0]?.with?.['fetch-depth'], 0);
  eq('the CI check', linesOf(jobs.verify?.steps?.[4]?.run), CI_LINES);
  // of the unpack step, the payload checks and the comparisons the whole run counts, not its first line
  const whole = (i: number) => i >= 7 && i <= 7 + platforms.length + verified.length;
  const run = (s: any) => `run ${linesOf(s?.run).join('\n')}`;
  eq('pack steps', (jobs.pack?.steps ?? []).map((s: any, i: number) => (whole(i) ? run(s) : sig(s))), [
    'uses actions/checkout',
    'uses actions/setup-node',
    'run npm ci',
    'run npm run typecheck',
    'run npm run build',
    'run npm test',
    'uses actions/download-artifact',
    // exactly the archives of the native jobs pack needs, and each platform's folder as its build script writes it
    `run ${['node scripts/unpack-native.mjs native-staging', ...platforms].join(' ')}`,
    ...platforms.map((platform, i) => {
      const got = run(jobs.pack?.steps?.[8 + i]);
      const scripts = [`run node scripts/build-native-${platform}.mjs --check`, `run scripts/build-native-${platform}.sh --check`];
      return scripts.includes(got) ? got : scripts[0];
    }),
    ...verified.map((platform) => `run ${VERIFIED[platform]!.compare.join('\n')}`),
    'run node scripts/write-native-manifest.mjs',
    'run node scripts/write-native-manifest.mjs --check',
    'run mkdir "$RUNNER_TEMP/package" && npm pack --json --pack-destination "$RUNNER_TEMP/package" > "$RUNNER_TEMP/pack.json"',
    'run name="izzy-ds-${GITHUB_REF_NAME#v}.tgz"',
    'run node scripts/check-packed.mjs "$RUNNER_TEMP/pack.json"',
    'run version="${GITHUB_REF_NAME#v}"',
    'run IZZY_DS_INSTALLED_PACKAGE="$RUNNER_TEMP/smoke/node_modules/izzy-ds" npx vitest run test/repo/installed-package.test.ts',
    'run echo "$SHA256  $TARBALL" | sha256sum --check --strict',
    'uses actions/upload-artifact',
    `run ${SUMMARY}`,
  ]);
  verified.forEach((platform, i) => eq(`pack's comparison for ${platform}`, jobs.pack?.steps?.[8 + platforms.length + i]?.env, VERIFIED[platform]!.env));
  // the digest is taken in the step right after npm pack (M01), and checked again right before the upload
  eq('the digest step', step(11)?.id, 'tarball');
  eq('the digest', linesOf(step(11)?.run), [
    'name="izzy-ds-${GITHUB_REF_NAME#v}.tgz"',
    'set -o pipefail',
    'sha256="$(sha256sum "$RUNNER_TEMP/package/$name" | cut -d \' \' -f 1)"',
    '[[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::sha256sum gave no sha256 of the tarball"; exit 1; }',
    'echo "name=$name" >> "$GITHUB_OUTPUT"',
    'echo "sha256=$sha256" >> "$GITHUB_OUTPUT"',
  ]);
  eq('the re-check before the upload', step(15)?.env, { TARBALL: '${{ runner.temp }}/package/${{ steps.tarball.outputs.name }}', SHA256: '${{ steps.tarball.outputs.sha256 }}' });
  const smoke = linesOf(step(13)?.run);
  for (const line of SMOKE_LINES) if (!smoke.includes(line)) p.push(`the smoke test lacks ${line}`);
  eq('the native download', jobs.pack?.steps?.[6]?.with, { pattern: 'native-*.tar', 'merge-multiple': true, path: 'native-staging' });
  eq('pack.outputs', jobs.pack?.outputs, { tarball: '${{ steps.tarball.outputs.name }}', sha256: '${{ steps.tarball.outputs.sha256 }}', artifact_id: '${{ steps.upload.outputs.artifact-id }}' });
  eq('the upload step', step(16)?.id, 'upload');
  eq('the tarball upload', step(16)?.with, { path: '${{ runner.temp }}/package/${{ steps.tarball.outputs.name }}', archive: false, 'if-no-files-found': 'error' });
  eq("the summary's env", step(17)?.env, { TARBALL: '${{ steps.tarball.outputs.name }}', SHA256: '${{ steps.tarball.outputs.sha256 }}', ARTIFACT_ID: '${{ steps.upload.outputs.artifact-id }}' });
  // publish runs no repository code: no checkout, no install, no build, no script
  eq('publish steps', (jobs.publish?.steps ?? []).map(sig), [
    `run ${OUTPUT_LINES[0]}`,
    'uses actions/setup-node',
    'uses actions/download-artifact',
    `run ${FILE_LINES[0]}`,
    `run ${PUBLISH}`,
  ]);
  // pack's outputs are checked before anything uses them (M02); each value reaches the shell through env only
  eq('publish output check', linesOf(jobs.publish?.steps?.[0]?.run), OUTPUT_LINES);
  eq('publish output check env', jobs.publish?.steps?.[0]?.env, { TARBALL: '${{ needs.pack.outputs.tarball }}', SHA256: '${{ needs.pack.outputs.sha256 }}', ARTIFACT_ID: '${{ needs.pack.outputs.artifact_id }}' });
  eq('publish setup-node', jobs.publish?.steps?.[1]?.with, { 'node-version': read('.nvmrc').trim(), 'registry-url': 'https://registry.npmjs.org', 'package-manager-cache': false });
  eq('publish download', jobs.publish?.steps?.[2]?.with, { 'artifact-ids': '${{ needs.pack.outputs.artifact_id }}', path: '${{ runner.temp }}/package' });
  eq('publish file check', linesOf(jobs.publish?.steps?.[3]?.run), FILE_LINES);
  eq('publish file check env', jobs.publish?.steps?.[3]?.env, { TARBALL: '${{ runner.temp }}/package/${{ needs.pack.outputs.tarball }}', SHA256: '${{ needs.pack.outputs.sha256 }}' });
  eq('publish env', jobs.publish?.steps?.[4]?.env, { TARBALL: '${{ runner.temp }}/package/${{ needs.pack.outputs.tarball }}' });
  // the native-job contract (docs/releasing.md)
  for (const id of natives) {
    const platform = /^native-([a-z][a-z0-9-]*)$/.exec(id)?.[1];
    if (platform === undefined) {
      p.push(`${id} is not a native-<platform> job`);
      continue;
    }
    const job = jobs[id];
    if (!(Array.isArray(job.needs) ? job.needs : [job.needs]).includes('verify')) p.push(`${id} does not need verify`);
    eq(`${id}.permissions`, job.permissions, { contents: 'read' });
    const own = VERIFIED[platform];
    eq(`${id}.outputs`, job.outputs, own?.outputs);
    if (own !== undefined) {
      const at = (job.steps ?? []).findIndex((s: any) => s.id === own.id);
      eq(`${id}'s own verification`, linesOf(job.steps?.[at]?.run), own.verify);
      eq(`the step before ${id}'s own verification`, job.steps?.[at - 1]?.run, own.build);
      if (!String(job.steps?.[at + 1]?.run ?? '').includes('tar --format=ustar')) p.push(`${id} does not archive right after its own verification`);
    }
    if (JSON.stringify(job).includes('write-native-manifest')) p.push(`${id} writes the native manifest`);
    if (!(job.steps ?? []).some((s: any) => String(s.run ?? '').includes(`tar --format=ustar -cf native-${platform}.tar native-dist/${platform}`)))
      p.push(`${id} does not make native-${platform}.tar with tar --format=ustar`);
    const uploads = (job.steps ?? []).filter((s: any) => actionOf(s) === 'actions/upload-artifact');
    eq(`${id} uploads`, uploads.map((s: any) => s.with), [{ path: `native-${platform}.tar`, archive: false, 'if-no-files-found': 'error' }]);
  }
  return p;
}

// A native job that meets the contract, of a platform that does not exist (test input for the mutants below), so it never
// meets a real native job of release.yml.
const NATIVE_JOB = `  native-sample:
    needs: [verify]
    runs-on: macos-15
    timeout-minutes: 30
    permissions:
      contents: read
    steps:
      - uses: ${ACTION_PINS.checkout.uses} # v7.0.1
        with:
          persist-credentials: false
      - run: COPYFILE_DISABLE=1 tar --format=ustar -cf native-sample.tar native-dist/sample
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          path: native-sample.tar
          archive: false
          if-no-files-found: error
`;
/** The text with pack's `needs` list changed; whatever native jobs release.yml has are in it. */
const withPackNeeds = (text: string, change: (needs: string[]) => string[]): string => {
  const line = /^ {2}pack:\n {4}needs: \[([^\]]*)\]\n/m;
  expect(text).toMatch(line);
  return text.replace(line, (_all, needs: string) => `  pack:\n    needs: [${change(needs.split(', ')).join(', ')}]\n`);
};
const UNPACK = /^( {6}- run: node scripts\/unpack-native\.mjs native-staging)(.*)\n/m;
/** The text with the platforms pack's unpacking expects changed. */
const withUnpacked = (text: string, change: (platforms: string[]) => string[]): string => {
  expect(text).toMatch(UNPACK);
  return text.replace(UNPACK, (_all, run: string, rest: string) => `${[run, ...change(rest.split(' ').filter((x) => x !== ''))].join(' ')}\n`);
};
const MANIFEST_STEP = '      - run: node scripts/write-native-manifest.mjs\n';
const SAMPLE_CHECK = '      - run: node scripts/build-native-sample.mjs --check\n';
/** The payload check of the last platform release.yml has; `sample` sorts after every real one. */
const LAST_CHECK = /(?: {6}- run: (?:node )?scripts\/build-native-[a-z]+\.(?:mjs|sh) --check\n)+/;
/** The text with NATIVE_JOB (or `job`) added in every place a native job needs. */
const withNative = (text: string, job: string = NATIVE_JOB) =>
  `${withUnpacked(withPackNeeds(text, (needs) => [...needs, 'native-sample']), (platforms) => [...platforms, 'sample'].sort()).replace(LAST_CHECK, (last) => `${last}${SAMPLE_CHECK}`)}${job}`;

describe('release.yml', () => {
  it('meets the release contract', () => {
    expect(releaseProblems(releaseRaw)).toEqual([]);
  });

  it('accepts a native job that meets the contract, listed in pack.needs', () => {
    const text = withNative(releaseRaw);
    expect(text).toMatch(/^ {4}needs: \[verify, .*native-sample\]$/m);
    expect(releaseProblems(text)).toEqual([]);
  });

  // Each mutant is a release.yml the contract must refuse.
  const swap = (from: string, to: string) => (t: string) => {
    expect(t, from).toContain(from);
    return t.replace(from, to);
  };
  const mutants: [string, (t: string) => string][] = [
    ['the protection condition weakened', swap("github.ref_type == 'tag' && github.ref_protected", "github.ref_type == 'tag' || github.ref_protected")],
    ['the protection condition dropped', swap("    if: github.ref_type == 'tag' && github.ref_protected\n", '')],
    ['verify run always', swap("github.ref_type == 'tag' && github.ref_protected", "always() && github.ref_protected")],
    ['publish run whatever pack did', swap('  publish:\n    needs: [verify, pack]\n', "  publish:\n    if: ${{ !cancelled() }}\n    needs: [verify, pack]\n")],
    ['publish with a plain condition', swap('  publish:\n    needs: [verify, pack]\n', "  publish:\n    if: github.ref_type == 'tag'\n    needs: [verify, pack]\n")],
    ['a step condition in pack', swap('      - run: npm test\n', "      - if: github.event_name == 'push'\n        run: npm test\n")],
    ['continue-on-error on a check', swap('      - run: npm test\n', '      - run: npm test\n        continue-on-error: true\n')],
    ['publish not needing verify', swap('needs: [verify, pack]', 'needs: [pack]')],
    ['pack not needing verify', (t) => withPackNeeds(t, (needs) => needs.filter((id) => id !== 'verify'))],
    ['no exact-commit CI check', swap('&event=push&branch=main&per_page=1', '&per_page=1')],
    ['no main ancestry check', swap('      - name: the tagged commit is on main\n        run: git merge-base --is-ancestor "$GITHUB_SHA" origin/main\n', '')],
    ['a shallow verify checkout', swap('          fetch-depth: 0\n', '')],
    ['a checkout in publish', swap('      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: ', `      - uses: ${ACTION_PINS.checkout.uses} # v7.0.1\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: `)],
    ['an install in publish', swap(`        run: ${PUBLISH}`, `        run: npm ci && ${PUBLISH}`)],
    ['publish without the registry and tag flags', swap(`        run: ${PUBLISH}`, '        run: npm publish "$TARBALL" --ignore-scripts')],
    ['publish without the sha256 check', swap('          echo "$SHA256  $TARBALL" | sha256sum --check --strict\n', '')],
    ['publish without the regular-file check', swap(`          ${FILE_LINES[0]}\n`, '')],
    ['publish trusting the tarball name', swap(`          ${OUTPUT_LINES[1]}\n`, '')],
    ['publish trusting the sha256', swap(`          ${OUTPUT_LINES[2]}\n`, '')],
    ['publish trusting the artifact id', swap(`          ${OUTPUT_LINES[3]}\n`, '')],
    ['publish not checking the tag form', swap(`          ${OUTPUT_LINES[0]}\n`, '')],
    ['a looser sha256 pattern', swap('^[0-9a-f]{64}$', '^[0-9a-fA-F]+$')],
    ['publish downloading by name', swap("          artifact-ids: ${{ needs.pack.outputs.artifact_id }}\n", "          name: ${{ needs.pack.outputs.tarball }}\n")],
    ['the CI check without its exit 1 for no run', swap(CI_LINES[3]!, CI_LINES[3]!.replace('; exit 1 ;;', ' ;;'))],
    ['the CI check without its exit 1 for a failed run', swap(CI_LINES[4]!, CI_LINES[4]!.replace('; exit 1 ;;', ' ;;'))],
    ['the CI check without its exit 1 for an unfinished run', swap(CI_LINES[5]!, CI_LINES[5]!.replace('; exit 1 ;;', ' ;;'))],
    ['the smoke version check without its exit 1', swap(SMOKE_LINES[2]!, SMOKE_LINES[2]!.replace('; exit 1; fi', '; fi'))],
    ['the smoke import without its exit 1', swap(SMOKE_LINES[4]!, SMOKE_LINES[4]!.replace('; exit 1; }', '; }'))],
    ['an export left out of the smoke import', swap(SMOKE_LINES[3]!, SMOKE_LINES[3]!.replace(` ${IMPORTABLE.at(-1)}; do`, '; do'))],
    ['the digest taken after the smoke test', (t: string) => {
      const step = /\n      - id: tarball\n(?: {8}.*\n)+/.exec(t)?.[0];
      expect(step).toBeDefined();
      const smoke = '\n      - name: smoke test from the tarball\n';
      expect(t).toContain(smoke);
      return t.replace(step!, '\n').replace(smoke, `${step!}      - name: smoke test from the tarball\n`).replace('\n\n', '\n');
    }],
    ['no digest re-check before the upload', swap('      - name: the tarball is still the one packed\n', '      - if: false\n        name: the tarball is still the one packed\n')],
    ['id-token in pack', swap('    permissions:\n      contents: read\n    outputs:', "    permissions:\n      contents: read\n      id-token: write\n    outputs:")],
    ['the pending queue dropped', swap('  queue: max\n', '')],
    ['no smoke test', swap('          npm install --prefix "$smoke" --ignore-scripts --no-audit --no-fund "$RUNNER_TEMP/package/izzy-ds-$version.tgz"\n', '')],
    ['no tests before packing', swap('      - run: npm test\n', '')],
    ['the unchecked tar loop back', (t) => t.replace(UNPACK, '      - run: for f in native-staging/native-*.tar; do tar -xf "$f"; done\n')],
  ];
  const nativeMutants: [string, string][] = [
    ['a native job not needing verify', NATIVE_JOB.replace('    needs: [verify]\n', '    needs: []\n')],
    ['a native job whose missing artifact passes', NATIVE_JOB.replace('if-no-files-found: error', 'if-no-files-found: warn')],
    ['a native job packing with the default tar format', NATIVE_JOB.replace('tar --format=ustar -cf', 'tar -cf')],
    ['a native job writing the manifest', NATIVE_JOB.replace('      - run: COPYFILE_DISABLE', '      - run: node scripts/write-native-manifest.mjs\n      - run: COPYFILE_DISABLE')],
    ['a native job with id-token', NATIVE_JOB.replace('      contents: read\n', '      contents: read\n      id-token: write\n')],
  ];
  it.each(mutants)('refuses a release.yml with %s', (_name, mutate) => {
    const text = mutate(releaseRaw);
    expect(text).not.toBe(releaseRaw);
    expect(releaseProblems(text)).not.toEqual([]);
  });
  it.each(nativeMutants)('refuses %s', (_name, job) => {
    expect(job).not.toBe(NATIVE_JOB);
    expect(releaseProblems(withNative(releaseRaw, job))).not.toEqual([]);
  });
  it('refuses a native job left out of pack.needs', () => {
    expect(releaseProblems(`${releaseRaw}${NATIVE_JOB}`)).not.toEqual([]);
  });
  // the platforms pack expects are those of the native jobs it needs, no fewer and no more (review 1 of PR #184): each
  // mutant differs from a text the contract accepts by that one change
  const accepted = withNative(releaseRaw);
  const payloadMutants: [string, (t: string) => string][] = [
    ['unpacking one platform fewer than pack needs', (t) => withUnpacked(t, (platforms) => platforms.filter((p) => p !== 'sample'))],
    ['unpacking one platform more than pack needs', (t) => withUnpacked(t, (platforms) => [...platforms, 'zz'])],
    ['unpacking whatever arrived', (t) => withUnpacked(t, () => [])],
    ["a needed platform's payload check removed", swap(SAMPLE_CHECK, '')],
    ['the unverified checker packed: no comparison with what native-ios verified', (t) => t.replace(/ {6}- name: the checker is the one native-ios verified on macOS\n(?: {8}.*\n)+/, '')],
    ['a comparison an empty output passes', swap(`          ${VERIFIED.ios!.compare[0]!}\n`, '')],
    ['a comparison with nothing', swap(`          ${VERIFIED.ios!.compare[1]!}\n`, '')],
    ['a comparison with another value', swap('${{ needs.native-ios.outputs.checker_sha256 }}', '${{ github.sha }}')],
    ['a native-ios that gives no digest', swap('    outputs:\n      checker_sha256: ${{ steps.checker.outputs.sha256 }}\n', '')],
    ["a native-ios that doesn't verify the signature", swap(`          ${VERIFIED.ios!.verify[1]!}\n`, '')],
    ["a native-ios that doesn't run the Intel half", swap(`          ${VERIFIED.ios!.verify[3]!}\n`, '')],
    ['a native-ios that changes the checker after its verification', swap('      - run: COPYFILE_DISABLE=1 tar --format=ustar -cf native-ios.tar native-dist/ios\n', '      - run: strip native-dist/ios/izzy-ds-swift-check\n      - run: COPYFILE_DISABLE=1 tar --format=ustar -cf native-ios.tar native-dist/ios\n')],
    ["iOS's payload check removed", swap('      - run: scripts/build-native-ios.sh --check\n', '')],
    ["Android's payload check removed", swap('      - run: node scripts/build-native-android.mjs --check\n', '')],
    // the whole of each step is compared, not its first line (review 2 of PR #184)
    ['a manifest written inside the unpack step', (t) => t.replace(UNPACK, (all) => `${all.replace('run: ', 'run: |\n          ')}          node scripts/write-native-manifest.mjs\n`)],
    ['a manifest written inside a payload check', swap(SAMPLE_CHECK, `${SAMPLE_CHECK.replace('run: ', 'run: |\n          ')}          node scripts/write-native-manifest.mjs\n`)],
    ['a payload check after the manifest', (t) => t.replace(SAMPLE_CHECK, '').replace(MANIFEST_STEP, `${MANIFEST_STEP}${SAMPLE_CHECK}`)],
  ];
  it.each(payloadMutants)('refuses a release.yml with %s', (_name, mutate) => {
    expect(releaseProblems(accepted)).toEqual([]);
    const text = mutate(accepted);
    expect(text).not.toBe(accepted);
    expect(releaseProblems(text)).not.toEqual([]);
  });

  // The step as GitHub runs it on the Mac (`bash -e`), with stand-ins for the Mac's tools (test inputs).
  describe.skipIf(process.platform === 'win32')("native-ios's verification step", () => {
    const run = (shasum: string) => {
      const dir = tempDir('izzy-ds-native-ios-step-');
      const jobs = (parse(releaseRaw) as { jobs: Record<string, { steps: any[] }> }).jobs;
      const step = jobs['native-ios']!.steps.find((s) => s.id === 'checker');
      mkdirSync(path.join(dir, 'bin'));
      for (const [tool, text] of Object.entries({ codesign: 'exit 0', arch: 'echo 1', shasum })) writeFileSync(path.join(dir, 'bin', tool), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      writeFileSync(path.join(dir, 'output'), '');
      const r = spawnSync('bash', ['-e', '-c', step.run], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, 'output') } });
      return { status: r.status, output: readFileSync(path.join(dir, 'output'), 'utf8') };
    };
    const HEX = createHash('sha256').update('test input').digest('hex');
    it('gives the digest', () => {
      expect(run(`echo "${HEX}  $3"`)).toEqual({ status: 0, output: `sha256=${HEX}\n` });
    });
    it.each([
      ['a read error', 'echo "shasum: test input: Input/output error" >&2; exit 1'],
      ['a read error after a digest', `echo "${HEX}  $3"; exit 1`],
      ['nothing', 'exit 0'],
      ['something else than a digest', 'echo "test input"'],
      ['an upper-case digest', `echo "${HEX.toUpperCase()}  $3"`],
    ])('fails with no output when shasum gives %s', (_what, shasum) => {
      const r = run(shasum);
      expect(r.status).not.toBe(0);
      expect(r.output).toBe('');
    });
  });

  // The same for pack's digest of the tarball, run as GitHub runs it on Ubuntu (`bash -e`: no pipefail of its own), with a
  // stand-in for sha256sum (a test input).
  describe.skipIf(process.platform === 'win32')("pack's digest step", () => {
    const run = (sha256sum: string) => {
      const dir = tempDir('izzy-ds-pack-digest-step-');
      const jobs = (parse(releaseRaw) as { jobs: Record<string, { steps: any[] }> }).jobs;
      const step = jobs.pack!.steps.find((s) => s.id === 'tarball');
      mkdirSync(path.join(dir, 'bin'));
      writeFileSync(path.join(dir, 'bin', 'sha256sum'), `#!/bin/sh\n${sha256sum}\n`, { mode: 0o755 });
      writeFileSync(path.join(dir, 'output'), '');
      const env = { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_REF_NAME: 'v1.2.3', RUNNER_TEMP: dir };
      const r = spawnSync('bash', ['-e', '-c', step.run], { cwd: dir, encoding: 'utf8', env });
      return { status: r.status, output: readFileSync(path.join(dir, 'output'), 'utf8') };
    };
    const HEX = createHash('sha256').update('test input').digest('hex');
    it('gives the name and the digest', () => {
      expect(run(`echo "${HEX}  $1"`)).toEqual({ status: 0, output: `name=izzy-ds-1.2.3.tgz\nsha256=${HEX}\n` });
    });
    it.each([
      ['a read error', 'echo "sha256sum: test input: Input/output error" >&2; exit 1'],
      ['a read error after a digest', `echo "${HEX}  $1"; exit 1`],
      ['nothing', 'exit 0'],
      ['something else than a digest', 'echo "test input"'],
      ['an upper-case digest', `echo "${HEX.toUpperCase()}  $1"`],
    ])('fails with no output when sha256sum gives %s', (_what, sha256sum) => {
      const r = run(sha256sum);
      expect(r.status).not.toBe(0);
      expect(r.output).toBe('');
    });
  });

  it('is the only workflow that can publish', () => {
    for (const f of readdirSync(path.join(ROOT, WORKFLOW_DIR)).filter((n) => /\.ya?ml$/.test(n) && n !== 'release.yml')) {
      const text = read(`${WORKFLOW_DIR}/${f}`);
      expect(text, f).not.toContain('id-token');
      expect(text, f).not.toContain('npm publish');
    }
  });

  it('pins checkout and setup-node to ACTION_PINS, here and in ci.yml', () => {
    for (const file of [RELEASE, `${WORKFLOW_DIR}/ci.yml`]) {
      const wf = parse(read(file)) as { jobs: Record<string, { steps?: any[] }> };
      const used = Object.values(wf.jobs).flatMap((j) => j.steps ?? []).map((s) => s.uses).filter(Boolean) as string[];
      const checkouts = used.filter((u) => u.startsWith('actions/checkout@'));
      const setups = used.filter((u) => u.startsWith('actions/setup-node@'));
      expect(checkouts.length, file).toBeGreaterThan(0);
      expect(setups.length, file).toBeGreaterThan(0);
      for (const u of checkouts) expect(u, file).toBe(ACTION_PINS.checkout.uses);
      for (const u of setups) expect(u, file).toBe(ACTION_PINS.setupNode.uses);
    }
  });
});

describe('write-native-manifest.mjs', () => {
  it('writes an empty manifest the kit reads when there is no native file yet (0.1)', async () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status, r.out).toBe(0);
    expect(JSON.parse(readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8'))).toEqual({ version: 1, files: {} });
    expect(await loadNativeManifest(repo)).toEqual({ version: 1, files: {} });
    expect(runScript(repo, MANIFEST_SCRIPT, ['--check']).status).toBe(0);
  });

  it("writes each file's sha256, keys sorted, in the form the kit's reader verifies, and --check names a changed file", async () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    // test inputs: two native files
    write(repo, 'native-dist/ios/tool', 'test input: ios tool\n');
    write(repo, 'native-dist/android/lib.jar', 'test input: android jar\n');
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status, r.out).toBe(0);
    const text = readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8');
    const manifest = parseNativeManifest(text);
    expect(Object.keys(manifest.files)).toEqual(['native-dist/android/lib.jar', 'native-dist/ios/tool']);
    expect(manifest.files['native-dist/ios/tool']).toBe(
      `sha256:${createHash('sha256').update('test input: ios tool\n').digest('hex')}`,
    );
    expect(realpathSync(await verifiedNativePath('native-dist/ios/tool', repo))).toBe(realpathSync(path.join(repo, 'native-dist/ios/tool')));
    expect(realpathSync(await verifiedNativePath('native-dist/android/lib.jar', repo))).toBe(realpathSync(path.join(repo, 'native-dist/android/lib.jar')));
    expect(runScript(repo, MANIFEST_SCRIPT, ['--check']).status).toBe(0);

    write(repo, 'native-dist/ios/tool', 'test input: ios tool, changed\n');
    const check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/tool');
    expect(check.out).not.toContain('native-dist/android/lib.jar');
    expect(readFileSync(path.join(repo, 'native-dist/manifest.json'), 'utf8')).toBe(text); // --check writes nothing
  });

  it('--check names a file missing from the manifest and an entry whose file is gone', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    write(repo, 'native-dist/ios/a', 'test input a\n');
    expect(runScript(repo, MANIFEST_SCRIPT).status).toBe(0);
    write(repo, 'native-dist/ios/b', 'test input b\n');
    let check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/b');
    expect(runScript(repo, MANIFEST_SCRIPT).status).toBe(0);
    rmSync(path.join(repo, 'native-dist/ios/a'));
    check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/ios/a');
  });

  it('--check fails when there is no manifest', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const check = runScript(repo, MANIFEST_SCRIPT, ['--check']);
    expect(check.status).toBe(1);
    expect(check.out).toContain('native-dist/manifest.json');
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink under native-dist, and a native-dist that is a symlink, writing nothing', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    const outside = tempDir('izzy-release-outside-');
    write(outside, 'secret', 'test input outside the repository\n');
    mkdirSync(path.join(repo, 'native-dist'));
    symlinkSync(path.join(outside, 'secret'), path.join(repo, 'native-dist/link'));
    const r = runScript(repo, MANIFEST_SCRIPT);
    expect(r.status).toBe(1);
    expect(r.out).toContain('native-dist/link');
    expect(existsSync(path.join(repo, 'native-dist/manifest.json'))).toBe(false);

    const repo2 = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    symlinkSync(outside, path.join(repo2, 'native-dist'));
    expect(runScript(repo2, MANIFEST_SCRIPT).status).toBe(1);
    expect(existsSync(path.join(outside, 'manifest.json'))).toBe(false);
  });

  it('refuses an unknown argument', () => {
    const repo = scratchRepo([MANIFEST_SCRIPT, 'package.json']);
    expect(runScript(repo, MANIFEST_SCRIPT, ['--chek']).status).toBe(1);
    expect(existsSync(path.join(repo, 'native-dist/manifest.json'))).toBe(false);
  });

  it('ships the manifest without committing one: native-dist is ignored by git and listed in package.json files', () => {
    expect(execFileSync('git', ['ls-files', 'native-dist'], { cwd: ROOT, encoding: 'utf8' })).toBe('');
    expect(read('.gitignore').split('\n')).toContain('/native-dist');
    expect(pkg.files).toContain('native-dist');
  });
});

describe('check-release-version.mjs', () => {
  const RELEASE_FILES = [VERSION_SCRIPT, 'package.json', 'compat.json', 'plugins/izzy-ds/.claude-plugin/plugin.json', 'README.md'];
  /** The four places that carry the version, as the release checklist bumps them; `keep` leaves one at `from`. */
  const CARRIERS = ['package.json', 'compat.json', 'plugins/izzy-ds/.claude-plugin/plugin.json', 'README.md'] as const;
  function bump(repo: string, from: string, to: string, keep?: (typeof CARRIERS)[number]): void {
    const json = (rel: string, key: string) => {
      const file = path.join(repo, rel);
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(data[key], rel).toBe(from);
      writeFileSync(file, `${JSON.stringify({ ...data, [key]: to }, null, 2)}\n`);
    };
    if (keep !== 'package.json') json('package.json', 'version');
    if (keep !== 'compat.json') json('compat.json', 'izzyDs');
    if (keep !== 'plugins/izzy-ds/.claude-plugin/plugin.json') json('plugins/izzy-ds/.claude-plugin/plugin.json', 'version');
    if (keep !== 'README.md') {
      const file = path.join(repo, 'README.md');
      const text = readFileSync(file, 'utf8');
      const next = text.replaceAll(`izzy-ds@${from} init`, `izzy-ds@${to} init`).replaceAll(`IZZY-Agency/izzy-ds@v${from}`, `IZZY-Agency/izzy-ds@v${to}`);
      expect(next).not.toBe(text);
      writeFileSync(file, next);
    }
  }
  const installOf = (repo: string) => readFileSync(path.join(repo, 'README.md'), 'utf8');
  const setReadme = (repo: string, text: string) => writeFileSync(path.join(repo, 'README.md'), text); // test input

  it(`passes v<package.json version> on the current tree, from any folder, and refuses another tag`, () => {
    expect(runScript(ROOT, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
    expect(runScript(ROOT, VERSION_SCRIPT, [`v${pkg.version}`], ROOT).status).toBe(0);
    const other = runScript(ROOT, VERSION_SCRIPT, ['v9.9.9']);
    expect(other.status).toBe(1);
    expect(other.out).toContain('v9.9.9');
    for (const bad of [pkg.version, `refs/tags/v${pkg.version}`, `V${pkg.version}`]) expect(runScript(ROOT, VERSION_SCRIPT, [bad]).status, bad).toBe(1);
    expect(runScript(ROOT, VERSION_SCRIPT, []).status).toBe(1);
  });

  it('allows plain releases only: a prerelease, build metadata or a leading zero is refused, saying so', () => {
    for (const tag of [`v${pkg.version}-rc.1`, `v${pkg.version}+build.5`, `v${pkg.version}-rc.01`]) {
      const r = runScript(ROOT, VERSION_SCRIPT, [tag]);
      expect(r.status, tag).toBe(1);
      expect(r.out, tag).toContain('plain releases only');
    }
    for (const tag of ['v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2']) {
      const r = runScript(ROOT, VERSION_SCRIPT, [tag]);
      expect(r.status, tag).toBe(1);
      expect(r.out, tag).toContain('no leading zeros');
    }
    // the same policy for package.json's own version, every carrier bumped alike (test input)
    for (const [to, says] of [
      ['1.2.3-rc.1', 'plain releases only'],
      ['1.2.3+build.5', 'plain releases only'],
      ['01.2.3', 'no leading zeros'],
    ] as const) {
      const repo = scratchRepo(RELEASE_FILES);
      bump(repo, pkg.version, to);
      const r = runScript(repo, VERSION_SCRIPT, [`v${to}`]);
      expect(r.status, to).toBe(1);
      expect(r.out, to).toContain(says);
    }
  });

  it('passes on a copy with every carrier bumped to another version, and names each carrier left behind', () => {
    const repo = scratchRepo(RELEASE_FILES);
    bump(repo, pkg.version, '1.2.3'); // test input: a later release
    const ok = runScript(repo, VERSION_SCRIPT, ['v1.2.3']);
    expect(ok.out).toContain('matches');
    expect(ok.status).toBe(0);
    for (const keep of CARRIERS) {
      const left = scratchRepo(RELEASE_FILES);
      bump(left, pkg.version, '1.2.3', keep);
      const r = runScript(left, VERSION_SCRIPT, ['v1.2.3']);
      expect(r.status, keep).toBe(1);
      expect(r.out, keep).toContain(keep);
    }
  });

  it("refuses when compat.json's izzyDs or the plugin manifest names another version, or none", () => {
    for (const [rel, key] of [
      ['compat.json', 'izzyDs'],
      ['plugins/izzy-ds/.claude-plugin/plugin.json', 'version'],
    ] as const) {
      const repo = scratchRepo(RELEASE_FILES);
      expect(runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
      const file = path.join(repo, rel);
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...data, [key]: '9.9.9' })); // test input
      let r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, rel).toBe(1);
      expect(r.out, rel).toContain(rel);
      const { [key]: _v, ...without } = data;
      writeFileSync(file, JSON.stringify(without)); // test input
      r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, rel).toBe(1);
      expect(r.out, rel).toContain(rel);
    }
  });

  it("reads README.md's Install section only, needs both complete commands there, and compares whole tokens", () => {
    const readme = read('README.md');
    const npm = `npx --prefix=/ izzy-ds@${pkg.version} init`;
    const market = `claude plugin marketplace add IZZY-Agency/izzy-ds@v${pkg.version}`;
    expect(readme).toContain(npm);
    expect(readme).toContain(market);
    const cases: [string, (t: string) => string][] = [
      ['the npm command moved out of the Install section', (t) => `${t.replace(npm, 'npx izzy-ds init')}\n## Elsewhere\n\n\`${npm}\`\n`],
      ['no marketplace command', (t) => t.replace(market, 'claude plugin marketplace add IZZY-Agency/izzy-ds')],
      ['a build suffix on the npm version', (t) => t.replace(npm, `npx --prefix=/ izzy-ds@${pkg.version}+build init`)],
      ['a build suffix on the marketplace ref', (t) => t.replace(market, `${market}+build`)],
      ['a longer version on the npm command', (t) => t.replace(npm, `npx --prefix=/ izzy-ds@${pkg.version}.1 init`)],
      ['another pinned version in the section', (t) => t.replace('### Requirements', `Or \`izzy-ds@9.9.9\`.\n\n### Requirements`)],
    ];
    for (const [name, edit] of cases) {
      const repo = scratchRepo(RELEASE_FILES);
      const changed = edit(installOf(repo));
      expect(changed, name).not.toBe(readme);
      setReadme(repo, changed);
      const r = runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]);
      expect(r.status, name).toBe(1);
      expect(r.out, name).toContain('README.md');
    }
    // the skill route tracks the repository on purpose, and a pin outside the Install section is not the check's
    const repo = scratchRepo(RELEASE_FILES);
    setReadme(repo, `${installOf(repo)}\n## Elsewhere\n\nOld: \`izzy-ds@9.9.9\`.\n`);
    expect(runScript(repo, VERSION_SCRIPT, [`v${pkg.version}`]).status).toBe(0);
  });
});

describe('README install section', () => {
  const readme = read('README.md');
  const install = /\n## Install\n([\s\S]*?)(?=\n## )/.exec(readme)?.[1] ?? '';

  // Only the unreleased 0.0.0 must say so; from the first release on, the test asks nothing about status (L17).
  it.runIf(pkg.version === '0.0.0')('says first that izzy-ds is not published yet, while package.json is 0.0.0', () => {
    expect(install).not.toBe('');
    const first = install.trim().split('\n')[0]!;
    expect(first).toMatch(/not published yet/);
    expect(first).toMatch(/first release/);
  });

  it('names the exact current version on every install line, never @latest', () => {
    expect(readme).toContain(`npx --prefix=/ izzy-ds@${pkg.version} init`);
    expect(install).toContain('npx skills add IZZY-Agency/izzy-ds --skill izzy-ds');
    expect(install).toContain('claude plugin marketplace add pbakaus/impeccable');
    expect(install).toContain(`claude plugin marketplace add IZZY-Agency/izzy-ds@v${pkg.version}`);
    expect(install).toContain('claude plugin install izzy-ds@izzy-ds');
    expect(readme).not.toContain('@latest');
  });

  it('claims a pinned version only for the npm command and the izzy-ds marketplace line', () => {
    expect(install).toContain('The `npx` command and the izzy-ds marketplace line below name the exact version they install.');
    expect(install).not.toMatch(/each names the exact version|every (install )?line names/);
  });

  it('states the requirements, Bun included', () => {
    expect(install).toContain('### Requirements');
    expect(install).toContain("Bun isn't supported in 0.1");
    expect(install).toContain('Node ≥ 22.20');
  });
});

describe('package.json for npm trusted publishing', () => {
  // npm compares repository.url with the publishing workflow's repository, exactly; this is npm's normalized form.
  it('names the GitHub repository in the form npm normalizes to', () => {
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/IZZY-Agency/izzy-ds.git' });
  });
});

// The workflow's shell guards, run in bash as the runner runs them (`bash --noprofile --norc -eo pipefail`). Test inputs:
// a stub `gh` that answers with a JSON list of runs through the real `jq`, temp tarballs, made-up outputs and tags.
describe('release.yml shell guards, run in bash', () => {
  const wf = (parse(releaseRaw) ?? {}) as Record<string, any>;
  const bash = (script: string, env: Record<string, string>) =>
    spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { env: { ...process.env, ...env }, encoding: 'utf8' });

  const ciCheck = String(wf.jobs?.verify?.steps?.[4]?.run ?? '');
  const stubGh = 'gh() { [ "$1" = api ] && [ "$3" = --jq ] && printf "%s" "$GH_JSON" | jq -r "$4"; }\n';
  const runs: [string, unknown[], number, string][] = [
    ['a successful run', [{ status: 'completed', conclusion: 'success' }], 0, ''],
    ['no run', [], 1, 'ci.yml has no push run on main for abc123'],
    ['a run still in progress', [{ status: 'in_progress', conclusion: null }], 1, 'has not finished: its status is in_progress'],
    ['a queued run', [{ status: 'queued', conclusion: null }], 1, 'has not finished: its status is queued'],
    ['a failed run', [{ status: 'completed', conclusion: 'failure' }], 1, 'ended with failure, not success'],
    ['a cancelled run', [{ status: 'completed', conclusion: 'cancelled' }], 1, 'ended with cancelled, not success'],
  ];
  for (const [what, list, status, message] of runs) {
    it(`the CI check on ${what} exits ${status}${message ? ', saying so' : ''}`, () => {
      const r = bash(stubGh + ciCheck, { GH_JSON: JSON.stringify({ workflow_runs: list }), GITHUB_SHA: 'abc123', GITHUB_REPOSITORY: 'IZZY-Agency/izzy-ds' });
      expect(r.status, r.stdout + r.stderr).toBe(status);
      expect(r.stdout).toContain(message);
    });
  }

  const outputCheck = String(wf.jobs?.publish?.steps?.[0]?.run ?? '');
  const GOOD_OUT = { GITHUB_REF_NAME: 'v1.2.3', TARBALL: 'izzy-ds-1.2.3.tgz', SHA256: 'a'.repeat(64), ARTIFACT_ID: '4242' };
  it("accepts pack's outputs for a plain tag", () => {
    const r = bash(outputCheck, GOOD_OUT);
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
  const badOutputs: [string, Record<string, string>, string][] = [
    ['a prerelease tag', { GITHUB_REF_NAME: 'v1.2.3-rc.1', TARBALL: 'izzy-ds-1.2.3-rc.1.tgz' }, 'not a plain release tag'],
    ['a tag with a leading zero', { GITHUB_REF_NAME: 'v1.02.3', TARBALL: 'izzy-ds-1.02.3.tgz' }, 'not a plain release tag'],
    ['another tarball name', { TARBALL: '../izzy-ds-1.2.3.tgz' }, 'pack handed on ../izzy-ds-1.2.3.tgz'],
    ['an upper-case sha256', { SHA256: 'A'.repeat(64) }, '64 lower-case hex digits'],
    ['a short sha256', { SHA256: 'a'.repeat(63) }, '64 lower-case hex digits'],
    ['a sha256 with a newline', { SHA256: `${'a'.repeat(64)}\nb` }, '64 lower-case hex digits'],
    ['an artifact id that is not a number', { ARTIFACT_ID: '42; echo' }, 'artifact id is not a number'],
    ['an empty artifact id', { ARTIFACT_ID: '' }, 'artifact id is not a number'],
  ];
  for (const [what, over, message] of badOutputs) {
    it(`refuses ${what} before the download`, () => {
      const r = bash(outputCheck, { ...GOOD_OUT, ...over });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain(message);
    });
  }

  // ubuntu's sha256sum is GNU's; where it isn't (macOS ships BSD's, with no --strict), a stand-in with GNU's --check
  // behaviour for this one line form runs instead (test input)
  const gnu = /GNU/.test(spawnSync('sha256sum', ['--version'], { encoding: 'utf8' }).stdout ?? '');
  const shim = gnu ? '' : 'sha256sum() { [ "$1" = --check ] && [ "$2" = --strict ] && shasum -a 256 -c; }\n';
  const fileCheck = shim + String(wf.jobs?.publish?.steps?.[3]?.run ?? '');
  const tarball = () => {
    const dir = tempDir('release-file-check');
    const file = path.join(dir, 'izzy-ds-1.2.3.tgz');
    writeFileSync(file, 'test input\n');
    return { dir, file, sha: createHash('sha256').update('test input\n').digest('hex') };
  };
  it('accepts the downloaded tarball when it is a regular file with the digest pack gave', () => {
    const { file, sha } = tarball();
    expect(bash(fileCheck, { TARBALL: file, SHA256: sha }).status).toBe(0);
  });
  // pack's side of what native-ios verified (docs/releasing.md, "Native jobs")
  const compareStep = (wf.jobs?.pack?.steps ?? []).find((s: any) => String(s.run ?? '').includes(VERIFIED.ios!.compare[1]!));
  it("compares the unpacked checker with native-ios's digest: the same passes, another and an empty one fail", () => {
    const dir = tempDir('release-checker-compare');
    write(dir, 'native-dist/ios/izzy-ds-swift-check', 'test input\n');
    const sha = createHash('sha256').update('test input\n').digest('hex');
    const compare = (SHA256: string) => bash(`cd ${JSON.stringify(dir)}\n${shim}${String(compareStep?.run ?? 'exit 99')}`, { SHA256 });
    const same = compare(sha);
    expect(same.status, same.stdout + same.stderr).toBe(0);
    expect(compare('b'.repeat(64)).status).toBe(1);
    const empty = compare('');
    expect(empty.status).toBe(1);
    expect(empty.stdout).toContain('native-ios gave no sha256');
  });
  it('refuses a symbolic link, a missing file and another digest', () => {
    const { dir, file, sha } = tarball();
    const link = path.join(dir, 'link.tgz');
    symlinkSync(file, link);
    const linked = bash(fileCheck, { TARBALL: link, SHA256: sha });
    expect(linked.status).toBe(1);
    expect(linked.stdout).toContain('is not a regular file');
    expect(bash(fileCheck, { TARBALL: path.join(dir, 'none.tgz'), SHA256: sha }).status).toBe(1);
    expect(bash(fileCheck, { TARBALL: file, SHA256: 'b'.repeat(64) }).status).not.toBe(0);
  });
});

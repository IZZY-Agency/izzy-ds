# Migrate raw values to tokens, one wave at a time

Use this after adoption ([adopt.md](adopt.md)), when a scope is at `baseline` and `.izzy-ds/baseline.json` holds the findings the project had that day. Each wave is one pull request: it replaces the raw values in one set of files with tokens, and removes what it fixed from the baseline. The baseline only shrinks. When a scope is ready, it moves to `strict`.

SwiftUI and Jetpack Compose are not in this version: the scopes are `core` and `web`.

Read `../SKILL.md` first: its hard rules apply to every step. Below, `npx izzy-ds <command>` is the short form of the command as izzy-ds prints it.

## One wave

1. **Choose the files with the developer.** Read `.izzy-ds/baseline.json` (never edit it by hand): each entry names its rule, its file and the message `check` gave. Pick a set of files small enough to review in one pull request, for example one component, one stylesheet, or one rule across a folder. Start a branch for it.
2. **Fix the findings in those files.** Use only tokens that exist, the way each finding's message names them (for example `var(--<prefix>-<token>)`). Remove a custom property the token output now provides instead of declaring it again (`web/registry-redeclared`). When a value has no token, do not invent one: propose it to the developer and change the token source first ([token-change.md](token-change.md)). Do not touch files outside the set.
3. **Check.** Run `npx izzy-ds check` over the whole repository. It exits 0, and its summary line counts fewer baselined findings than before the wave. A new finding fails it: fix that too, in the same files.
4. **Shrink the baseline.** Run `npx izzy-ds check --update-baseline`. It runs the same check and removes from `.izzy-ds/baseline.json` the entries this run shows were fixed, and prints `baseline: removed <n>`. It writes the file directly, without a plan. It prunes only the scopes that ran in full, so run it without `--files` or `--changed`. Show the developer the diff of `.izzy-ds/baseline.json`.
5. **Open the pull request.** Commit the files and `.izzy-ds/baseline.json` together. The baseline is code-owned, so a code owner reviews the wave.

A finding that the developer decides to keep is accepted into the baseline only on their word, with their reason: `npx izzy-ds check --accept <id> --reason "<who>: <why>"`, where `<id>` is the finding's id from the last run (at least 8 hex characters). This is the only way an entry is added.

## Raise a level

A scope moves one step at a time: `observe`, then `baseline`, then `strict`. At `strict` a not-run unit blocks too, and a scope takes no gaps. Raise when the developer decides; the usual moment is when the waves have emptied that scope's part of the baseline. A raise may leave baselined findings: its plan says how many and how to prune them.

1. **See what is ready.** Run `npx izzy-ds doctor`. Its `readiness` lines say, per scope, whether it is ready for the next level and what is missing, for example `core: baseline → strict ready` or `web: baseline → strict not ready: rendered checks not run`. `doctor` changes no file.
2. **For `web`, make the rendered checks run.** `web` moves to `strict` only on the rendered evidence of a whole check: the project needs something to render its components with (Storybook, or `platforms.web.options.rendered` in `.izzy-ds/config.json`), and no gap left. Then run `npx izzy-ds check` over the whole repository (without `--files` or `--changed`): it runs the rendered stage and keeps the report the raise reads. Fix what it lists. `core` needs no rendered run.
3. **Plan the raise, then apply.** Run `npx izzy-ds adopt --level <scope>=<level> --reason "<who>: <why>"` for one scope and one step (`core=strict`, `web=strict`), in the developer's words. It writes only the plan. It refuses while the scope is not ready, and says what to do next, for example `web isn't ready for strict: not-run: web:rendered:setup. Next: make each unit that did not run able to run (strict takes no gaps); then run … check over the whole repository …; then run … adopt --level web=strict --reason "<who>: <why>" again`. Do that, then run it again. Show the developer `.izzy-ds/plan.diff`, then run the `next:` line it printed. Commit `.izzy-ds/config.json` and `.izzy-ds/journal.json`.
4. **Check.** Run `npx izzy-ds check`. It exits 0 at the new level.

A scope at `observe` moves to `baseline` with `adopt --baseline`, as the adopt playbook's step 6 says: while there is no baseline, `--level` refuses and names that command. Lowering a level is the same command with the lower level, and the developer's reason.

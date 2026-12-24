---
name: izzy-ds
description: Set up and run izzy-ds, the kit that makes a team's own design system enforceable for AI agents on web, SwiftUI and Jetpack Compose. Use when installing izzy-ds in a new or existing project, adding or changing a component or token, syncing a design-system home repository, migrating raw values to tokens, or when an izzy-ds command, plan or hook message appears.
license: MIT AND CC-BY-4.0
---

# izzy-ds

The izzy-ds command line does the mechanical steps: it plans changes, applies them, builds the token files and checks the project. You do the work that needs a decision, with the developer. The kit never invents a value. Neither do you.

This version covers web projects: setting up a new one, adopting an existing one, building a component, changing a token, and migrating raw values to tokens in waves. It also sets up, adopts and checks SwiftUI apps, on macOS with a full Xcode; on another system `check` reports their iOS units as not run. It also sets up, adopts and checks Jetpack Compose apps, with a JDK 21, the Android SDK and the Android tools that `tools fetch android` downloads once. On a developer's machine a plain `check` runs a Compose app's rendered checks (screenshots, accessibility) on the JVM with the kit's preview tester, reported as CI-only. In CI those checks judge: the screenshots on the JVM and the accessibility on an Android emulator, and a Compose screenshot without its reference fails there. The installed CI runs the core checks in one job and Android's, the emulator included, in another. A SwiftUI or Compose component is written in the app: the new-component playbook's build steps are for the web, and its **In a SwiftUI app** and **In a Jetpack Compose app** say what holds there. The one command that is not built is named below, so you never reach for it.

## Hard rules

- Apply a plan only as **Applying a plan** below says: the developer approves the diff, and you run the printed `apply --plan <digest>` line exactly. Never add `--yes`.
- Never run `trust` yourself, and never answer its question: it records the developer's own decision to trust the repository, in a terminal, where they type `trust`. When a message asks the developer to trust the repository, pass on the command it names, for them to run in a terminal.
- Never edit a generated file: anything `build` writes (`tokens-dist/`, the token outputs, `specs/index.md`, the DESIGN.md front matter). Never edit `.izzy-ds/baseline.json`, `.izzy-ds/journal.json` or `.izzy-ds/manifest.json`. Change the source and run `build` again.
- Use exact versions. Never write a version range or a floating tag such as `latest`.
- Run izzy-ds the way the last line the CLI printed names it. Before the first install that is `npx --prefix=/ izzy-ds@<version> --root <root> <command>`. After it, that is `<packageDir>/node_modules/.bin/izzy-ds <command>`. The playbooks write `npx izzy-ds <command>` for short. That runs the installed copy only when `packageDir` is `.`. Copy the printed form, and do not retype it from memory.
- The first command needs izzy-ds at the exact version the developer names, from the registry their npm is set to. How this version is obtained is in the izzy-ds README's Install section and, before a release, the web getting-started guide's "What does not work yet". If `npx` can't find that version, stop and ask the developer; never switch to another version or source. Before the wiring is committed, look at where the lockfile says izzy-ds came from: CI installs from that address, so it must be one CI can reach. If it is not (a registry on this machine), tell the developer before they commit.
- Never invent content. A colour, a name, a locale, an accessibility level, an owner, a brand or a product fact is the developer's decision. Ask. If nothing answers, leave it out and say so.

## Applying a plan

The planning commands (`init`, each phase of `adopt`, `sync`, `update`, `remove`) write only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`, and print a `next:` line that names `apply --plan <digest>`. Every apply in every playbook goes the same way:

1. **The plan is clean.** It exited 0. Exit 1 means conflicts: it prints a `conflict:` line for each path and still prints the apply line, which `apply` refuses. Show no apply line then: tell the developer what each `conflict:` line says, resolve it with them, and plan again. Exit 2 is an error that planned nothing: read its message.
2. **The developer approves the diff.** Show them `.izzy-ds/plan.diff`, including its hooks section, and wait for their approval of this diff.
3. **Run the printed line exactly.** Run the `apply --plan <digest>` line the planning command printed, and no other. Never add `--yes`.
4. **A confirmation is the developer's.** When `apply` asks for one (it would replace text someone edited, a CODEOWNERS change, the word `remove`), or refuses without a terminal and names `--yes`, give the developer the printed `apply --plan <digest>` line to run in their terminal, where they answer it.
5. **A stale plan is planned again.** `the plan is stale: … re-run the command that made it`: a file changed after the plan was made. Run the planning command again and show the new diff.
6. **An interrupted apply** prints how to recover (`apply` again, or `apply --rollback`). Pass that command on to the developer. Never edit `.izzy-ds/journal.json` or `.izzy-ds/manifest.json`.

Some commands write without a plan: `build`, `check --update-baseline`, `check --accept`, `attest` and `web update-screenshots`. Show the developer the diff of what they wrote before you commit it.

## Which playbook

| You are | Read |
| --- | --- |
| Setting up izzy-ds on a new project | [playbooks/init.md](playbooks/init.md) |
| Setting up izzy-ds on a project that already has code and styles | [playbooks/adopt.md](playbooks/adopt.md) |
| Building a component other code builds on | [playbooks/new-component.md](playbooks/new-component.md). It holds the definition of done, and its review step links [unslop.md](unslop.md). |
| Changing a token, in the home or, through `sync`, in a consumer | [playbooks/token-change.md](playbooks/token-change.md) |
| Replacing baselined raw values with tokens, or raising a level | [playbooks/migration-wave.md](playbooks/migration-wave.md) |
| Writing or reading `.izzy-ds/adoption/proposal.json` | [reference/proposal.md](reference/proposal.md) |
| Reviewing a screen for generic design | [unslop.md](unslop.md) |

If the work fits no playbook, say so to the developer. Do not improvise one from this file.

## Commands

Every row is built. Run a command as the hard rules say.

| Command | What it does |
| --- | --- |
| `init` | Plans the wiring of izzy-ds into the repository. Writes only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`. |
| `init --scaffold` | Plans the project setup, after the wiring is applied. Needs `--role`, `--locales`, `--source-locale` and `--a11y`. |
| `init --page` | Renders `.izzy-ds/adoption/proposal.html` from `.izzy-ds/adoption/proposal.json`. |
| `apply` | Applies the plan in `.izzy-ds/plan.json`. Use it with `--plan <digest>`, after the developer has approved the diff. |
| `build` | Writes the generated files from the token source. |
| `check` | Checks tokens, specs, source and rendered components. Exits 0 when nothing blocks. |
| `doctor` | Reports, read-only, what is stale, missing or out of date in the setup (outputs, specs, each platform's check errors, whether `check` fails at the current levels, required tokens, versions, hooks, trust, the kit's files) and how ready each platform is for the next level. Without `--rendered` izzy-ds starts no project build and writes nothing of its own into the project; code the project supplies to its own compiler (a Tailwind plugin) can still have effects. A source check that needs a build (Android Lint, the iOS String Catalog check) is listed as `not verified`, which means nobody looked, not that it passed. For Android it also reads the app module's own manifests, build file and version catalog. A manifest that says `android:supportsRtl="false"`, with nothing else read that says otherwise and no applied plugin or script izzy-ds does not know, is a problem. A line that says `could not tell` is not a problem: it names what was read, and the line to add if a build shows it is needed or where to look first, because a library, a plugin or a script can supply what those files lack. The line about Material 3 is of that kind: it comes only where the app applies the kit's plugin and does not declare Material 3 itself, and it is never a problem. Exits 1 when it reports a problem. `--rendered` also runs the rendered stage and those source checks as `check` does, which writes the project's build output and the ignored `.izzy-ds/cache/` folder. The migration-wave playbook reads its readiness lines. |
| `adopt` | Adopts izzy-ds in an existing project, one phase per run: alone, a read-only scan that writes only `.izzy-ds/adoption-report.md`; then `--wire`, `--propose`, `--import` (or `--home` for a consumer), `--baseline` with `--reason` to record today's findings in the baseline and move every scope at `observe` to `baseline` (it runs the whole check, so where rendered options are set the project's build runs and writes its output), and `--level` with `--reason` to change one level (a raise takes one step and is refused until the scope is ready). On an Android or iOS project, `--baseline` and a raise also run the source checks that need the project's build (Android Lint, the iOS String Catalog check), and that build writes its output. Used by the adopt and migration-wave playbooks. |
| `attest <Spec>` | Records that the review sequence ran over a component's current context, in `.izzy-ds/reviews/<kebab-name>.json`. Run it after the last audit, with the sequence for the platforms the spec lists that the project sets up. Web alone: `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit unslop polish audit --p0 <n> --p1 <n>`. iOS alone: `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit.native unslop polish audit.native --p0 <n> --p1 <n>`. Web and iOS: `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit audit.native unslop polish audit audit.native --p0 <n> --p1 <n>`. `audit.native` is impeccable's `audit` run on the SwiftUI or Compose files, which reads its native reference. A spec that lists `android` takes the same sequences as one that lists `ios`. It exits 1 and writes nothing while P0 or P1 findings are left. The record is your claim that the reviews ran, not proof: a code owner reviews it. `check` fails the component once anything in that context changes. |
| `sync` | In a consumer repository, plans mirroring the pinned home; `--ref <tag>` moves the pin to another release tag of the same home. Used by the token-change playbook. |
| `trust` | Records the developer's decision to trust the repository for the izzy-ds hook on this machine: shows what it records, then asks the developer to type `trust` in a terminal. Only the developer runs it. `--status` says whether the repository is trusted and what changed since, with no terminal, so you may run that; `--revoke` removes the record. Both show more than 10 files of one kind under one folder as one line; `--all` lists each one. With `platforms.android.options.javaHome`, `trust` also records that JDK. A large JDK bundle (one inside an IDE, or one with extra tools) can take the record past its 1 GiB limit, and `trust` answers "too large to verify". The way out: point `javaHome` at a plain JDK 21, or remove `javaHome` and let izzy-ds use a JDK 21 from `JAVA_HOME` or `PATH`. |
| `update` | Plans bringing the kit's files (the skill copies, the AGENTS.md block, the spec templates, the workflow, the hook entries) and the `izzy-ds` dev dependency to the izzy-ds version that runs it. Like the other planning commands it writes only the plan; `apply` asks before it replaces text in a kit block that the kit didn't write. No playbook uses it. |
| `migrate` | Plans moving `.izzy-ds/config.json` and the specs under `specs/` to the formats this version reads. This version reads only the first format of each, so on today's files it plans nothing, and it refuses a file a newer izzy-ds made. No playbook uses it. |
| `remove` | Plans removing izzy-ds from the project: undoes its edits, deletes its files, empties its blocks; the config, tokens and outputs stay as project files. It prints the whole diff. `apply` asks the developer to type `remove` in a terminal; never pass `--yes` for them. No playbook uses it. |
| `web update-screenshots` | Records the screenshots the rendered stage compares. It runs on linux only. Used by the new-component playbook. |
| `tools fetch android` | Downloads the pinned tools of the Android source checks (about 155 MB) into the per-user cache and checks each file's sha256. `check` never downloads them: on a Compose app, the developer runs it once on each machine, and the installed CI runs it. `--all` also fetches the optional packs. The init and adopt playbooks name it. |

The hook command the agent hooks run is a silent stub in this version: it exits 0 and prints nothing, so it checks nothing and never blocks an edit.

Exit codes of `init`: 0 planned or written, 1 planned with conflicts (`apply` refuses it until they are resolved), 2 an error.

## Credits

`unslop.md` adapts [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)) and is licensed CC BY 4.0; the rest of the skill is MIT.

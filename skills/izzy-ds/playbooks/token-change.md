# Change a token

Use this when a value of the design system changes: a colour, a size, a font, a radius. Tokens change in one place, the home repository, and flow one way: the home releases them with a tag, and each consumer moves its pin to that tag in a pull request of its own. A repository that is both home and consumer (`"role": "both"`) does the home half only.

Never change a value on your own. The developer decides the new value and the reason. Never edit a generated file (`tokens-dist/`, the DESIGN.md front matter, `.impeccable/design.json`) to change a value: change the source in `tokens/`, then build.

Read `../SKILL.md` first: its hard rules apply to every step, and every apply goes as its **Applying a plan** says. Below, `npx izzy-ds <command>` is the short form of the command as izzy-ds prints it.

## In the home

1. **Edit the source.** Start a branch. Change the token in `tokens/` (the files the resolver `tokens/izzy-ds.resolver.json` names, for example `tokens/brands/<brand>.tokens.json`) to the value the developer gave, and write their reason where the next reader sees it: in the token's `$description` when it helps, and in the pull request.
2. **Update the expected outputs.** `tokens/tests/` pins what each token resolves to per brand and appearance. A changed value fails `core/expected-output` (`color.action.primary in <brand>/<appearance> is <new>, expected <old>`) until the case says the new value. Change the case with the developer: it records that the change is meant.
3. **Build.** Run `npx izzy-ds build`. It rewrites the token outputs, the DESIGN.md front matter, `.impeccable/design.json` and the home artifact in `tokens-dist/`.
4. **Check.** Run `npx izzy-ds check`. It exits 0 when nothing blocks. A finding a new value causes (a contrast pair, a spec's tokens) is fixed in this change. A stable component that uses the token has a stale review record now (`check` fails it), and its screenshots may differ: take it through [Changing a stable component](new-component.md#changing-a-stable-component), in this change. Never accept either into the baseline.
5. **Open the pull request.** Run `npx izzy-ds check` once more: it exits 0. Commit the source, the test cases, everything `build` wrote, and the new review records and screenshots, together. Where `.izzy-ds/codeowners` names owners, `tokens/` is code-owned and a code owner reviews it.
6. **Release.** After the merge, the developer tags the merge commit `izzy-ds-home@<semver>` (the version is theirs to choose) and pushes the tag. The version has no `+` build part (`1.2.0`, `1.2.0-rc.1`): a pin takes letters, digits and `. _ / @ -` only. Consumers can only move to a pushed tag.

## In a consumer

1. **Move the pin, then apply.** Start a branch. Run `npx izzy-ds sync --ref izzy-ds-home@<semver>` with the tag the developer names. It fetches that tag from the home `.izzy-ds/config.json` pins (the `home.url`: an `https://` git URL, or a relative path inside this repository to the home's git repository), verifies every file of the home's artifact against its digest, and plans the mirror in `.izzy-ds/home/`, the home's copies (`PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` at the root, and in the package folder when it is not the root), and the new pin. What it prints decides the next step:
   - `planned … step(s)`, exit 0: its `note:` line names the new tag, commit and artifact digest, and the ones they replace. Show the developer `.izzy-ds/plan.diff`. Wait for the developer to approve this diff, then run the printed `apply --plan <digest>` line exactly ([Applying a plan](../SKILL.md#applying-a-plan)).
   - `the mounted home already matches the pin; nothing to apply`, exit 0: nothing changes. There is no apply line.
   - `conflict(s)`, exit 1: tell the developer what each line says, resolve it with them, and run `sync` again. Run no apply line.
   - An error, exit 2 (the tag can't be fetched, a file doesn't match its digest, a ref izzy-ds refuses): there is no plan. Ask the developer for a pushed tag of a home release that `build` made, and run `sync` again.
   - A note `<file>: a project file is in the way of the home's copy, so sync leaves it as it is`: this repository has its own `PRODUCT.md` or `DESIGN.md`. Keep it, and ask the developer where its content belongs (the home is where it reaches every consumer). After they moved it, run `sync` again.
2. **Check.** Run `npx izzy-ds check`. It compares the root `DESIGN.md` and `.impeccable/design.json` with the home's artifact: a copy that was edited fails it, and the finding names the file and the `sync` command that restores it; never edit the copies by hand. This repository's checks read the home's tokens and specs from the mirror, so a finding here is the new value meeting this repository's code: fix it in this change, or, if the value is wrong, go back to the home. A stable component here goes through [Changing a stable component](new-component.md#changing-a-stable-component).
3. **Open the pull request.** Read `git status`: commit everything the apply changed (the pin in `.izzy-ds/config.json`, `.izzy-ds/journal.json`, `.izzy-ds/manifest.json`, `.izzy-ds/home/`, the home's copies, a CODEOWNERS block when the plan changed it) and the code, review records and screenshots you changed, together.

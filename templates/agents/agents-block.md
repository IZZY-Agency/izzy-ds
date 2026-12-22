## Design system: izzy-ds

This project's UI is built on its own design system, enforced by izzy-ds. These rules apply to every agent working here.

At the start of every session, in order:

1. Read `PRODUCT.md` and `DESIGN.md`. In a consumer repository (`"role": "consumer"` in `.izzy-ds/config.json`) they are synced copies of the home's, so never edit them there.
2. Read `specs/index.md` (in a consumer, `.izzy-ds/home/specs/index.md`), then only the specs the task touches.
3. Use only tokens that exist. If a value is missing, propose a token change in `tokens/` with the reason instead of writing a raw value. Consumers propose it in the home repository.

While building:

- impeccable's craft floor applies to every UI edit, and its detector hook reports on web files.
- The izzy-ds hook checks edited Swift and Kotlin files. If it reports that it is suspended, ask the developer to run `npx izzy-ds trust` in a terminal. Never run `izzy-ds trust` yourself.
- Never edit generated files: `tokens-dist/`, the DESIGN.md frontmatter, `.impeccable/design.json`, `specs/index.md`, `.izzy-ds/home/` and, in a consumer, `PRODUCT.md` and `DESIGN.md`.
- `/impeccable document` edits only the DESIGN.md prose.
- `npx izzy-ds <cmd>` in this block is short for the command the izzy-ds CLI prints, `<packageDir>/node_modules/.bin/izzy-ds <cmd>`, with `packageDir` from `.izzy-ds/config.json`. Never run an unversioned `npx izzy-ds` in a repo where izzy-ds isn't installed.
- Never edit `.izzy-ds/baseline.json`, `.izzy-ds/journal.json` or `.izzy-ds/manifest.json` by hand.
- Commands that change the setup (`izzy-ds init`, `adopt`, `sync`, `update`, `migrate`, `remove`) only write a plan. Show `.izzy-ds/plan.diff` to the developer, and run `npx izzy-ds apply` only after they approve it.

Before calling a component or screen done:

1. `npx izzy-ds check` passes.
2. Its spec exists and lists the tokens the code uses.
3. impeccable `harden` has run, then `audit` (web) or `audit.native` (iOS, Android) with no P0 or P1 findings, then the unslop review (`unslop.md` in the izzy-ds skill), then `polish`, then one more audit. Record it with `npx izzy-ds attest`, as the izzy-ds skill describes.
4. Screenshots exist for light and dark, left-to-right and right-to-left, and default and largest text size.

In a Jetpack Compose app, on a developer's machine a plain `npx izzy-ds check` runs Android's rendered checks on the JVM with the kit's preview tester, reported as CI-only and recording no reference screenshot, but in CI those checks need the kit's emulator test, which is not in this version: there a plain `npx izzy-ds check` exits 1 on `android:rendered:jvm`, so for Android 1 reads `npx izzy-ds check` passes on a developer's machine and `npx izzy-ds check --platform android --stage freshness spec source` passes in CI, and 4 does not apply. In a repository that also has web or iOS, their rendered checks and screenshots stay part of done: `npx izzy-ds check --platform web` (or `ios`) passes as well, and 4 holds for them.

The `izzy-ds` skill has the playbooks for setup, adoption, new components, token changes and migration waves.

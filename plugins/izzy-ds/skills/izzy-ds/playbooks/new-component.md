# Build a new component

Use this when the developer asks for a component other code will build on: a button, a field, a card. It starts from a spec, builds the component on the web, runs the checks and the reviews, records the screenshots, and records that the reviews ran. A component is done when it meets the definition of done at the end of this file, the same list the AGENTS.md block gives.

The steps below build the component on the web; in a SwiftUI app, follow **In a SwiftUI app** below, and in a Jetpack Compose app, **In a Jetpack Compose app**. A spec lists the platforms the component is implemented on, each with its `implementations` entry.

Read `../SKILL.md` first: its hard rules apply to every step, and every apply goes as its **Applying a plan** says. Below, `npx izzy-ds <command>` is the short form of the command as izzy-ds prints it.

In a consumer repository the spec lives in the home: follow **In a consumer repository** at the end instead.

## Before you start: what renders the component

The rendered stage renders each state of the component and compares screenshots. What it renders with is in `.izzy-ds/config.json`, under `platforms.web.options.rendered.gallery`:

- `"kind": "states-route"`: an Astro app, set up by izzy-ds. Go on.
- `"kind": "storybook"`: Storybook. Go on.
- No `rendered` option (a React or Vite app without Storybook, with the gap `web:rendered:setup`): nothing renders, so no state is checked in a browser and no screenshot exists. A passing `check` with that gap is not rendered coverage, and the component can't meet the definition of done. Finish the rendered setup with the developer first: they add Storybook to the package (or write `platforms.web.options.rendered` themselves). Then run the setup phase again with the flags it was first given (`npx izzy-ds init --scaffold …` or `npx izzy-ds adopt --import …`) and show the developer `.izzy-ds/plan.diff`. Wait for the developer to approve this diff, then run the printed `apply --plan <digest>` line exactly ([Applying a plan](../SKILL.md#applying-a-plan)). Do every adapter step its apply prints (for Storybook: register the izzy-ds decorator in the preview file) before step 2. The gap stays until a level raise removes it ([migration-wave.md](migration-wave.md)).

## Steps

1. **Write the spec.** Copy `.izzy-ds/templates/specs/component.md` to `specs/components/<kebab-case-name>.md`. Fill every field with the developer; nothing in it is yours to decide:
   - `name` in PascalCase, and `status: draft` until step 6.
   - `platforms: [web]` here. Remove the entries of every other platform under `tokens`, `a11y.min-target` and `implementations`.
   - `tokens.web`: the tokens the component will use, by their token names. Only tokens that exist; a value without a token is a token change first ([token-change.md](token-change.md)).
   - `states`, `a11y`, `i18n`, `implementations.web` (the file you will write) and `fixtures`, then every section of the body. No `__PLACEHOLDER__` left.

   Run `npx izzy-ds build`, which rewrites `specs/index.md`.
2. **Build it on the web, with its gallery.** Write the component at the path the spec names, with only the tokens the spec lists. Then give each state of the spec a gallery entry, as the project renders:
   - **Astro (`states-route`).** A gallery file for the component under `src/izzy-ds/gallery/` and a `<Component>.states.ts` file beside it. When they are missing, `check` reports `NOT-RUN` units whose text names both paths. The kit's states page renders each gallery file in a bare document with none of the project's layouts, so a gallery file that needs the project's global stylesheets (token CSS, fonts, base styles) imports them itself, or renders inside one frame component that does.
   - **Storybook.** A story file for the component. Its `title` ends in the component's name (`Components/Button`), and each state is one named export whose name, in kebab case, is the state's name in the spec (`PseudoLong` is `pseudo-long`).
   - **Your own `rendered` options.** The states index the options name lists each state as `{ "component": …, "state": … }` (in `{ "v": 1, "entries": [ … ] }`), and the page renders it.
3. **Check.** Run `npx izzy-ds check`. Fix what it reports, in the component or with the developer in the spec; never weaken the check. Two results wait for step 5: on Linux, at `baseline` or `strict`, each new state fails `web/screenshot-missing` (`no committed screenshot …`), because no reference image exists yet; on another system the screenshot unit is not run (`screenshots compare only on linux`). A rendered unit that did not run because a browser, a build or a tool is missing names what it needs: get it in place with the developer and run `check` again.
4. **Review.** Run impeccable's reviews in the agent chat, in this order: `harden`, then `audit`, then the unslop review ([unslop.md](../unslop.md)), then `polish`, then `audit` again. Fix what each one finds before the next. Two gates: after the first `audit`, fix its findings and run `audit` again until it reports no P0 and no P1 finding, before the unslop review; the same after the last `audit`, before step 6. Write down the counts the last `audit` reported: step 6 records them. If you can't run a review or can't read its counts, stop and tell the developer.
5. **Screenshots.** The rendered stage renders each state in every appearance the project maps (the `pr` matrix: the default brand; the `nightly` matrix that CI runs on `main` and each night: every brand, appearance and real locale), left-to-right and right-to-left, at the default and the largest text size, and compares the screenshots on Linux only. Record both matrices where CI renders, on Linux in the pinned Playwright image: `npx izzy-ds web update-screenshots`, then `npx izzy-ds web update-screenshots --tier nightly`. On another system the command refuses. Show the developer the images before you commit `.izzy-ds/web/screenshots`, then run `npx izzy-ds check` and `npx izzy-ds check --tier nightly` there: both pass. Adding an appearance or a locale is the developer's decision, never a step to get a screenshot.
6. **Mark it stable and record the reviews.** When the developer agrees the component is done, set `status: stable` in the spec and run `npx izzy-ds build`. Then run `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit unslop polish audit --p0 <n> --p1 <n>`.
   - `<x.y.z>` is the version of the impeccable skill the reviews ran with: the `version` in the front matter of the impeccable skill your agent loaded (`.claude/skills/impeccable/SKILL.md`, `.agents/skills/impeccable/SKILL.md` or `.cursor/skills/impeccable/SKILL.md`). It can differ from the `impeccable` installer version in `package.json`. izzy-ds checks only its form. If you can't tell which version ran, ask the developer.
   - `<n>` are the counts the last `audit` reported, never a number you did not see.
   - It writes `.izzy-ds/reviews/<kebab-case-name>.json`, and exits 1 and writes nothing while a P0 or P1 finding is left. The record is your claim that the reviews ran, not proof; where the project sets code owners, a code owner reviews it. A `draft` spec needs no record; a `stable` one without it fails `core/attestation-missing`.
7. **Check, then open the pull request.** Run `npx izzy-ds check` over the whole repository: it passes. Commit the spec, the component, its gallery entries, the screenshots, `.izzy-ds/reviews/<kebab-case-name>.json` and what `build` wrote, together.

## In a SwiftUI app

The component is a SwiftUI view in the app. Take it through steps 1 and 3 to 7 above, with these differences:

- **Spec (step 1).** `platforms` lists `ios`, and `web` too when the component is also implemented on the web. Fill `tokens.ios`, `a11y.min-target.ios` and `implementations.ios`, the Swift file you will write.
- **Build it in the app, with its gallery** (in place of step 2). Write the view at the path `implementations.ios` names, with only the tokens the spec lists. Give each state of the spec a gallery entry in `IzzyGalleryStates.swift`, the file setup wrote, in its `DEBUG` branch, as its comment says: `IzzyGalleryState("<Name>", "<state>") { <the view> }`, with the spec's `name`.
- **Check (step 3).** The iOS units run on macOS with a full Xcode; on another system `check` reports them as not run. A unit that did not run names what it needs. When the app has a String Catalog, `check` builds it offline from the packages the app pins, checked out in `.izzy-ds/cache/ios/CatalogSourcePackages`, and never fetches them: before the first check on a Mac, and again after `Package.resolved` changes, run the package resolve command that setup printed after its apply, or the one the `ios:source:catalog-build` error prints, from the repository root. The iOS CI workflow runs the same command before each check. Each state also runs Apple's accessibility audit (`ios/a11y-*`), which, like axe on the web, reports no contrast issue on a control that is not enabled. A SwiftUI `TextField` is one line high whatever frame it is given, so give its bordered box at least 44 pt, the identifier `ds.control.<name>` and a tap that focuses the field: the 44 pt check then judges the box, not the line.
- **Reference snapshots (step 5).** The rendered stage compares a snapshot of each state with its reference image in the folder `platforms.ios.options.snapshots` names (by default `IzzyDSSnapshots` beside the Xcode project), and only on Xcode 27.0 with the simulator the options name. On another Xcode those units are not run on a developer's Mac, and CI must run Xcode 27.0. Where snapshots compare, a state with no reference blocks `check`. Record the missing references on a Mac with Xcode 27.0, never in CI: `IZZY_DS_IOS_RECORD_SNAPSHOTS=missing npx izzy-ds check --platform ios`, then the same with `--tier nightly`. Each state recorded reads `snapshot recorded; run again to compare`. Show the developer the images, commit the folder, and run `npx izzy-ds check` and `npx izzy-ds check --tier nightly` again: the snapshots compare. A team without Xcode 27.0 can't record references.
- **Reviews and the record (steps 4 and 6).** The same order, with impeccable's `audit` run on the SwiftUI files, which reads its native reference. Record it with `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit.native unslop polish audit.native --p0 <n> --p1 <n>`, or, for a spec that lists web too, `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit audit.native unslop polish audit audit.native --p0 <n> --p1 <n>`.

## In a Jetpack Compose app

The component is a composable in the app. Take it through steps 1, 3, 4, 6 and 7 above, with these differences:

- **Spec (step 1).** `platforms` lists `android`, and `web` too when the component is also implemented on the web. `implementations.android` names the Kotlin file, in a folder that `platforms.android.components` covers.
- **No Android gallery and no Android screenshots (steps 2 and 5).** The rendered checks of a Compose app (screenshots, accessibility) are not in this version, so there is no Android gallery entry to write and no Android screenshot to record. A spec that lists web too still takes steps 2 and 5 for its web component.
- **Check (steps 3 and 7).** Run `npx izzy-ds check --platform android --stage freshness spec source`, and, for a spec that lists web too, `npx izzy-ds check --platform web`. A plain `npx izzy-ds check` exits 1 on `android:rendered:jvm`, the rendered checks of Android that are not in this version. The source checks need a JDK 21, the Android SDK and the tools of `npx izzy-ds tools fetch android`; a check without one names what is missing. At `pr` they also run Android Lint through the app's build, on the layouts of the app and of the modules it depends on. The optional Compose lints reach a library module only when its own build adds them, and `check` names the line that does.
- **Reviews and the record (steps 4 and 6).** As in a SwiftUI app: impeccable's `audit` runs on the Kotlin files as `audit.native`, and the record takes the same `attest` line, `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit.native unslop polish audit.native --p0 <n> --p1 <n>`, or, for a spec that lists web too, `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit audit.native unslop polish audit audit.native --p0 <n> --p1 <n>`.

## Changing a stable component

The record covers the component, its spec, its gallery, the tokens it uses (their values), the foundations specs, PRODUCT.md and DESIGN.md. Any change to one of them (a token change, a migration wave, a fix) makes it stale: `check` fails the component until the reviews run again. Run the whole sequence of step 4 on the changed component and record it with `attest` (step 6). When a screenshot differs, confirm with the developer that the change is meant, then record it again as step 5 says; never record over a difference nobody explained. A stale record or a screenshot difference is never accepted into the baseline.

## In a consumer repository

A consumer's checks read the specs from `.izzy-ds/home/specs`, the mirror of the home, which you never edit. Each action happens in the repository named:

1. **In the home**: step 1, with `status: draft`. If the home builds web itself, its check needs the component at the path the spec names (`web/spec-implementation-missing`), so the home does steps 2 and 3 for its own app first; a home without web releases the spec alone. Run `npx izzy-ds build` and `npx izzy-ds check` there, commit, and after the merge the developer tags the release (`izzy-ds-home@<semver>`) and pushes the tag.
2. **In the consumer**: move the pin to that tag as [token-change.md](token-change.md) says (`npx izzy-ds sync --ref izzy-ds-home@<semver>`, then the apply). Only after that apply, do steps 2 to 5 here.
3. **In the home**: when the developer agrees the component is done, set `status: stable` in the home's spec, build, check, and release a new tag. If the home builds web, its own component needs its reviews and its `attest` there first (step 6).
4. **In the consumer**: move the pin to the new tag, apply, run step 6's `attest` here (the record covers this repository's component and the mirrored spec), then step 7. A consumer's `check` compares the root `DESIGN.md` and `.impeccable/design.json` with the home's artifact: a copy that was edited or deleted fails it with an error, whichever stages or files the check runs on (`check --tier edit --files DESIGN.md` included), naming the file. To restore an edited one, keep any text the developer needs from it elsewhere, delete the copy, run the `sync` command the error prints, show the developer the plan's diff and apply it; a deleted one comes back the same way, from the `sync` step on. Never edit the copies by hand.

## Definition of done

1. `npx izzy-ds check` passes.
2. Its spec exists and lists the tokens the code uses.
3. impeccable `harden` has run, then `audit` with no P0 or P1 findings, then the unslop review (`unslop.md` in this skill), then `polish`, then one more audit. Record it with `attest` (step 6).
4. Screenshots exist for every appearance the project maps, in both matrices CI runs (`pr` and `nightly`), left-to-right and right-to-left, and default and largest text size.

In a Jetpack Compose app, Android's rendered checks (screenshots, accessibility) are not in this version: a plain `npx izzy-ds check` exits 1 on `android:rendered:jvm` and Android has no screenshots, so for Android 1 reads `npx izzy-ds check --platform android --stage freshness spec source` passes, and 4 does not apply. In a repository that also has web or iOS, their rendered checks and screenshots stay part of done: `npx izzy-ds check --platform web` (or `ios`) passes as well, and 4 holds for them.

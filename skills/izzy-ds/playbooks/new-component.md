# Build a new component

Use this when the developer asks for a component other code will build on: a button, a field, a card. It starts from a spec, builds the component on the web, runs the checks and the reviews, and records that the reviews ran. A component is done when it meets the definition of done at the end of this file, the same list the AGENTS.md block gives.

This version builds and checks the web only. SwiftUI and Jetpack Compose are not in this version: a spec lists `web` alone.

Read `../SKILL.md` first: its hard rules apply to every step. Below, `npx izzy-ds <command>` is the short form of the command as izzy-ds prints it.

In a consumer repository the spec lives in the home: write and release it there (step 1, then a tag, as [token-change.md](token-change.md) releases a token), move this repository's pin with `npx izzy-ds sync --ref izzy-ds-home@<semver>`, then do steps 2 to 7 here.

## Steps

1. **Write the spec.** Copy `.izzy-ds/templates/specs/component.md` to `specs/components/<kebab-case-name>.md`. Fill every field with the developer; nothing in it is yours to decide:
   - `name` in PascalCase, and `status: draft` until step 6.
   - `platforms: [web]`. Remove the `ios` and `android` entries under `tokens`, `a11y.min-target` and `implementations`.
   - `tokens.web`: the tokens the component will use, by their token names. Only tokens that exist; a value without a token is a token change first ([token-change.md](token-change.md)).
   - `states`, `a11y`, `i18n`, `implementations.web` (the file you will write) and `fixtures`, then every section of the body. No `__PLACEHOLDER__` left.

   Run `npx izzy-ds build`, which rewrites `specs/index.md`.
2. **Build it on the web.** Write the component at the path the spec names, with only the tokens the spec lists. The rendered stage needs a gallery file and a states file for the component; when they are missing, `check` reports `NOT-RUN` units whose text names both paths. Write them. On Astro the kit's states page renders each gallery file in a bare document with none of the project's layouts, so a gallery file that needs the project's global stylesheets (token CSS, fonts, base styles) imports them itself, or renders inside one frame component that does.
3. **Check.** Run `npx izzy-ds check`. It exits 0 when nothing blocks. Fix what it reports, in the component or with the developer in the spec; never weaken the check.
4. **Review.** Run impeccable's reviews in the agent chat, in this order: `harden`, then `audit`, then the unslop review ([unslop.md](../unslop.md)), then `polish`, then `audit` again. Fix what each one finds before the next. The last `audit` must leave no P0 and no P1 finding. Write down the counts it reports: step 6 records them.
5. **Screenshots.** The rendered stage renders each state in light and dark, left-to-right and right-to-left, and at the default and the largest text size, and compares the screenshots on linux only. Record them with `npx izzy-ds web update-screenshots`, which runs on linux only (on another system it refuses): run it where CI renders, in the pinned Playwright image, and commit `.izzy-ds/web/screenshots`. On another system `check` reports the screenshot unit as not run, for CI to compare.
6. **Mark it stable and record the reviews.** When the developer agrees the component is done, set `status: stable` in the spec and run `npx izzy-ds build`. Then run `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit unslop polish audit --p0 <n> --p1 <n>`. `<x.y.z>` is the version of the `impeccable` dev dependency in `package.json`, which izzy-ds pinned; `<n>` are the counts the last `audit` reported, never a number you did not see. It writes `.izzy-ds/reviews/<kebab-case-name>.json`, and exits 1 and writes nothing while a P0 or P1 finding is left. The record is your claim that the reviews ran, not proof: a code owner reviews it. Any later change to the component, its spec, its gallery, the tokens it uses, the foundations specs, PRODUCT.md or DESIGN.md makes it stale, and `check` then fails the component until the reviews run again and `attest` records them. A `draft` spec needs no record; a `stable` one without it fails `core/attestation-missing`.
7. **Check, then open the pull request.** Run `npx izzy-ds check` once more. Commit the spec, the component, its gallery and states files, the screenshots, `.izzy-ds/reviews/<kebab-case-name>.json` and what `build` wrote, together.

## Definition of done

1. `npx izzy-ds check` passes.
2. Its spec exists and lists the tokens the code uses.
3. impeccable `harden` has run, then `audit` with no P0 or P1 findings, then the unslop review (`unslop.md` in this skill), then `polish`, then one more audit. Record it with `npx izzy-ds attest` (step 6).
4. Screenshots exist for light and dark, left-to-right and right-to-left, and default and largest text size.

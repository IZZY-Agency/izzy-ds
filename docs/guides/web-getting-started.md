# Get started on a web project with izzy-ds init

This guide sets izzy-ds up on a new web project with `izzy-ds init`, then runs `build` and `check`. You write no setup file by hand. It was written from a real run: every command below was run, and every result quoted is what izzy-ds printed.

The run used macOS, Node 22.23.4, npm 10.9.9 and git 2.56.1, on a new Astro 7.4.2 app with one component and one translation catalog. It used izzy-ds 0.0.0, built from a checkout. The same run on a React and Vite app is in [What does not work yet](#what-does-not-work-yet).

izzy-ds is not on the npm registry yet. Read [What does not work yet](#what-does-not-work-yet) before you start: it says how to get izzy-ds onto your machine for now, and what that does not cover.

A project that can't use `init` yet can set the web checks up by hand: see [Set up izzy-ds on a web project by hand (W1)](web-w1-setup.md).

## Contents

- [What you need first](#what-you-need-first)
- [1. Wire izzy-ds into the project](#1-wire-izzy-ds-into-the-project)
- [2. Set the project up](#2-set-the-project-up)
- [3. Build](#3-build)
- [4. Check](#4-check)
- [5. The rendered checks](#5-the-rendered-checks)
- [6. What init set up in CI](#6-what-init-set-up-in-ci)
- [What does not work yet](#what-does-not-work-yet)

## What you need first

- **Node 22.20 or later.** izzy-ds's `package.json` sets `"engines": { "node": ">=22.20" }`. It sets no npm version. The run used npm 10.9.9.
- **A git work tree, git 2.36.0 or later.** The run committed the new app before `init`.
- **A `package.json` and a lockfile.** The run used npm and `package-lock.json`. The new app had no `node_modules`: `apply` installed everything.
- **izzy-ds from a registry.** See [What does not work yet](#what-does-not-work-yet).
- **`PRODUCT.md`.** It holds what your product is: its platforms, its locales and its accessibility level. You don't write it. Type `/impeccable init` in your AI agent's chat (not in a terminal) after step 1 installs impeccable. `init --scaffold` refuses to plan without it:

  ```text
  izzy-ds init: PRODUCT.md is missing. impeccable writes it: type /impeccable init in your AI agent's chat (not in a terminal), answer its questions about the product, its platforms, locales and accessibility level, then run ./node_modules/.bin/izzy-ds init --scaffold --role home --locales en --source-locale en --a11y AA --agents claude-code,codex again
  ```

  It names the command you ran, with your flags: `adopt --import` names `adopt --import`.

  The run could not type `/impeccable init`, because the run had no agent chat. It wrote this `PRODUCT.md` by hand, the same one the repository's acceptance test writes:

  ```md
  # Product (test input)

  A fixture web app for the cut A acceptance test. Platforms: web. Locales: en. Accessibility: WCAG 2.2 AA.
  ```

- **Your brand decisions.** Step 2 asks for them in two places, and each has its own source:
  - `--locales`, `--source-locale` and `--a11y`: the locales your product ships, the one its source strings are written in, and the accessibility level (`AA` or `AAA`). They come from `PRODUCT.md`. The run used `en`, `en` and `AA`.
  - `--role`: `home` for a project that holds its own tokens, which a new project does; `consumer` for a project that takes its tokens from another repository (it also needs `--home <url#ref>`). The run used `home`.
  - The token proposal, `.izzy-ds/adoption/proposal.json`: the colours, type, spacing and radii your brand uses, grouped into candidate tokens. On a new project nothing produces it (`izzy-ds adopt --propose` proposes it from an existing project's values): your agent writes it with you, following `reference/proposal.md` in the installed skill (`.claude/skills/izzy-ds/reference/proposal.md`), and you approve it. See [The token proposal](#the-token-proposal).

## 1. Wire izzy-ds into the project

From the project's root, in the terminal:

```sh
npx izzy-ds init
```

`init` only plans. It writes `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`, and changes nothing else:

```text
npm warn exec The following package was not found and will be installed: izzy-ds@0.0.0
Plan written to .izzy-ds/plan.json (14 steps, 0 conflicts). Show .izzy-ds/plan.diff to the developer; after approval run the apply below
next: npx --prefix=/ izzy-ds@0.0.0 --root <your project folder> apply --plan 'sha256:<digest>'
```

Read `.izzy-ds/plan.diff` before you apply. It has three parts. `## Changes` is a diff of every file the plan writes. For this project it creates:

- the izzy-ds skill for each agent: `.claude/skills/izzy-ds/` and `.agents/skills/izzy-ds/`, each with `SKILL.md`, `unslop.md`, the playbooks in `playbooks/` (`init.md`, `adopt.md`, `new-component.md`, `token-change.md` and `migration-wave.md`) and `reference/proposal.md` (the token proposal's fields);
- a managed block in `AGENTS.md`, `CLAUDE.md` and `.gitignore`;
- `"izzy-ds": "0.0.0"` in `devDependencies` in `package.json`;
- two commands to run, in this order: `npm install`, then impeccable's installer (`npx impeccable@4.7.0 install -y --providers=claude,codex --scope=project`).

`## Hooks this plan installs` lists the agent hooks impeccable adds (`.claude/settings.local.json`, `.codex/hooks.json`). `## After apply` says what to do next.

With no `--agents`, `init` wires both Claude Code and Codex. Pass `--agents claude-code` to wire one.

When the diff is what you expect, run the command `init` printed, with your own folder and digest:

```sh
npx --prefix=/ izzy-ds@0.0.0 --root <your project folder> apply --plan 'sha256:<digest>'
```

It ran without a question in the run's non-interactive shell. In a terminal, `apply` may ask you to confirm: answer it. It printed:

```text
added 384 packages in 7s

Downloading impeccable skills...
Installed impeccable into: .claude, .agents (project)
Installed impeccable engine v0.1.34 (darwin-arm64) into: <your project folder>/.claude/skills/impeccable/scripts/bin/darwin-arm64/impeccable
Installed impeccable engine v0.1.34 (darwin-arm64) into: <your project folder>/.agents/skills/impeccable/scripts/bin/darwin-arm64/impeccable
Installed Claude Code agents into: .claude/agents
Installed hooks into: .claude, .agents

Done! Now type /impeccable init in your AI coding agent's chat (not in this terminal) to set up design context.

izzy-ds apply: applied 14 steps
```

The package count and the time differ on your machine. The three lines that follow are `apply`'s next steps:

```text
Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.
Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run ./node_modules/.bin/izzy-ds init --page for the developer to approve.
Then run ./node_modules/.bin/izzy-ds init --scaffold --agents claude-code,codex --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).
```

izzy-ds is now installed in the project, so every command from here on is `./node_modules/.bin/izzy-ds`. Don't use a bare `npx izzy-ds` after this point: it can fetch another package by that name.

The third line is the setup command, with a placeholder for each value you choose: `<home|consumer|both>` and `<AA|AAA>` list the allowed values, and `<locale,locale>` and `<locale>` take BCP 47 tags such as `en` or `en,fr`.

The third line also points to the izzy-ds skill's init playbook. `apply` installed it for each agent, at `.claude/skills/izzy-ds/playbooks/init.md` and `.agents/skills/izzy-ds/playbooks/init.md`: your agent follows it through the same steps as this guide.

## 2. Set the project up

### The token proposal

The brand step needs `.izzy-ds/adoption/proposal.json`. It is JSON in a fixed shape, which `reference/proposal.md` in the installed skill describes field by field; your agent writes it with you. The proposal lists clusters: each is one candidate token, with the places its value is written down. A cluster is approved when its `"approved"` is `true`.

On a new project the values are decisions, not code, so write them down first in a file you keep, and point the proposal at it. The run wrote `docs/brand.md` (a test input):

```md
# Brand (test input)

The palette, as the developer decided it (IZZY's colours):

- palette.ink: #101219, the text colour (color.text.default)
- palette.card: #ffffff, the surface colour (color.surface.default)
- palette.amber: #f5c542, the primary action colour (color.action.primary)
```

The run's proposal had three colour clusters, one per colour (replace them with your brand's). One cluster:

```json
{
  "id": "color:#101219",
  "kind": "color",
  "section": "palette",
  "representative": "#101219",
  "members": [
    { "type": "color", "value": "#101219", "file": "docs/brand.md", "platform": "design-md" }
  ],
  "proposedName": "palette.ink",
  "standardName": null,
  "tier": "primitive",
  "approved": false,
  "skip": false
}
```

Around the clusters, the file has `"version": 1`, `"name"` (the token set's name), `"brand"` (the brand's name) and `"unparsed": []`. `appearances` says which palette colour each semantic colour takes:

```json
"appearances": {
  "light": {
    "color.text.default": "palette.ink",
    "color.surface.default": "palette.card",
    "color.action.primary": "palette.amber"
  }
}
```

Each member says where the value is written: `file` names the brand note and `platform` is `design-md` (a design document, not app code). It has no `name`. A `web` member with a CSS variable name such as `--color-ink` makes `init --scaffold` write a project alias for that variable, so give one only when your app really has it. izzy-ds never opens `file`; the page prints it as where the value comes from.

Render the approval page:

```sh
./node_modules/.bin/izzy-ds init --page
```

```text
izzy-ds init: wrote .izzy-ds/adoption/proposal.html, a read-only page of the proposal: open it in a browser and go through it with the developer. Record their decisions in .izzy-ds/adoption/proposal.json, by hand or with your agent: per cluster "approved": true or "skip": true, a "proposedName" for each approved one, and "appearances" mapping semantic colours to palette slots. After a change, run ./node_modules/.bin/izzy-ds init --page to render the page again; init --scaffold writes the token source once every cluster is approved or skipped.
```

Without a proposal, `init --page` stops with exit 2:

```text
izzy-ds init: no .izzy-ds/adoption/proposal.json; write it (by hand or with your agent), then run ./node_modules/.bin/izzy-ds init --page
```

Open `.izzy-ds/adoption/proposal.html` in a browser with whoever decides your brand. The page is read-only: it has no button and no form. It lists every cluster with its status (`approved`, `skipped` or `not approved yet`) and says, in its own words: "Name, tier and approve each cluster, or skip it, in the proposal file; map semantic colours to palette slots per appearance there too."

So you approve by editing `proposal.json`, as the message says: set `"approved": true` on each cluster you accept (or `"skip": true` on one you drop), and name and tier them there. Run `init --page` again to see the new status. The run set `"approved": true` on all three clusters. Until every cluster is approved or skipped, `init --scaffold` refuses the proposal:

```text
izzy-ds init: the proposal is not ready to write:
- clusters neither approved nor skipped: "color:#101219", "color:#f5c542", "color:#ffffff"
- appearance light maps "color.text.default" to "palette.ink", which is not an approved palette slot
- appearance light maps "color.surface.default" to "palette.card", which is not an approved palette slot
- appearance light maps "color.action.primary" to "palette.amber", which is not an approved palette slot
```

### Plan the setup

`init --scaffold` plans the setup. It needs the choices from [What you need first](#what-you-need-first). Run it as the last line of step 1 printed it, with each placeholder replaced by your value. If you leave options out, it stops with exit 2 and names every missing one at once:

```text
izzy-ds init: --scaffold requires --role, --locales, --source-locale, --a11y; missing: --role, --locales, --source-locale, --a11y
```

The run's command, for a home repository in English at AA:

```sh
./node_modules/.bin/izzy-ds init --scaffold --agents claude-code,codex --role home --locales en --source-locale en --a11y AA
```

```text
Plan written to .izzy-ds/plan.json (33 steps, 0 conflicts). Show .izzy-ds/plan.diff to the developer; after approval run the apply below
next: ./node_modules/.bin/izzy-ds apply --plan 'sha256:<digest>'
```

Read `.izzy-ds/plan.diff` again. For this Astro project, the 33 steps are:

- **izzy-ds's own state:** `.izzy-ds/config.json` and two spec templates, `.izzy-ds/templates/specs/component.md` and `pattern.md`.
- **Tokens**, from your approved proposal: `tokens/izzy-ds.resolver.json`, the brand's token file, the appearance file, `tokens/aliases.json`, and the two check inputs `tokens/tests/core.json` and `tokens/contrast.json`.
- **Foundation specs:** `specs/foundations/` has `color.md`, `typography.md`, `spacing.md`, `motion.md`, `elevation.md`, `accessibility.md` and `i18n.md`.
- **The web tools:** an edit of `package.json` that adds the exact versions izzy-ds pins to `devDependencies` (stylelint, `stylelint-declaration-strict-value`, impeccable, `postcss-html`, `@playwright/test` and `@axe-core/playwright`; the diff shows each line), then one `npm install`, which rewrites `package-lock.json`. Then `izzy-ds.stylelint.config.mjs` and `stylelint.config.mjs`, and the runner files `.izzy-ds/web/playwright.config.mjs` and `rendered.spec.mjs`.
- **The states page**, which the rendered checks load: `src/pages/[locale]/izzy-ds/states/[component]/[state].astro` and `src/pages/izzy-ds/states/index.json.ts`. Also `src/i18n/en-XA.json`, the pseudo-locale catalog, and a change to `astro.config.mjs` that adds that locale when `IZZY_DS_PSEUDO` is set. izzy-ds makes that change only when `i18n.locales` is a literal array; any other value (an imported list, a variable, a call) may already add the locale, so izzy-ds leaves the file as it is and the plan's next steps name the line and the change to make.
- **CI and agents:** `.github/workflows/izzy-ds-web.yml` and `izzy-ds.yml`, `.claude/settings.json` and `.codex/hooks.json`, a block in `PRODUCT.md`, and a last command, `izzy-ds build`.

The prefix in `.izzy-ds/config.json` comes from your `package.json` name (the run's was `izzydsfixturewebinstallastro`). Pass `--prefix <prefix>` to choose your own.

Apply it:

```sh
./node_modules/.bin/izzy-ds apply --plan 'sha256:<digest>'
```

```text
added 170 packages in 6s
izzy-ds build: wrote 8 files
izzy-ds apply: applied 33 steps
Draft the decisions in specs/foundations/*.md (color, typography, spacing, motion, elevation, accessibility, i18n) with the developer. Each file names the standard tokens it covers; their values are designed with the developer, never filled in by izzy-ds.
Ask the developer to run ./node_modules/.bin/izzy-ds trust in a terminal.
In Codex, open /hooks and approve the izzy-ds and impeccable hooks.
Turn on "Require review from Code Owners" in branch protection, so CODEOWNERS can block a merge (otherwise it only requests reviewers).
Build Button by following the izzy-ds skill's playbooks/new-component.md (new-component playbook) on the web, starting from its spec: copy .izzy-ds/templates/specs/component.md to specs/components/button.md and fill it in with the developer.
```

What to do with the five lines:

- **Draft `specs/foundations/*.md`.** These are decisions about your design, so you make them with your team. izzy-ds writes the files and names the tokens each covers, and fills in no values.
- **Trust.** The izzy-ds hook in `.claude/settings.json` and `.codex/hooks.json` runs only in a repository you trusted on this machine. Run `./node_modules/.bin/izzy-ds trust` yourself, in a terminal: it shows what it records (the config, the kit files, the installed izzy-ds and its dependencies) and asks you to type `trust`. Without a terminal it records nothing, so an agent can't trust the repository for you. In this version the hook itself checks nothing yet: it exits 0 and prints nothing.
- **Codex hooks.** If you wired Codex, open `/hooks` in Codex and approve the two sets of hooks.
- **Code Owners.** This is a GitHub setting on your repository: branch protection, "Require review from Code Owners". The run's plan wrote no `CODEOWNERS` file, because `--owners` wasn't passed.
- **Build Button.** Its spec starts from the template `init --scaffold` wrote. The skill's new-component playbook (`playbooks/new-component.md`) takes your agent through it: the spec, the component, `check`, impeccable's reviews and the `attest` record. Its definition of done also holds the reviews, the `attest` record and the screenshots recorded on Linux. Sections 4 and 5 below show the spec and the rendered-check part of that work on one real component, SkipLink; for the reviews, the record and the screenshots, follow the playbook.

Commit what `init` wrote before you go on. Your `.gitignore` must list `node_modules`: the run's app had no `.gitignore`, and izzy-ds's block adds only its own state files.

## 3. Build

`apply` already ran a build. Run it again whenever a token, a spec or a translation changes:

```sh
./node_modules/.bin/izzy-ds build
```

```text
izzy-ds build: wrote 8 files
```

It writes the files `check` compares against, and you commit them: `tokens-dist/artifact.json`, `tokens-dist/registry.json` and `tokens-dist/css/` (`themes.json` and `tokens.css`; `aliases.css` too when `tokens/aliases.json` names web aliases), `specs/index.md`, `DESIGN.md`, `.impeccable/design.json` and `src/i18n/en-XA.json`. `check` fails a file that is missing or out of date (see step 4).

## 4. Check

```sh
./node_modules/.bin/izzy-ds check
```

On a project that has just been set up, this fails:

```text
izzy-ds check · tier pr · stages freshness, spec, source, rendered
NOT-RUN  web:rendered:specs  no component spec lists web, so there is nothing to render; write a spec for each web component (its platforms list web) and give it states in the gallery
FAIL     web/component-without-spec  src/components/SkipLink.astro  src/components/SkipLink.astro matches the web components globs but no spec lists it as an implementation  [2862b8e22e25]
coverage web  8 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units
1 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 1 not-run (1 blocking) · 0 ci-only → exit 1
```

Both lines are expected, and both have the same cause: the app has a component and no spec for it.

How to read the result:

- The first line names the tier (`pr`) and the stages that ran: `freshness` (the built files are current), `spec`, `source` (your code) and `rendered` (components in a browser). A check that passes prints nothing.
- `FAIL` is a finding: a rule, the file, what is wrong, and the finding's id in brackets.
- `NOT-RUN` is a check that couldn't run, and the line says why. At the `strict` level, which `init` sets, a `NOT-RUN` marked blocking also fails the check.
- `ADVICE` is a check that passed and still asks something of you; the line says what. It never fails the check.
- The last line counts everything, and ends with the exit code. See [Exit codes](web-w1-setup.md#exit-codes): 0 is a pass, 1 is a finding or a blocking `NOT-RUN`, 2 is an error.

### Write a spec

A spec is a Markdown file that describes one component: its purpose, states, accessibility role, translation behaviour, and the file that implements it. izzy-ds checks the code against the specs, so a component with no spec fails. `init` wrote the template, `.izzy-ds/templates/specs/component.md`, with a comment in every field that says what goes there. Copy it to `specs/components/<kebab-case-name>.md` and fill it in. The run's spec for the one component, `specs/components/skip-link.md`:

```md
---
spec: izzy-ds/component@1
name: SkipLink
status: stable
platforms: [web]
tokens:
  web: []
states: [default]
a11y:
  role: link
  min-target: { web: 24px }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: src/components/SkipLink.astro
---

## Purpose

Lets a keyboard user jump past the navigation to the main content. Use it once per page, as the first focusable element.

## Anatomy

One anchor that points to `#main`.

## Variants and states

- default: the link, positioned at the start edge of the page.

## Accessibility

Role: link. Its accessible name is its text. It is the first element in the focus order.

## Internationalisation

The label comes from the translation catalog, key `nav.skipToMain`. It is positioned with a logical property, so it needs no mirroring in right-to-left.

## Platform mapping

On the web it is an `<a>` element.

## Do's and don'ts

- Do keep it the first focusable element on the page.
- Don't hide it from keyboard users.
```

Two fields changed from the template: `platforms` lists only `web`, and `implementations` names the component's file. The `ios` and `android` lines went with the platforms they belong to.

The spec names the component. The rendered checks need to know how to show it: see the next step. Once the spec, the gallery file and the states file exist, the check says the generated files are out of date, because a new spec changes `specs/index.md` and `tokens-dist/artifact.json`:

```text
FAIL     core/stale-output  tokens-dist/artifact.json  tokens-dist/artifact.json is out of date; run izzy-ds build  [cae94890a56d]
FAIL     core/spec-index-stale  specs/index.md  specs/index.md is missing or out of date; run izzy-ds build  [9615c76aea24]
```

Run `build`, then `check` again. That check exited 0, with the output in the next step.

## 5. The rendered checks

The rendered stage opens each state of each component in a browser, in each combination of brand, appearance, direction (left to right and right to left), text size (default and largest) and locale (yours, and the pseudo-locale `en-XA`, which makes every string longer and marks it). Not every check runs in every combination:

- **Screenshot**: in every combination.
- **Accessibility (axe)**: each component state in every combination, and once more at 320 CSS px wide in the default look, where [a fault that only the narrow layout has](web-w1-setup.md#axe-at-320-px) is a `web/axe-320/<rule>` finding. Routes get no axe run. (With a Storybook gallery, axe runs through Storybook's accessibility addon instead, and not at 320 px.) Forced colours (Windows high-contrast mode) are not judged in this version, at any tier: axe reads the colours the page sets, not the ones the browser paints under forced colours.
- **Hard-coded strings**: only in the pseudo-locale combinations. A string that stays plain English there didn't come from a catalog.
- **Looping animations**: in one combination, the theme's default look, left to right, default text size, your locale.
- **Reflow** (`web/reflow`, WCAG 1.4.10): in that same combination, in a page visit of its own at 320 CSS px wide, which is a 1280 px window at 400% zoom. It is a unit of its own, `…#reflow`. It fails when the page scrolls sideways, and when a text or a control is cut off at 320 that is whole at 1280 px, or cut off in part when nothing there matches it. [What it does not judge](web-w1-setup.md#what-webreflow-does-not-judge) is in the setup guide.
- **Text spacing** (`web/text-spacing`, WCAG 1.4.12): in that same combination, in one more page visit, as the unit `…#text-spacing`. It adds the line, letter, word and paragraph spacing a reader may set, and fails when a text or a control that was whole is then cut off. [What it does not judge](web-w1-setup.md#what-webtext-spacing-does-not-judge) is in the setup guide.

It needs three things from you, for each component:

1. **A spec** that lists `web` in `platforms`, as above.
2. **A gallery file**, in `src/izzy-ds/gallery/`. On Astro it is `SkipLink.astro`, a page fragment that renders the component:

   ```astro
   ---
   import SkipLink from '../../components/SkipLink.astro';
   ---
   <SkipLink />
   ```

   The component has to take its text from the catalog of the page's locale, or the pseudo-locale pass sees English and the check fails. The run's component does that, and falls back to `en.json` on a page that has no catalog:

   ```astro
   ---
   const catalogs = import.meta.glob('../i18n/*.json', { eager: true });
   const t = (catalogs[`../i18n/${Astro.currentLocale}.json`] ?? catalogs['../i18n/en.json']).default;
   ---
   <a class="skip" href="#main">{t['nav.skipToMain']}</a>
   ```

   On the `en-XA` page it rendered `⟦Šķîþ ţö ɱåîñ çöñţéñţ Šķîþţöɱ⟧`.

   The states page renders the gallery file in a bare document, with none of your layouts, so none of the stylesheets a layout loads (the token CSS, fonts, base styles) reach it. Only the component's own scoped `<style>` comes along. If the component needs your global stylesheets, the gallery file imports them itself; with more than one component, put the imports in one frame component and render every gallery's states inside it. Without them, axe, the screenshots and impeccable check the component unstyled.

3. **A states file** beside it, `SkipLink.states.ts`, that lists each state with its props. `SkipLink` has one state and no props:

   ```ts
   export default { default: {} };
   ```

Without them, the check says what to add. With the spec and no gallery:

```text
NOT-RUN  web:rendered:gallery  the gallery shows no state of SkipLink, so none is rendered; add a <Component>.states.ts file beside each component's gallery file (src/izzy-ds/gallery/ in a project izzy-ds init set up)
```

### The browser

izzy-ds never downloads a browser. The rendered stage uses Chromium from your project's own Playwright. If it isn't installed, `check` says so and names the command:

```text
NOT-RUN  web:rendered:browser  Playwright's headless chromium (chromium_headless_shell-1248) isn't installed in <your browsers folder>, and izzy-ds never downloads a browser; install it with the project's own Playwright, from the repo root: node ./node_modules/@playwright/test/cli.js install chromium, or run the check in the pinned Playwright image the generated web workflow uses
```

That unit is blocking, so the check exits 1. Run the command it names, from the project's root, then check again. The run didn't run it: the machine already had Chromium for this Playwright, and the message above came from pointing `PLAYWRIGHT_BROWSERS_PATH` at an empty folder. The revision (`1248` here) belongs to the Playwright version izzy-ds pins, 1.64.1.

### The result

With Chromium installed, `build` and then `check`:

```text
izzy-ds check · tier pr · stages freshness, spec, source, rendered
CI-ONLY  web:rendered:SkipLink/default@izzy,light,ltr,default,en#screenshot  screenshots compare only on linux (the pinned CI image)
CI-ONLY  web:rendered:SkipLink/default@izzy,light,ltr,default,en-XA#screenshot  screenshots compare only on linux (the pinned CI image)
CI-ONLY  web:rendered:SkipLink/default@izzy,light,ltr,largest,en#screenshot  screenshots compare only on linux (the pinned CI image)
CI-ONLY  web:rendered:SkipLink/default@izzy,light,rtl,default,en-XA#screenshot  screenshots compare only on linux (the pinned CI image)
CI-ONLY  web:rendered:SkipLink/default@izzy,light,rtl,largest,en-XA#screenshot  screenshots compare only on linux (the pinned CI image)
coverage web  11 source units · 1 components, 1 states, 5 configurations (0 cached) · 0 other units
0 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 5 not-run (0 blocking) · 5 ci-only → exit 0
```

The check exited 0. All five configurations passed axe. The three `en-XA` configurations passed the hard-coded string check, and `izzy,light,ltr,default,en` passed the animation check (this output is from before the reflow and the text spacing check, which add one unit each and, when they pass, no line). Passing units print nothing. A unit's name reads `component/state@brand,appearance,direction,text size,locale`.

The `CI-ONLY` lines are the screenshots. They compare only on linux, in the Playwright image the generated workflow uses, so on macOS and Windows they are skipped and don't block. To record the screenshots that CI compares against, run `izzy-ds web update-screenshots` on linux, in that image. On macOS it stops:

```text
izzy-ds web update-screenshots: screenshots are recorded on linux (the pinned image)
```

It exits 2. The run had no linux machine, so this guide doesn't say what the first CI run prints for a component that has no recorded screenshot.

## 6. What init set up in CI

`init --scaffold` wrote two workflows in `.github/workflows/`. Both run on pull requests, on pushes to `main` and every night, and both give the job read-only access (`permissions: contents: read`).

- **`izzy-ds-web.yml`** runs the web checks in Playwright's pinned image (`mcr.microsoft.com/playwright:v1.64.1-noble`, with its digest), on `ubuntu-24.04`. It has Chromium, so the rendered stage runs, and on linux the screenshots compare. Its steps are `actions/checkout`, `actions/setup-node` (Node 24, with the npm cache), `npm ci`, a `git config --global --add safe.directory` line that the container needs, and:

  ```sh
  ./node_modules/.bin/izzy-ds check --platform web --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}
  ```

- **`izzy-ds.yml`** runs the core checks: tokens and specs, not your code. On a pull request it checks freshness and specs against the base commit; on a push and at night it checks them without a base.

Neither workflow runs `build`. The generated files must be committed and current, or the `freshness` stage fails the pull request. And both run `npm ci`, which needs izzy-ds from a registry: see below.

## What does not work yet

- **izzy-ds is not on the npm registry.** `init` pins `"izzy-ds": "0.0.0"` in your `devDependencies` and its own `npm install` fetches it, so the registry your npm uses must have it.

  The route this run used, if you work from a checkout of the izzy-ds repository: in the checkout, `npm ci`, `npm run build` and `npm pack`. Then start a local npm registry that serves that tarball as `izzy-ds@0.0.0` and forwards every other package to `registry.npmjs.org`. The repository's own test helper, `test/helpers/local-registry.ts`, is one. Set `npm_config_registry` to its address in the shell where you run the commands in this guide. The first `npx izzy-ds init` then fetched izzy-ds from that registry.

  This does not cover your project's CI. The lockfile `apply` wrote records where npm got izzy-ds: `"resolved": "http://127.0.0.1:<port>/izzy-ds/-/izzy-ds-0.0.0.tgz"`, a server that stops when you stop it. On a CI runner, `npm ci` can't reach it. Don't commit that lockfile line until izzy-ds is published.
- **React and Vite without Storybook gets source checks only, and `init` sets it up at `baseline`.** Such an app has nothing to render component states with: `init` writes no states files and no `rendered` option. Because of that, `init` does not write `strict`, which would block the first `check` on a unit that can't run. It writes `platforms.web.level` as `baseline` with one gap for that unit, and says so in its report and in `.izzy-ds/plan.diff`. On the React and Vite test app, `init --scaffold` printed this note:

  ```text
  note: web is set up at level baseline, not strict, with a gap for web:rendered:setup. Rendered checks are not covered. This app has no Storybook and no platforms.web.options.rendered, so it has nothing to render component states with. The source checks run (stylelint, impeccable and, where the project has it, ESLint); nothing is rendered in a browser: no axe, no screenshots, no pseudo-locale pass. To cover the rendered checks, add Storybook (install it in this package, with its .storybook folder), or write platforms.web.options.rendered in .izzy-ds/config.json yourself (a build, a server and a gallery of component states). Setting the project up again then writes Storybook's rendered options and the izzy-ds Storybook decorator, and installs the tools the rendered checks drive. Then run npx izzy-ds@<version> init --scaffold --role home --locales en --source-locale en --a11y AA --agents claude-code,codex again and apply its plan. Then run npx izzy-ds@<version> check over the whole repository, and run npx izzy-ds@<version> adopt --level web=strict --reason "<who>: <why>" to plan the raise; applying that plan removes the gap from platforms.web.gaps and sets platforms.web.level to "strict".
  ```

  The config it wrote holds `"level": "baseline"` and `"gaps": [{ "unit": "web:rendered:setup", "reason": "no Storybook and no platforms.web.options.rendered, so this app has nothing to render component states with; the rendered checks cannot run. init set web up at baseline for it. The way up: add Storybook (or write your own platforms.web.options.rendered), run the init subcommand again with --scaffold and the flags you gave it, apply its plan, then run the check subcommand over the whole repository and plan the raise with the adopt subcommand (--level web=strict --reason \"<who>: <why>\"); applying that plan removes this gap and sets platforms.web.level to \"strict\"" }]`. After `apply` and `build`, a plain `check` on that app exited 0:

  ```text
  $ ./node_modules/.bin/izzy-ds check
  izzy-ds check · tier pr · stages freshness, spec, source, rendered
  GAP      web:rendered:setup  no Storybook and no platforms.web.options.rendered, so this app has nothing to render component states with; the rendered checks cannot run. init set web up at baseline for it. The way up: add Storybook (or write your own platforms.web.options.rendered), run the init subcommand again with --scaffold and the flags you gave it, apply its plan, then run the check subcommand over the whole repository and plan the raise with the adopt subcommand (--level web=strict --reason "<who>: <why>"); applying that plan removes this gap and sets platforms.web.level to "strict"
  coverage web  8 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units
  0 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 1 not-run (0 blocking) · 0 ci-only → exit 0
  ```

  The `GAP` line is the excused unit with the gap's reason: it means rendered checks did not run, and the config says why. `1 not-run (0 blocking)` counts that unit as not run and not blocking. `izzy-ds check --json` lists it, with the reason, under `evaluation.excused`. The way up has three steps, in this order. First add Storybook (installed in the package, with its `.storybook` folder), or write your own `platforms.web.options.rendered`. Then run `./node_modules/.bin/izzy-ds init --scaffold` again with the flags you gave it, and `apply` its plan: for Storybook it writes `platforms.web.options.rendered` and the izzy-ds Storybook decorator, and for either it installs the tools the rendered checks drive (Playwright among them). Last, run `./node_modules/.bin/izzy-ds check` over the whole repository, then `./node_modules/.bin/izzy-ds adopt --level web=strict --reason "<who>: <why>"` and `apply` its plan: the raise removes the gap and sets `platforms.web.level` back to `strict`. It is refused, with what is left to do, while a unit still fails or did not run. Skipping the re-run leaves the rendered options unset: `check` then reports the same `web:rendered:setup` unit as not run, and at `strict` with no gap that blocks. An Astro project and a Storybook project stay at `strict` with no gap. `init` sets the level only when it creates the config: a re-run never changes it.
- **pnpm and Yarn** have not been run end to end. The run used npm.
- **Commands that aren't built:** none besides `hook`, which exits 0 and prints nothing. `adopt` is built: on a web project, `adopt` with no flags scans it read-only and writes only `.izzy-ds/adoption-report.md`. There is no iOS or Android adapter yet: where only such a project is present, the report says `No supported platform was detected.` `migrate` is built: it plans moving the config and the specs to the formats this version reads, and since this version reads only the first format of each, it plans nothing on today's files. `update` is built: run as a newer izzy-ds, it plans bringing the kit's files and the `izzy-ds` dev dependency to that version, and `apply` applies the plan. `remove` is built: it plans removing izzy-ds from the project, prints the whole diff, and `apply` asks you to type `remove` before it applies it. What it removes comes from the committed `.izzy-ds/manifest.json` and `.izzy-ds/journal.json`, so a change to either arrives in a pull request like any other code; the diff, every removed line in full, is your review of what it deletes. `doctor` is built: it reports, read-only, what is stale, missing or out of date and how ready each platform is for the next level, and exits 1 when it finds a problem. Without `--rendered` it writes nothing; with it, `doctor` runs the rendered stage as `check` does, so the project's rendered build writes its own output and izzy-ds's ignored `.izzy-ds/cache/` folder, and `doctor` itself still changes no project file.
- **Screenshots need a baseline recorded on linux.** See [The result](#the-result).

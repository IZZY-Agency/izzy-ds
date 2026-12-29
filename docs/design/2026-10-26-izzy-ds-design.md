# izzy-ds — design

<!-- Status: draft for review · 2026-10-26 · IZZY Agency -->

izzy-ds is an open-source kit that makes a team's own design system something AI coding agents can look up and cannot quietly break, on web, iOS (SwiftUI) and Android (Jetpack Compose). It is not a component library. Each team brings its own brand and components; izzy-ds gives them a token source, a spec format, an install path, checks that fail the build, and an agent workflow that ties it all together.

It takes the method from Hardik Pandya's [Expose your design system to LLMs](https://hvpandya.com/llm-design-systems) (spec files, a closed token layer, an audit that fails CI, drift detection), makes it work on any platform, and joins it to [impeccable](https://github.com/pbakaus/impeccable) for design judgement.

## 1. Why

An agent building UI makes hundreds of small visual decisions (padding, colour, radius, type size) and treats each one as a fresh guess. Values drift within a session and compound across sessions, because the agent remembers nothing. It also invents token names and can't infer design intent from component source.

Two things fix it, and the second matters more:

1. **The agent looks values up instead of inventing them.** A closed set of named tokens, and specs it reads at the start of each session.
2. **Violations fail.** A check that exits non-zero in CI. Without it, specs are documentation the agent may skip.

Everything in the article is web-only (React + Vite + Atlaskit, CSS custom properties, a JS script that scans CSS). impeccable and Google's DESIGN.md tell an agent what good looks like, but on 2026-10-26 we checked that nothing *enforces* it on native: impeccable's detector scanned Swift and Kotlin files full of raw colours, fixed font sizes, magic padding and a 30dp tap target, and reported 0 findings with exit code 0. On web, its token-drift findings are advisory and don't change the exit code.

izzy-ds fills that gap: one platform-neutral component contract, enforced on every platform, with accessibility and internationalisation as hard requirements.

## 2. Who it's for

- Teams and agencies whose UI is increasingly written by agents (Claude Code, Codex, Cursor) and who want the tenth session to look like the first.
- Solo developers using agents on their own products.
- Agencies like IZZY that run many client projects, each with its own brand, on a shared method.

## 3. Goals, non-goals, anti-goals

**Goals**

- Every design is **modular**: components consume only meaning-level tokens; patterns compose components; screens compose patterns.
- Every design is **accessible**: WCAG 2.2 AA by default on web, plus Apple HIG and Material 3 accessibility on native. Enforced by checks, not intentions.
- Every design is **internationalised**: no hard-coded UI strings, room for longer translations, correct right-to-left layout, locale-aware formatting. Enforced by checks.
- Every design is **polished**: impeccable's quality floor, detector and reviews run as part of "done".
- Works for **new and existing projects**, with a migration path that never blocks a team on day one.
- **Tech-agnostic core**: the token source and spec format don't depend on any framework; per-platform adapters do the enforcing.

**Non-goals (v1)**

- Shipping a component library people import.
- An MCP server (the file layout is designed so one can be added later as a thin reader).
- Figma sync (import from Figma variables is a later adapter).
- Platforms beyond web, SwiftUI and Compose (UIKit, Android Views, Flutter, React Native come later as adapters).
- Hosting, dashboards or any paid service.

**Anti-goals** (failure even if it technically works)

- An install that rewrites a team's existing code or files without showing them first.
- Checks so noisy that teams switch them off. Every rule must be one a team would agree with.
- Forking or vendoring impeccable, DESIGN.md or Style Dictionary.
- Invented example content. The example uses a real brand and real content.
- A kit that only works with one agent.

### 3.1 Prior art and where izzy-ds differs

Researched 2026-10-26.

| Project | What it does | Blocks or informs |
|---|---|---|
| Hardik Pandya's method (article, no repo) | Specs + closed token layer + audit script + drift detection | Blocks, web/CSS only |
| impeccable `detect` | ~60 rule-based checks, reads DESIGN.md, exit 2 on findings | Blocks on web; native is guidance only |
| `@google/design.md` CLI | `lint`, `diff`, `export` (DESIGN.md → DTCG / Tailwind) | Blocks on the DESIGN.md file, not app code |
| Buoy (buoy-design/buoy, MIT) | Drift CLI with MCP, skills and a CI gate | Blocks; React, Vue, Tailwind only |
| Figma MCP + Code Connect | Design context, design-system rules, Figma → code mapping (React, SwiftUI, Compose) | Informs; paid plans |
| Atlassian, Primer, Shopify design-system MCPs | Tokens and components for one company's system | Informs (Shopify validates props when the agent asks) |
| Supernova, zeroheight, Knapsack | MCPs over hosted design-system docs | Informs; commercial |
| Open Design (nexu-io), VoltAgent/awesome-design-md | Catalogues of brand DESIGN.md files (a different, prose-only DESIGN.md dialect) and agent design skills | Informs; HTML output only |

What none of them do, and izzy-ds does:

- One token source and one component contract enforced in CI on **web, SwiftUI and Compose**.
- DTCG as the source that **generates** DESIGN.md (Google's CLI only converts the other way, which izzy-ds uses to check the round trip).
- Accessibility and i18n sections that every component spec **must** have, checked in CI.
- Works on **any team's own system**, free, with no hosted service.

Buoy is the closest overlap (web-only). izzy-ds credits it as prior art and stays interoperable rather than duplicating its web drift reports where a team already runs it.

Two incompatible "DESIGN.md" formats exist. izzy-ds generates Google Labs' format, because impeccable reads it. Emitting the VoltAgent/Open Design dialect is a possible later adapter.

## 4. How it fits together

```
PRODUCT.md                  ← impeccable init: users, platforms, accessibility level, locales
tokens/                     ← single source of truth (W3C DTCG 2025.10)
  *.tokens.json               primitive → semantic → component tokens
  izzy-ds.resolver.json       DTCG Resolver: appearance (light/dark) × brand
    ├─ build → tokens-dist/css · tokens-dist/swift · tokens-dist/compose
    └─ build → DESIGN.md frontmatter + .impeccable/design.json   (impeccable reads these)
DESIGN.md (prose)           ← impeccable document: character, named rules, do's and don'ts
specs/                      ← component and pattern contracts (section 6)
  index.md                    generated one-line catalogue the agent reads first
.izzy-ds/                   ← config, baseline, ownership manifest
CI gates                    ← izzy-ds check: impeccable detect + per-platform checks (section 7)
reviews (definition of done)← impeccable harden → audit / audit.native → unslop review → polish
AGENTS.md / CLAUDE.md       ← managed block telling any agent the workflow (section 8)
```

`izzy-ds build` writes its generated outputs (the registry, the artifact and each platform's token files) to `tokens-dist/` under the izzy-ds root, and the project commits them. The name is fixed and is not `dist/`, because Astro and Vite empty `dist/` each time they build the app, and the `.gitignore` that `npm create astro` and `create-vite` write ignores it.

### 4.1 What impeccable provides, and what izzy-ds adds

| Area | impeccable (installed, not copied) | izzy-ds |
|---|---|---|
| Product context | `PRODUCT.md` via `init`: users, platform (`web`/`ios`/`android`/`adaptive`), accessibility section | Requires the accessibility level and the locales list (including whether any locale is right-to-left). The machine-readable copy lives in `.izzy-ds/config.json` (`locales`, `a11yLevel`), which `check` reads; `PRODUCT.md` states the same for people and agents, and `doctor` reports any mismatch |
| Visual system | `DESIGN.md` (Google Labs format) + `.impeccable/design.json` sidecar | Generates the frontmatter and sidecar from DTCG; impeccable writes only the prose |
| Quality floor | `craft-floor.md` loaded before every UI edit (contrast, states, focus, banned habits) | Nothing; used as is |
| Platform rules | `ios.md` (HIG: 44pt, Dynamic Type, semantic colours, dark mode, Reduce Motion), `android.md` (Material 3: 48dp, sp, colour roles, predictive Back) | Turns the mechanical parts into checks |
| Per-edit feedback | Detector hook on web files (`.tsx`, `.css`, `.vue`, …) | A matching hook for `.swift` and `.kt` files |
| Reviews | `harden` (i18n, edge cases), `audit` / `audit.native` (scored P0–P3), `critique`, `polish`, `extract` | Runs them in a fixed order as the definition of done, with the unslop review between the audits and `polish` |
| CI gate | `impeccable detect` exits 2 on primary findings; DESIGN.md drift is advisory | Promotes drift findings to failures, adds what the detector doesn't see (spacing scale, logical properties, hard-coded strings, rendered accessibility), and covers native |
| AI-generated tells | Detector rules for some (AI palettes, gradient text, dark glows, bounce easing, buzzwords) | Checks for the tells the detector misses, and the unslop review: an adapted checklist from Damir Sokolovsky's unslop (CC BY 4.0) |

## 5. Tokens

### 5.1 Source of truth

Decided: **W3C DTCG JSON is the only place token values live.** Everything else is generated: CSS variables, Swift, Compose, the DESIGN.md frontmatter and the impeccable sidecar. This gives native platforms real themes, dark mode and brands, while impeccable keeps reading the same values.

Consequence: `/impeccable document` may edit only the DESIGN.md prose. The managed AGENTS.md block says so, and `izzy-ds check` fails if the frontmatter differs from what the build produces.

### 5.2 Tiers

1. **Primitive**: raw values with no meaning (`color.amber.400`, `space.4`, `radius.2`). Never used by components.
2. **Semantic**: meaning (`color.text.default`, `color.surface.raised`, `color.action.primary`, `space.inline.md`, `radius.control`). The layer brands and appearances override.
3. **Component**: optional, only when a component needs its own knob (`button.primary.background` → `{color.action.primary}`).

**Standard semantic vocabulary.** The kit ships a standard list of semantic names. Twelve are required:
- colour: `color.text.default`, `color.text.on-action`, `color.surface.page`, `color.action.primary`, `color.border.control`, `color.focus.ring`, `color.status.error`
- typography and shape: `typography.body`, `radius.control`
- tap targets: `size.target.web`, `size.target.ios`, `size.target.android`, each required only for its own platform

The rest of the list (muted text, raised surfaces, the type ramp, spacing groups, motion) is optional. Templates scaffold these names, `adopt` suggests them, and `doctor` reports missing required ones. Platform conventions build on them; for example, Android's Material 3 roles map from them automatically. Projects may add their own names. The list is a shared vocabulary, not a limit.

**The token set is closed.** The build writes a registry (`tokens-dist/registry.json`): every semantic and component token, its platform names (CSS variable, Swift symbol, Kotlin property) and its type. `check` enforces:

- In a constrained property (colour, spacing, size, radius, typography, shadow, motion), UI code may use only a registry name or a generated project alias (section 5.4) that points at one.
- A custom property, constant or variable declared outside the generated files that holds a raw value and feeds a constrained property fails. So `--local-gap: 13px; padding: var(--local-gap)` fails, and so does `let gap: CGFloat = 13` used in `.padding(gap)`.
- Primitive tokens are not in the UI registry, so referencing one fails.
- **Only generated files are exempt.** There's no exemption for a hand-written "theme module": theme code that maps tokens onto platform APIs is ordinary code and may reference only registry symbols.

Every platform enforces this the same way, with two rules that work on the syntax tree, not text patterns:

- **Use rule:** an argument to a constrained property or modifier must be a registry symbol, or a local value initialised from one.
- **Declaration rule:** a variable, constant or custom property declared outside the generated files may not hold a raw constrained value. This blocks indirection across files at the declaration site.

Sections 7.2–7.4 name each platform's implementation.

### 5.3 Themes and brands

Expressed with the DTCG **Resolver** module (2025.10). The Resolver applies `resolutionOrder` in order, with the last declaration winning, and resolves aliases after merging. izzy-ds fixes one composition model on top of that:

| Order | Item | Holds |
|---|---|---|
| 1 | set `foundation` | Neutral primitives, scales (space, radius, type ramp), motion |
| 2 | modifier `brand` (one context per brand) | That brand's palette as *palette slots* (`palette.accent.400`, `palette.neutral.950`, …) and its fonts |
| 3 | modifier `appearance` (`light`, `dark`, optional `high-contrast`) | Semantic tokens as aliases to palette slots (`color.text.default` → `{palette.neutral.950}` in light, `{palette.neutral.50}` in dark) |
| 4 | modifier `brand-appearance` (optional, default empty) | Rare brand-specific overrides for one appearance, in contexts named `<brand>.<appearance>` |

Aliases resolve after the merge, so each brand's palette flows through the shared appearance mapping. Components never change per brand. The kit computes the inputs for every brand × appearance permutation itself (including `brand-appearance`), so teams never pass them by hand.

**Expected-output tests.** `tokens/tests/*.json` pins resolved values for the tokens that matter (text, surface, action, focus) in every permutation. `check` fails when a resolved value differs.

**Contrast in every permutation.** Foundations declare the text/surface pairs that must meet WCAG 2.2 AA (4.5:1 body, 3:1 large text and UI parts). `check` verifies every pair in every brand × appearance.

On 2026-10-26 Style Dictionary 5.7.1's docs (via Context7) showed no native Resolver support. The kit enumerates the permutations itself and runs Style Dictionary once per permutation. If Style Dictionary gains native support, the kit switches to it.

### 5.4 Platform output

| Platform | Output | Notes |
|---|---|---|
| Web | CSS custom properties per appearance and brand (Style Dictionary `css/variables` with `options.selector`, e.g. `[data-theme="dark"]` and `@media (prefers-color-scheme: dark)`); optional Tailwind v4 `@theme` | Prefix configurable (default derived from the project name) |
| iOS | An Asset Catalog with one `.colorset` per semantic colour (light, dark and high-contrast appearances), plus a Swift API that **references those assets by name**: `Color("color/text/default", bundle: .module)`, exposed as `Color.ds.textDefault`. Also spacing/radius constants and text styles mapped to Dynamic Type | The built-in `color/ColorSwiftUI` transform emits literal `Color(red:…)` values that never switch with appearance, so izzy-ds uses a custom format and action. A test resolves every public colour in light and dark and compares it with the token values |
| Android | Kotlin objects for Compose, plus a Material 3 `ColorScheme` (light/dark) and `Typography` | Font sizes in `sp`, dimensions in `dp`; needs izzy-ds custom transforms and formats — see section 7.4 |
| impeccable | DESIGN.md frontmatter + `.impeccable/design.json` | A defined projection, section 5.5 |

Existing projects can keep their current names: the build can emit aliases with the project's existing variable names (the article's "project alias" layer), so adoption doesn't require renaming every usage at once. Aliases are generated, listed in the registry, and point only at registry tokens.

### 5.5 DESIGN.md projection

DESIGN.md's schema is narrower than the token source, so the generated file is a **projection** with stated losses, not a copy:

- **Scope:** the default brand in the light appearance. Dark values, the other brands, shadows, motion and breakpoints go to the sidecar's `extensions`. Anything that fits neither is listed by name in the sidecar's `extensions.notProjected`, so nothing is dropped silently.
- **Mapping:**
  - colour → `colors`
  - typography composites → `typography`
  - `radius.*` → `rounded`
  - `space.*` → `spacing`
  - component tokens → `components`, only the 8 props the schema allows
  - Names map deterministically: the group prefix is dropped and dots become hyphens, so `color.text.default` → `text-default`. The full map is written to the sidecar's `extensions.nameMap`. If two tokens would map to the same name (`color.text.default` and `color.text-default`), the build fails before writing anything and names both tokens.
- **Checks:** `@google/design.md lint` runs on the generated file. The round trip exports DESIGN.md → DTCG with Google's CLI and compares the result against the projection only. The full token source is validated separately (section 5.3).

## 6. Specs

### 6.1 Layout

```
specs/
  index.md              generated: one line per spec (name, status, platforms, path)
  foundations/          color.md, typography.md, spacing.md, motion.md, elevation.md, accessibility.md, i18n.md
  components/           button.md, text-field.md, …   (only components that exist)
  patterns/             form-row.md, empty-state.md, …
```

Only components that exist get a spec. The article's lesson holds: a small, accurate spec layer beats a comprehensive, stale one.

### 6.2 Component spec format

Markdown with YAML frontmatter. The frontmatter is machine-checked; the prose explains intent.

```markdown
---
spec: izzy-ds/component@1
name: Button
status: stable            # draft | stable | deprecated
platforms: [web, ios, android]
built-from: [Icon, Spinner]
tokens:                   # allowlist per platform
  web: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
  ios: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
  android: [color.action.primary, color.text.on-action, radius.control, space.inline.md]
states: [default, hover, focus, pressed, disabled, loading]
a11y:
  role: button
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%          # layout must survive +40% text
  rtl: mirror-icon-only   # what flips in right-to-left
implementations:
  web: src/components/Button.tsx
  ios: Sources/DesignSystem/Button.swift
  android: designsystem/src/main/kotlin/…/Button.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark, edge-inputs]
---
```

An optional `rendered-exceptions` list records reasoned exceptions for rendered findings, where a platform's own audit is wrong on an element (§7.5).

Required prose sections, in order:

1. **Purpose** — what it's for and when *not* to use it.
2. **Anatomy** — its parts and the components it's built from.
3. **Variants and states** — every state listed in frontmatter, with its tokens.
4. **Accessibility** — role, accessible name, focus order, what assistive tech announces, target size, contrast in every appearance, Reduce Motion behaviour.
5. **Internationalisation** — string sources, expansion behaviour, truncation rule, what mirrors in RTL and what doesn't, plurals, locale formatting of numbers/dates inside it.
6. **Platform mapping** — the native control it maps to on each platform (native controls first, per HIG and Material 3) and any platform-specific behaviour.
7. **Do's and don'ts** — concrete, with values.

Pattern specs use the same frontmatter minus `a11y.role`, and must list the components they compose.

### 6.3 Fixtures and state galleries

**Fixtures never invent content.**

- `pseudo-long` and `pseudo-rtl` come from platform pseudo-locales, generated mechanically from the project's *real* source strings: Xcode's double-length and right-to-left pseudo-languages, Android's en-XA and ar-XB, and on web an izzy-ds pseudo-locale file derived from the source locale and rendered with `dir="rtl"`.
- `real-locales` renders every locale in the config's `locales` list, using the project's own translations.
- `edge-inputs` (very long names, emoji, scripts the project doesn't ship) live **only in test code**, labelled as test input. They are never rendered in shipped UI or in the example's screens.

**State galleries.** Rendered checks need something that opens each component in each state. Each platform uses its native mechanism:

- **Web:** Storybook stories when the project has Storybook; otherwise a kit-provided states route.
- **iOS:** a debug-only gallery screen, opened by the launch argument `-izzy-ds-gallery <component>/<state>`, so XCUITest can run the accessibility audit on it. It ships as a local Swift package; the one Xcode project change (add the package, one line in the app entry) is shown to the user and applied only with approval.
- **Android:** `@Preview`s for Roborazzi, plus a debug gallery activity for the emulator accessibility pass.

`adopt` proposes galleries as a diff and never writes them without approval. Without a gallery, stage 4 reports `not-run` for that platform. Whether `not-run` fails CI depends on the platform's enforcement level (section 7.1): it is allowed while observing, and fails in strict mode.

### 6.4 What `check` validates in specs

- Every token in `tokens:` exists in the resolved token set.
- Every `implementations:` path exists, and every shared component in code has a spec (configurable glob per platform).
- Every `states:` entry has a rendered fixture on each listed platform.
- `built-from` references existing specs (no cycles).
- `index.md` is up to date.
- `tokens:` is an **allowlist per platform**, so every repo can validate its own platform locally, including consumers that hold only one platform:
  - A platform's implementation may reference only the tokens in its list. Aliases count as the token they point at.
  - Every token in a platform's list must be used by that platform's implementation, so stale entries fail.
  - Tokens used inside a `built-from` child count toward the child's spec, not the parent's.
  - The union across platforms is derived for `index.md` and the docs. Nothing validates usage across repos.
  - This is how "the spec changed with the code" is enforced, without a noisy git-diff rule that would fire on every bug fix.

## 7. Enforcement

### 7.1 `izzy-ds check`

One command, the same on a laptop, in an agent hook and in CI. Like every command, it works in the project root: the nearest folder at or above the current one that holds `.izzy-ds/config.json`, never above the top of the git work tree (outside git, up to the filesystem root), or the folder a global `--root <dir>` names. A nested project's config, closer to the current folder, wins from inside it. It runs the platform adapters that apply to the project, merges their findings into one report (human-readable or `--json`), applies the baseline, and sets the exit code from the outcomes below.

**Stages**

1. **Freshness**: in a home, rebuild tokens, registry and DESIGN.md projection in memory and diff them against the committed output. In a consumer, verify the synced home artifact's digests (section 9.4).
2. **Spec integrity**: section 6.4, plus the expected-output and contrast tests in section 5.3.
3. **Source rules**: per-platform linters (7.2–7.4).
4. **Rendered rules**: accessibility, i18n and visual checks on component states (section 6.3).

**Outcomes.** Every check unit (one rule on one file, or one component state in one configuration) ends in exactly one of:

- `pass`.
- `fail`: a finding. It can be baselined.
- `error`: the infrastructure broke (a tool crashed, a simulator didn't boot, a tool version doesn't match `compat.json`). It is **never** baselineable and always fails CI.
- `not-run`: required coverage is missing (no gallery, a platform not set up).

The report lists coverage: which routes, states and configurations actually ran.

**Enforcement levels, per platform** (in `.izzy-ds/config.json`):

| Level | New `fail` | `not-run` | Used when |
|---|---|---|---|
| `observe` | Reported, CI passes | Allowed | The first days of `adopt`, before a baseline exists |
| `baseline` | Fails CI | Allowed only for gaps listed in config, each with a reason | After `adopt` records the baseline |
| `strict` | Fails CI | Fails CI | `init` projects from day one, except a platform whose install finds a unit it has nothing to run (a web app with nothing to render component states with starts at `baseline`, with `web:rendered:setup` as a gap, and says so in the plan); adopted projects once the baseline is empty and galleries exist |

Gaps (`gaps` in the platform's or core's config, each a unit and a reason) are allowed at `observe`, where they are recorded before the move to `baseline`, and at `baseline`, where they excuse a `not-run` unit. They are refused at `strict`, which ignores them: listing one there is a config error. A not-run unit that a gap excused is never silent: `check` prints a `GAP  <unit>  <reason>` line for it and lists it, with the reason, under `evaluation.excused` in `--json`; the count line still counts it as not-run and not blocking.

Moving a platform to a lower level is a config change with a recorded reason, so it shows up in review. `doctor` reports how ready each platform is to move up.

**Tiers** keep cost bounded:

| Tier | Runs | Scope | Target |
|---|---|---|---|
| Edit (agent hook) | Stage 3 on the edited files | Source rules that need no build. No String Catalog gate, no Gradle, no project build code (section 9.6) | Seconds; advisory, never authoritative |
| PR (CI) | Stages 1–4 | Rendered checks for **affected** components on: default brand × light and dark × LTR and pseudo-RTL × default and largest text, plus `pseudo-long`; on web also three renderings in the default look: at 320 CSS px wide (`#reflow`, and `#axe-320` for component states), and with the text spacing of WCAG 1.4.12 (`#text-spacing`; all in section 7.2) | Set from measurements on the example during the build and enforced with job timeouts |
| Main / nightly (CI) | Stages 1–4 | The full matrix: every brand, every real locale, high contrast | Same |

**One dependency graph** decides both which checks run and which cached results are reused. Its nodes:

- global inputs: tokens and the resolver, the registry, global style files (globs in config), translation files, izzy-ds config, `compat.json`, foundations specs
- per component: its spec, its gallery and fixture files, its implementation files and their import closure, and its `built-from` children
- per rendered unit: the render configuration

**Change rules.**

- A change to a global input affects **every** component on the platforms it touches.
- A change to a component's spec, gallery, fixtures or implementation closure affects that component and every spec that lists it in `built-from`, transitively, plus the patterns that compose it.
- **Import closure, v1:**
  - Web resolves the module graph.
  - Swift and Kotlin don't yet, so any change in a platform's UI source set marks every component on that platform as affected.
  - Wherever dependencies can't be resolved, everything on that platform runs and no cached result is reused.
- `--changed` is available for local speed but never decides CI's scope. CI always expands changes through the graph.

**Batching and caching.**

- One simulator or emulator boot per job, with all states in one test run.
- A cached result is reused only when the digest of every graph input reachable from its unit, plus its render configuration and tool versions, is unchanged.
- The cache is local state, never repository content: its entries are plain JSON with computable keys, so a committed one could forge a pass. When git tracks any file under a `.izzy-ds/cache/` (matched on case-folded path segments from the work tree's top, as a case-insensitive disk opens them), or the cache's path or an entry in it is a symlink, the run ignores the whole cache (no reads, no writes) and reports it as not-run, until the files leave the index or the link is replaced.
- In CI the cache is written but read only when `IZZY_DS_TRUST_CACHE=1` is set. Set it only when untrusted PRs cannot write the restored cache.

### 7.1a Coverage limits (v1)

Web source rules cover CSS, SCSS and Less files; `<style>` blocks in Astro, Vue and Svelte files; inline `style` attributes and objects in templates and JSX; and Tailwind classes: `izzy-ds check` compiles each class found in a class attribute, class directive or class helper (`clsx`, `cn`, `classnames`, `cva`, `tv`, `twMerge`, `twJoin`, and those `platforms.web.options.classHelpers` names), and each `@apply` class, with the project's own Tailwind, and judges the CSS it produces with the registry rules; arbitrary values (`p-[13px]`, `bg-[#777]`) are also judged from the class text, in the editor too. A class kept outside those places (a constant passed to `className` later, a class built at run time) isn't checked. They do **not** cover CSS-in-JS libraries (styled-components, emotion) in v1. `doctor` reports when it detects one, so a team knows what isn't checked rather than getting a silent pass.

### 7.2 Web

Verified 2026-10-26 (versions are current at that date).

SCSS/Less are also checked in their compiled CSS: `izzy-ds check` compiles each entry with the project's own compiler and maps the registry rule's findings back to the source line through the source map; the editor config checks the source only.

Tailwind classes are checked in their compiled CSS too: `izzy-ds check` compiles the project's Tailwind entry once with the project's own `tailwindcss` (a 4.x in the range `compat.json` gives), builds every class it found, judges each class's declarations with the registry rules and reports them on the class's file, line and column; the editor config judges arbitrary values only. A class that only Tailwind's default theme builds (after the kit's theme reset, `p-4` or `font-semibold` produce no CSS at all) is reported too, as `web/tailwind-off-scale`, with the token utilities of its root to use instead, so a default-scale class never fails silently.

**Tools and the threat model.** Repository content is untrusted: a pull request can plant files anywhere, `node_modules` included. The web adapter runs the project's own tools (stylelint and its plugins, the syntaxes, ESLint and its packs, the Sass and Less compilers, the template compilers, impeccable, Tailwind and its `@plugin` packages), so it draws one boundary: installed `node_modules` is trusted like the project's build; committed content under `node_modules` is not; projects that commit `node_modules` must vendor tools outside it or accept that izzy-ds refuses them. git's configuration (system, global, the repository's own `.git/config`) is trusted the same way: a pull request can't change it, it is the developer's or CI's own setup, and the developer's own `git status` and `git diff` already run what it defines (a clean filter, say); repository content, `.gitattributes` and `.gitmodules` included, is not. Every git call izzy-ds makes still refuses every transport (`protocol.allow=never` and an empty `GIT_ALLOW_PROTOCOL`, which overrides any `protocol.<name>.allow`), never fetches lazily and runs no fsmonitor hook. The environment is trusted the same way (PR #15 third Codex review): the PATH entries the user set (direnv's, which `direnv allow` trusts, included), `GIT_DIR`, `GIT_WORK_TREE`, `GIT_EXEC_PATH` and the other `GIT_*` variables are the developer's or CI's own, and their own shell and git already honour them. izzy-ds removes only what package managers inject on its behalf: every PATH entry with a `node_modules` segment (compared folded), and empty or relative entries, which resolve against the working folder. The git it runs is an absolute path, never a bare `git`: the first executable `git` (on Windows only `git.exe`) on what is left of PATH, which is also the PATH git's own children get. With none, every git call fails closed with one error. A tool loads only from the `node_modules/<name>` package its version came from, never through the project's own `package.json`; only from a real path in the repo or in izzy-ds's own install (a tool hoisted above the repo root is refused); and only when git tracks none of its files (every tracked path listed once per run from the work tree's top, twice with submodules; skipped outside a git work tree, a stated limitation). When git refuses the repo as another user's checkout (dubious ownership), izzy-ds doesn't override that check; the run fails closed with one error that names the `git config --global --add safe.directory` command. What a tool loads in turn is held to the same boundary at module resolution: while izzy-ds loads and runs a project tool, a resolved file inside the repository's git work tree (the whole of it, not only the izzy-ds root: Node's resolution walks every folder above an importer, so a committed `node_modules` above the root is the same repository) may load only if its real path is under a `node_modules` directory and git doesn't track it; files outside the work tree load, and so does izzy-ds's own built code. A `node_modules` directory is any path segment that folds to `node_modules`, as a case-insensitive disk opens it (`NODE_MODULES`, `node_moduleſ` with U+017F). The work tree is the outermost one: an izzy-ds root that is itself a submodule counts what its superproject commits above it. Every work tree around it that no gitlink names (a main checkout around a linked worktree, an outer repository around an untracked one, a checked-out submodule around an untracked repository) counts too: each folder above the root that is a work tree's top, up to the outermost, is found by plain discovery (the repository-selecting `GIT_*` variables removed) and listed with its own `ls-files`. The up-front refusal counts what they commit under `<a>/node_modules` for each folder `a` at or above the root, the folders Node's resolution and npm's PATH reach, so an unrelated sibling project's committed `node_modules` doesn't refuse the run. The load guard's boundary is the outermost of them: a resolved file inside it loads only from a `node_modules` folder no work tree there tracks, whatever link led to it. The way out for such an entry is a `git -C <its work tree's top> rm -r --cached …`. Every tracked path and every resolved file is compared by one key, the folded absolute path (NFC, full case folding), so a folder the index spells in another case or normalisation than the disk still matches; the probes of the folders around the root drop the repository-selecting `GIT_*` variables in any letter case, as Windows reads them. What a gitlink holds counts as committed when git doesn't recurse into it (a submodule whose `.gitmodules` entry is gone, an embedded repository added with `git add <folder>`): it is listed through the repository its folder holds, so an install there still loads, and one whose folder holds no repository covers its whole folder. A refusal names the way out, the `git rm -r --cached` that takes the content out of the index of the repository that tracks it, then deleting the folder and reinstalling (untracking leaves the committed bytes on disk). When the izzy-ds root isn't the repository's top (a folder below it, or a submodule whose superproject commits `node_modules`), the refusal names where to run the command, `(in <top>)`, and the folder by its absolute path: run in a submodule root, `:(top)` would name the submodule's own index. One function in `src/check/git.ts` (`untrackWayOut`) composes it for every refusal. An untracked nested repository (a repository inside the work tree that no gitlink names) can't be delivered by a commit, so it is outside the threat model. The package and executable checks hold the same boundary. Listing submodule files needs git ≥ 2.36.0; an older git fails closed with a message naming both versions. So neither a `node_modules` link to committed workspace code nor a committed transitive dependency runs; a refusal is one error unit for that tool, its compat unit (`web:compat:<tool>`, beside its other compat errors); a refusal that belongs to no single tool (git refusing the repo, or unable to list it) is the platform's one `web:compat` unit. Its `package.json` is read only as a regular file of at most 1 MiB. SCSS and Less compile in a child process with a deadline (`preprocessor.timeoutSeconds`, default 60 s), confined to the repo. Tailwind compiles in the same child, under the same deadline and a 512 MB heap cap, and reads only through izzy-ds's confined loaders; a `@source inline(…)` brace expansion with an unsafe bound, or over 10,000 classes (50,000 per entry), is refused before Tailwind sees it; a `@plugin` or `@config` naming a repo file outside `node_modules` is refused.

**The kit's own output.** The kit's own web CSS is `tokens.css`, `tailwind.css` when the config turns Tailwind output on, and `aliases.css` when the project names aliases, under `tokens-dist/css/` in a home and under `.izzy-ds/home/tokens-dist/css/` in a consumer (all three names there, since the home's config isn't mounted). The list comes from the current config's generators, never from `tokens-dist/registry.json`, which a pull request can edit. A whole file is skipped only where a registered check verifies its bytes. In a home, freshness rebuilds the files and compares bytes at the PR tier, so the source checks skip them whole, as they do the files the config's `generated` globs match. In a consumer, Plan 3's artifact digest check verifies the mounted home, its registry and `themes.json` included: a consumer's freshness stage is its one unit, `core:freshness:home-artifact` (never baselineable, so a consumer's check can't pass on a home it can't verify), which fails a mounted file that differs from the artifact, or one the artifact doesn't list. The source checks still read the mounted CSS, as defence in depth, where only the definitions of the registry tokens' own custom properties are exempt; anything else in them is judged as source. Only a custom property (`--…`) is ever a token definition, whatever a registry alias says, and a Tailwind theme variable counts only when the generator writes it for a registry token. Consumers keep that exemption, never the whole-file skip, even though the digest check verifies the mounted bytes: a hand-written value in a mounted file is still judged as source. The Tailwind check exempts only the registry tokens' own definitions in the kit's files, in a home too, and judges anything else in them as source.

| Concern | Tool and rule | Notes |
|---|---|---|
| Raw values instead of tokens | stylelint 17.x + `stylelint-declaration-strict-value` 1.12 (`scale-unlimited/declaration-strict-value` on colour, spacing, radius, font-size, shadow, duration properties); built-ins `color-no-hex`, `declaration-property-unit-allowed-list` | Plugin peer range is stylelint ≤ 17; pin stylelint 17 until it supports 18 |
| Closed token set (section 5.2) | **izzy-ds registry rule** (custom stylelint rule + the same check in the template/JSX scanner): every `var(--…)` in a constrained property must be a registry token or generated alias; custom properties declared outside generated files may not hold raw values that feed constrained properties | `declaration-strict-value` alone accepts any `var()`, so it can't close the set. Stylelint 18's `declaration-property-custom-property-allowed-list` can take over part of this once 18 is stable |
| Logical properties (RTL) | Built-in `property-layout-mappings`, `unit-layout-mappings`, `value-keyword-layout-mappings` set to `"flow-relative"` (stylelint ≥ 17.10) | No plugin needed; `stylelint-use-logical` is in maintenance mode |
| Hard-coded UI strings (any framework) | **izzy-ds pseudo-locale render pass**: render the states gallery and the routes listed in config with the generated pseudo-locale. Any app-owned text not in pseudo form is a hard-coded string. "App-owned text" means text nodes plus the attributes `aria-label`, `aria-description`, `alt`, `title`, `placeholder`, button `value`, the document `<title>` and meta description | Works for React, Astro, Svelte, Twig or plain HTML, because it checks the output. Runtime data (names, user content) is exempt when marked with the standard HTML `translate="no"` attribute. Text made only of digits and punctuation is exempt (formatted numbers and dates). The report lists the routes and states covered. Needs the project's i18n setup to load one extra locale, which `adopt` proposes |
| Hard-coded UI strings (source, when a supported library is present) | `eslint-plugin-lingui` 0.16 `lingui/no-unlocalized-strings` (ESLint 8–10) or `eslint-plugin-i18next` 6.1 `i18next/no-literal-string` (ESLint 9), chosen to match the project's i18n library | Faster feedback for JSX projects. The rule is off in Lingui's recommended config; the kit enables it |
| JSX accessibility (source) | `eslint-plugin-jsx-a11y` 6.10 `flatConfigs.strict` on ESLint 9, or the ESLint 10–ready fork `eslint-plugin-jsx-a11y-x` 0.2 | jsx-a11y doesn't support ESLint 10 yet; `adopt` detects the ESLint major and picks. The editor config (`izzy-ds/eslint/editor`) goes beside the project's own: ESLint refuses a plugin namespace registered twice with different objects, so its default export reuses the plugin objects the project's `eslint-config-next` registers (`[...next, ...izzyDs]`), and `withConfigs(configs)` reuses those of any earlier configs; a config that registers a shared plugin by hand needs `withConfigs` |
| Accessibility (rendered) | Storybook 10 `@storybook/addon-a11y` with `parameters.a11y.test = 'error'`, run through `@storybook/addon-vitest` (Vitest 4–5, Playwright browser); or `@axe-core/playwright` 4.14 against the project's own states page when there is no Storybook | Not `@storybook/test-runner`: its support ends in Storybook 11 |
| Reflow (rendered, WCAG 1.4.10) | **izzy-ds rule** `web/reflow` (issue #125), in a unit of its own, `…#reflow`: each state and route once per brand, in its default look, at 320×256 CSS px (1280×1024 at 400% zoom). Fails when the page scrolls sideways, when a text or a control is cut off at 320 that is whole at 1280 px, or when one that nothing at 1280 px matches (by a unique id, else by role or element and text) is cut off at 320 and still partly in view. A page that threw, or whose layout doesn't settle, is an error. The page is measured at 1280 px only when something is cut off at 320 | axe has no rule for it. What is cut off at both widths is hidden on purpose. `overflow-x: hidden` on a page that is too wide still fails: WCAG failure F102 is content that the narrow page takes away. No screenshot at this width; axe has a visit of its own there (the next row) |
| axe in a narrow layout (rendered) | The accessibility row's axe (issue #270), in a unit of its own, `…#axe-320`: each component state once per brand, in its default look, at 320×256 CSS px, with the tags and the page visit it has at 1280 px. In both visits every running animation that has an end is first brought to it (as Playwright does for a screenshot); one without end keeps running. Where one still runs after ten such ends, or the page gives no animation frame in 3 seconds, axe judges the page as it is, the unit's detail says so, and no finding at 320 px is said to be absent at 1280. A finding is `web/axe-320/<rule>`. One that axe has at 1280 px too in the same look and run (the same baseline identity) is left to the state's own unit, and the detail counts it. No unit for a route or a Storybook story; a story's `#reflow` unit says that axe did not run at 320 px | A narrow layout shows other elements and puts targets closer together, so any rule can differ, and axe's metadata doesn't say which do. A rule id of its own keeps what is accepted at one width from hiding the same fault at the other |
| Text spacing (rendered, WCAG 1.4.12) | **izzy-ds rule** `web/text-spacing` (issue #126), in a unit of its own, `…#text-spacing`: each state and route once per brand, in its default look, at 1280 px. One visit measures the page, adds the spacing (line height 1.5, letters 0.12em, words 0.16em, 2em after a paragraph; a higher value of the page's is kept) and measures again. Fails when a text or a control that is whole before is cut off after, or has nothing left in view; an item is told by its own node, wherever the page puts it. A text that didn't get the spacing (its own `!important` in a `style` attribute) is not judged, and the unit's detail says so. The errors are those of `web/reflow` | axe's `avoid-inline-spacing` reads `style` attributes and renders nothing. What is cut off without the spacing too is meant. Overlapping text stays with the reviews |
| Visual matrix | Playwright 1.64 `toHaveScreenshot` with `colorScheme`, `locale`, `forcedColors`, `reducedMotion` per project; or Vitest browser `toMatchScreenshot()` inside Storybook stories with globals for theme and direction | Playwright has no RTL emulation: the page sets `<html dir="rtl">` from a URL parameter or a Storybook global |
| Design quality + DESIGN.md drift | `impeccable detect --json` on source files, and on the running dev server or built HTML for rendered rules; izzy-ds promotes `design-system-*` advisory findings to failures | Source-file scans skip element rules (contrast, tiny text); the rendered scan covers them. impeccable judges drift against the DESIGN.md its lookup finds, so any other DESIGN.md it would load for a source file fails (`web/design-md-copy`). Its lookup stops at the nearest `package.json`, so a home whose web app sits in a `packageDir` below the root gets a generated mirror, `<packageDir>/DESIGN.md` and the sidecar beside it, which freshness covers like any generated file. The build trusts the reviewed home and config: a pull request that rewrites the root DESIGN.md or `.izzy-ds/config.json` changes what the build produces, and that rewrite is visible in review; the kit guarantees only that the build never silently overwrites a file that differs from what the reviewed home produces, and never deletes one. Ownership comes only from facts a pull request can't forge, never from a committed record, and a destination whose DESIGN.md frontmatter holds any key the kit doesn't write (the kit owns all of the frontmatter), or a sidecar with a top-level key the home's sidecar doesn't have, is never overwritten, whatever else holds: a mirror is written only at a destination the current config generates, and only over an absent file, the bytes about to be written, or the home's file as it is on disk before the build writes it or as committed at `HEAD`, so a team's own `app/DESIGN.md` or a hand-edited mirror is refused with a `BuildError`, and freshness says a hand-edited one won't be overwritten. The build never deletes a mirror. Any other DESIGN.md impeccable would load, and any other design-system DESIGN.md (the kit's frontmatter) elsewhere in the work tree, a mirror left behind included, fails `web/design-md-copy` even when identical to the home's, and so does the sidecar beside it; an ordinary document named DESIGN.md off the lookup path is ignored, and izzy-ds never deletes one |
| AI-generated look ("slop") | `web/transition-all`, `web/animated-layout-property` (sizes, insets, margins, paddings and, since issue #128, `font-size` and its shorthand `font`) and `web/hover-scale` (stylelint, inline styles, compiled Tailwind classes, and the stylesheets Tailwind loads, each declaration block judged by its effective transition); `web/copy-emoji` and `web/copy-exclamation` (every real-locale catalog in `platforms.web.options.i18n.catalogs`); `web/looping-animation` and, for a duration whose property comes from the cascade (the initial `all`), `web/transition-all` (rendered) | What impeccable 4.7.0's detector doesn't catch on unslop's own examples (checked 2026-11-01). The judgement tells are the unslop review (section 7.6). A brand whose voice uses one of these tells baselines the findings |
| DESIGN.md validity | `@google/design.md` 0.4 `lint` (11 rules incl. `broken-ref`, `contrast-ratio`) on the generated file | Its CLI converts DESIGN.md → DTCG only; izzy-ds writes its own DTCG → frontmatter generator |
| Tailwind (optional) | Style Dictionary `css/variables` with `selector: '@theme'` plus a name transform, after an `@theme` block that resets (`--<namespace>-*: initial`) every Tailwind theme namespace whose utilities set a constrained property, so defaults such as `p-4` or `font-semibold` compile to nothing | No official SD Tailwind v4 format; the community `sd-tailwindcss-transformer` has one maintainer, so it's not a dependency. The reset list is derived from Tailwind's `theme.css` and the property groups, and a test pins it against the compiler. `--breakpoint-*` and `--container-*` stay, so responsive (`md:`) and named container-query (`@md:`) variants keep working; the utilities they also drive (`container`, `max-w-3xl`) are judged in the compiled CSS. `--drop-shadow-*` and `--blur-*` stay too: their utilities set `filter`, which no group constrains. Utilities with a fixed value (`rounded-full`, `border`, `p-px`, `duration-150`) are outside the reset |

### 7.3 iOS (SwiftUI)

Verified 2026-10-26 (Xcode 27.0).

| Concern | Tool and rule | Notes |
|---|---|---|
| Closed token set (section 5.2) | **izzy-ds Swift checker** built on apple/swift-syntax: implements the use rule (arguments to `.padding`, `.frame`, `.font`, `.foregroundStyle`, `.background`, `.cornerRadius`/`.clipShape`, `.shadow` and the other constrained modifiers listed in the rule config must be `Color.ds.*` / `DS.*` registry symbols or locals initialised from them) and the declaration rule (no `Color`, `CGFloat`, `Font` or `EdgeInsets` constants with raw values outside generated files) | Prebuilt as a macOS binary in izzy-ds's own CI, shipped in the npm package with its digest; never compiled in the user's repo |
| Fast first pass on raw values (`Color(red:`, `Color(hex:`, `.font(.system(size:`, `.padding(13)`) | SwiftLint ≥ 0.65.1 `custom_rules` (regex, `severity: error`), excluding generated files only; `swiftlint lint --strict` in CI and through `SwiftLintBuildToolPlugin` (SimplyDanny/SwiftLintPlugins) in Xcode for in-editor feedback | Regex can't see indirection, so the Swift checker is the authority; SwiftLint gives instant feedback in Xcode |
| Baseline | None at the tool level. izzy-ds runs SwiftLint without `baseline:`, so every finding reaches the one izzy-ds baseline (section 7.5) | A tool baseline would hide findings before izzy-ds sees them |
| Hard-coded / unlocalised strings | The Swift checker flags `Text(verbatim: "…")` and `Text(<non-literal String>)` that isn't wrapped in `String(localized:)` or a `LocalizedStringKey`. It also flags literal `accessibilityLabel` / `accessibilityHint` strings that bypass the catalog. Plus an **izzy-ds String Catalog gate** (below) | SwiftUI `Text("literal")` is already a `LocalizedStringKey`, so a literal is only "hard-coded" when it's missing from the catalog. Xcode itself never fails on untranslated strings |
| String Catalog gate | 1. Copy the committed catalogs to a temp folder. 2. Build every scheme and platform listed in config with "Use Compiler to Extract Swift Strings" on, and sync the temp copies against the emitted `.stringsdata` (`xcrun xcstringstool sync`). 3. Any difference between the temp copy and the committed catalog fails ("catalog out of date — sync in Xcode and commit"). 4. On the committed catalog, every locale in the config's `locales` list needs a `translated` unit for every key, including each plural and device variation. 5. `stale` keys fail. Keys marked `extractionState: manual` are exempt from staleness but still need translations | Comparing a temp copy means the gate can't pass by repairing the catalog itself. Needs a build, so it runs in the PR tier, never in the edit tier |
| AI-generated look ("slop") | `ios/copy-emoji` and `ios/copy-exclamation` on the committed String Catalogs, using the same `copyTells` as web (section 7.2) | Separate from the String Catalog gate: it reads the committed `.xcstrings` file, which already holds the auto-extracted keys, so it needs no build and runs in every tier, the edit tier included. It reads every locale's string values, including plural, device and substitution variations, and skips keys with `shouldTranslate: false` |
| Accessibility (rendered) | `XCUIApplication().performAccessibilityAudit(for: .all)` (Xcode 15+/iOS 17+) in a UI test that opens every component state: contrast, Dynamic Type, element detection, hit region, element description, clipped text, traits. The izzy-ds issue handler **records every issue** to a JSON report and lets the test pass; `check` then applies the one izzy-ds baseline | Nothing is suppressed inside the test, so "fixed" and "hidden" never look alike |
| 44 × 44 pt targets | **izzy-ds UI-test helper**: for actionable elements only, check that the frame is at least 44 × 44 pt. Actionable means buttons, links, switches, sliders, steppers, segmented controls, text fields and pickers, elements with the button trait, and custom controls registered by an accessibility identifier prefix (`ds.control.`). A text field smaller than that is judged through the innermost registered container around it when that container is enabled, can be hit and holds no other text field, and the unit's detail says so; that a tap in the container reaches the field is the container's claim, which the kit does not test | `isHittable` only means XCTest can tap a point, so checking every hittable element would flag static content. Apple doesn't document the `.hitRegion` audit's threshold, so it isn't relied on for 44 pt |
| Pseudo-languages | UI tests launched with `-NSDoubleLocalizedStrings YES` (expansion), `-NSForceRightToLeftWritingDirection YES` and `-AppleTextDirection YES` (RTL), `-NSShowNonLocalizedStrings YES` (unlocalised strings shout), via `XCUIApplication.launchArguments`; real locales via `-AppleLanguages "(fr)"` | `xcodebuild -testLanguage` doesn't accept pseudo-languages |
| Visual matrix | pointfreeco/swift-snapshot-testing 1.19.7: each component state at `\.dynamicTypeSize` `.large` and `.accessibility5`, `\.colorScheme` light and dark, `\.layoutDirection` LTR and RTL; recorded and compared on one pinned simulator. iOS draws some system parts (the glass around a bar item) in one of two ways, chosen at launch, so a state whose picture misses by a hair, with every unequal pixel inside a navigation bar, toolbar or tab bar, is launched again, up to 5 times in all, and each launch is compared by the same threshold (a pixel counts as different when its colour is more than 2 ΔE away (perceptual precision 0.98), and one such pixel fails); a difference anywhere else fails at once, and so does one in a bar that iOS reports as large as the whole canvas, which says nothing about where; a reference is the picture that launches 1 and 2 both drew, or, when those two are a hair apart, the rendering seen most often in five launches; five different pictures are an error that leaves an old reference as it was | Xcode has no built-in snapshot comparison |
| Token output | **izzy-ds custom Style Dictionary format and action** (section 5.4): the action writes one Asset Catalog `.colorset` per semantic colour with light, dark and high-contrast appearances; the format writes Swift that references each asset by name (`Color("color/text/default", bundle: .module)`), exposed as `Color.ds.*`, plus spacing, radius and Dynamic Type text-style constants. A generated test resolves every public colour in light and dark and compares it with the token values | Built-in `ios-swift` groups emit UIKit `UIColor`, and `color/ColorSwiftUI` emits literal values that don't switch with appearance, so neither is used |

**Corrections verified while planning (2026-10-26, Xcode 27.0 / iOS 27.0 SDK).** These override the table above where they differ:

- **Accessibility strings:** a literal `accessibilityLabel` or `accessibilityHint` in SwiftUI resolves to the `LocalizedStringKey` overload, so it doesn't bypass the catalog. The Swift checker flags what does bypass it: non-literal strings, `Text(verbatim:)`, and UIKit `accessibilityLabel = "…"`.
- **String Catalog gate, step 4:** auto-extracted keys in the source locale count as translated, since the key is its own value. Keys with `shouldTranslate: false` are exempt.
- **SwiftLint suppressions:** SwiftLint always honours `swiftlint:disable` and has no flag to ignore it. The Swift checker reports every such comment as a suppression instead. SwiftLint also needs `DEVELOPER_DIR` pointing at a full Xcode.
- **Xcode integration:** still one `project.pbxproj` edit, shown for approval. It adds the test kit, the generated `DSTokens` package and the SwiftLint build-tool plugin, plus a two-line app-entry change (an import and a modifier).
- **High contrast:** a `high-contrast` appearance doesn't cover dark mode with Increase Contrast on. The resolver may define `dark-high-contrast`; without it, dark is used.
- **Brands:** an iOS app target ships one brand, `platforms.ios.options.brand` (default: the resolver's default brand). A multi-brand iOS product configures one target per brand, and the nightly matrix covers each configured target's brand.
- **44 pt check:** stock system controls whose hit area the system manages (`Toggle`, `Stepper`, segmented `Picker`, `Slider`) are exempt. Their visible frames are smaller than their hit regions, and a frame check would flag Apple's own controls. Buttons, links and registered custom controls are checked.
- **System bars (owner's ruling, issue #152):** System bars are the system's: izzy-ds reports none of the three (44 pt, text size, contrast) for items inside a navigation bar, toolbar or tab bar. What is lost: a team's own colours on a bar item are not contrast-checked in the rendered stage. XCUITest shows an element's type and not who drew it, so a container the app itself exposes as a toolbar or a tab bar counts as a bar too. An audit issue is dropped only when its element is matched to exactly one element of the app's tree and that one is inside a bar; every other audit type there is still reported.
- **A state the system draws (issue #179):** a state that iOS draws itself, such as the focus of a bar item under Full Keyboard Access, which a UI test could not drive (with it on, the Tab key moved no focus), is not judged in the rendered stage. Its gallery entry shows the component as it is by default, and so does its reference picture; the spec says so.

### 7.4 Android (Compose)

Verified 2026-10-26.

| Concern | Tool and rule | Notes |
|---|---|---|
| Closed token set (section 5.2) | **izzy-ds custom detekt rule set** (syntax tree, no type resolution needed): the use rule (arguments to `Modifier.padding`, `size`, `height`, `width`, `background`, `border`, `clip`, `shadow`, and `color`/`fontSize`/`style` parameters of text and surface composables must be `Ds*` registry properties or locals initialised from them) and the declaration rule (no `Color(0x…)`, `.dp`, `.sp` or `TextStyle` values with raw numbers outside generated files) | Nothing existing catches these: Android Lint's `HardcodedText` covers XML only; slackhq/compose-lints 1.6 and mrmans0n/compose-rules 0.6.8 have no hard-coded-value rules; detekt's `ForbiddenImport`/`MagicNumber` are too blunt. Only generated files are exempt; the generated Material 3 theme counts as generated |
| Hard-coded UI strings (`Text("…")`) | Same custom detekt rule set: string literals passed to text-bearing composables fail unless they come from `stringResource`/`pluralStringResource` | XML layouts keep Android Lint's `HardcodedText` |
| AI-generated look ("slop") | `android/copy-emoji` and `android/copy-exclamation` on the string resources (`res/values*/strings*.xml`), using the same `copyTells` as web (section 7.2) | It reads `<string>`, and the `<item>`s of `<plurals>` and `<string-array>`, with nested text included and Android escapes decoded. It skips strings marked `translatable="false"` and the generated pseudo-locales |
| Compose correctness | slackhq `compose-lint-checks` 1.6.1 (e.g. `ComposeM2Api` bans Material 2) and mrmans0n `compose-rules` for detekt | Optional packs, enabled by `adopt` when Compose is detected |
| Baseline | None at the tool level. izzy-ds runs Android Lint and detekt without their `baseline` files, and collects every ATF result into the izzy-ds report, so every finding reaches the one izzy-ds baseline (section 7.5) | Teams that already have Lint or detekt baselines get them imported into the izzy-ds baseline during `adopt`. How ATF results are captured without failing the test early (a result handler, or catching and recording the exception) is confirmed during the Android build; either way nothing is dropped |
| detekt version | Target detekt 1.23.8 (stable) now, with the rule set written so the 2.0 rule API migration is contained in one module | 2.0 is still alpha and changes the rule API |
| Accessibility (rendered) | Compose `enableAccessibilityChecks()` (`ui-test-junit4-accessibility`; the kit's test sources need Compose UI 1.11.0 or later, which is Compose BOM 2026.04.01 or later) on an API 34+ emulator in CI; locally and on the JVM, `roborazzi-accessibility-check` running ATF under Robolectric | ATF 4.1.1 checks touch target size (48dp), text and image contrast, missing labels, duplicate labels, traversal order, text size; throws on ERROR by default |
| Touch targets in code | Specs require `Modifier.minimumInteractiveComponentSize()` (material3) on custom controls; ATF verifies | |
| Pseudo-locales | `isPseudoLocalesEnabled = true` on debug; en-XA (accented, longer) and ar-XB (RTL); in tests via `DeviceConfigurationOverride.Locales(LocaleList("ar-XB"))` and `.LayoutDirection(...)`, in previews via `@Preview(locale = "ar-rXB")` | **Spike needed**: whether pseudo-strings render under Robolectric/layoutlib. Fallback: run the pseudo-locale pass on the emulator job |
| Visual matrix | Roborazzi 1.77 (`generateComposePreviewRobolectricTests` honours `@Preview` `fontScale`, `locale`, `uiMode`) | Not Paparazzi (no stable release in ~2 years) or Google's alpha screenshot plugin (moving to AGP test suites). `@Preview` has no layout-direction parameter; RTL comes from the locale |
| Token output | Style Dictionary `compose/object` + **izzy-ds custom transforms and formats**: px→dp and DTCG `dimension` font sizes→sp with correct units, Material 3 `ColorScheme` (light/dark) and `Typography` | Built-in `size/compose/remToDp`/`remToSp` ignore units and multiply by 16, and `remToSp` only matches the non-DTCG `fontSize` type |

**Corrections verified while planning (2026-10-26).** These override the table above where they differ:

- **compose-rules:** 0.6.8 needs detekt 2.0 alpha. The last compose-rules release for detekt 1.23.8 is **0.4.28**.
- **No detekt Gradle plugin:** detekt 1.23.8's Gradle plugin doesn't work with AGP 9's built-in Kotlin, and Compose 1.12 requires AGP 9. So `check` always runs **detekt-cli**, and `detektPlugins` is wired only into projects that already apply the detekt plugin.
- **detekt-cli delivery:** the JAR (~70 MB) is fetched into a per-user cache by an approved plan step (`izzy-ds tools fetch android`), with its SHA-256 pinned in the izzy-ds package. `check` never downloads it.
- **JDK:** detekt 1.23.8 crashes on JDK 25, so the adapter pins a JDK both detekt engines support and reports it in `toolVersions`.
- **New Kotlin syntax:** detekt 1.23.8 parses with Kotlin 2.0.21. The izzy-ds rules live in a detekt-agnostic core, with a detekt 1.23.8 wrapper and a detekt 2.0 (alpha, pinned) wrapper. A file v1 can't parse goes to v2. Only a file neither can parse becomes a `not-run` unit: a visible coverage gap that `doctor` lists, never an `error`.
- **Text contrast (issue #167).** The framework only estimates the contrast of Compose text from the capture's pixels, and the estimate depends on density. So the kit measures it: after the capture its JVM run draws the unit's windows again through a canvas of its own, which sees each text's colour and exact background, and `check` judges the numbers in a third unit, `contrast` (`android/text-contrast`, an error). The ratio is the one that holds over the weakest patch of the text's own ink, a quarter of an em wide and a quarter of the height of an x high, or over all of its weakest letter; a text is judged as the windows above it leave it, and not at all where one takes the touches at its place and the keys, as a modal window does, and dims or paints over it; its state, name and weight come from the element that lays it out at that place. Large text goes by the declared size, as WCAG defines it. Unlike a screenshot it needs no pinned image (a Mac and CI's Linux gave the same numbers but for a ratio's last digits), so it fails on a developer's machine too. A text that cannot be measured is named with its reason and fails nothing; a result without the measurement, or with one that was not completed, never passes. The framework's estimate is advice where the text it is about was measured (both sides know it by its words, and the emulator's screen must hold no more elements that say them), and keeps the force `a11yFailOn` gives it anywhere else. Not measured: configurations drawn only on the emulator, and a screen above 16 million pixels.
- **JVM accessibility:** `roborazzi-accessibility-check` can't return its results (it prints and throws), so izzy-ds calls ATF's validator directly. Roborazzi's preview generator defaults to SDK 33, below ATF's 34, so the kit sets SDK 35.
- **Lint:** the standalone `lint` CLI refuses Gradle projects, and Lint's `xmlReport`/`xmlOutput` settings are deprecated since AGP 9.3. Android Lint therefore runs through Gradle in the PR tier only. Neither detekt nor Lint can ignore inline suppressions, so izzy-ds reports them itself.
- **Brands:** like iOS, the matrix covers the brands in `platforms.android.options.brands` (default: every brand). Nightly includes high contrast (and `dark-high-contrast` when defined).

### 7.5 Baseline

**One authority.** Adapters run every tool with its own baselines and suppressions off, and hand `check` the complete, unsuppressed report. `.izzy-ds/baseline.json` is the only place a finding can be accepted. `adopt` records every current finding there; existing tool baselines are imported.

**Identity.**

- *Source finding:* rule + file + enclosing symbol or selector + hash of the normalised snippet + occurrence index within that group. The occurrence index stops repeated identical violations from colliding. Line numbers aren't used, so unrelated edits don't invalidate entries.
- *Rendered finding:* rule + platform + component + state + configuration (brand, appearance, direction, text size, locale) + element identifier.

**Rules.**

- CI fails on any `fail` not in the baseline (at the `baseline` and `strict` levels).
- The baseline only shrinks. `check --update-baseline` removes entries that were fixed, and **only for scopes that ran successfully in that run**. A partial or `--changed` run never prunes what it didn't check. Nor does a run remove an entry that a unit at its state and configuration lists as `unjudged` (below): on the web by the match of an exception that names the element, with nothing added; on Android and iOS, where a finding can print an element by another name than an exception uses (`Button at 10,20 (80x40 px)` for the test tag `save`), every entry of a rule stays while a unit there lists anything unjudged for it. An entry whose finding was found and suppressed by an exception is removed all the same: its element was judged. The command says how many it kept for that, by reason, with the first three of each named.
- Adding an entry requires `--accept <finding> --reason "<who decided: why>"`. It's recorded in the file and shows up in review.
- **Inline suppressions** (`swiftlint:disable`, `@Suppress`, `eslint-disable`, `stylelint-disable`, `impeccable-disable`) are reported as suppressions. A new one without a reason comment fails. The reason uses the tool's own syntax where it has one (stylelint/ESLint ` -- <reason>`, impeccable `: <reason>`). Otherwise it's a comment `// izzy-ds: <reason>` on the same line or the line directly above (Kotlin `@Suppress`, SwiftLint).
- **Rendered exceptions** (issue #160). A platform's own audit can be wrong on one element. Apple's contrast audit failed a link whose colours measure 5.54:1, and the contrast check of Google's framework estimates from pixels and depends on density. For such a case the component's spec holds a reasoned exception instead of a baseline entry, so it sits next to the component it excuses and comes back into view with every review of that spec:

  ```yaml
  rendered-exceptions:
    - platform: web
      rule: web/axe/color-contrast            # exactly as check prints it
      states: [default, hover]                # spec states, listed; there is no wildcard
      configurations: ['*,light,*,*,fr']      # brand,appearance,direction,textSize,locale as check prints it; * per field, or: all
      elements: ['a.card-link']               # element ids as check prints them, or: all
      reason: 'IZZY (2026-12-22): axe reads the gradient behind the link; the colours measure 5.54:1'
      evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160, docs/evidence/card-link.txt]
      review-by: 2027-06-30                   # optional
  ```

  Every field but `review-by` is required, and nothing means "everything" unless it is written out: an exception lists its states, and only writes `all` for configurations or elements on purpose. `reason` takes the baseline's form, `<who decided>: <why>`. `evidence` holds `https://` links with a host, or repo paths, each a regular file inside the repo. An entry that repeats another (its lists in any order) is a `core/spec-format` finding. On iOS an exception names an element only by its accessibility identifier, and only while no other element of that screen has the same one or, without an identifier, is printed as it (`button:Open`). An element without one is printed by its type and its label (`link:VIEW DETAILS`, the second one on the screen as `link:VIEW DETAILS (2)`, whether or not the first one fails), and no exception can take that name: another control with that label could have the finding on the next run, and would pass unseen. A label can also change with the language. Each unit is judged by its own screen, so an identifier that two elements share in one state or language is refused there and holds elsewhere. The finding says which it is, in `render.exceptable` of `check --json`: the `name` to write in `elements`, or why the element is `refused` one; the text report prints the reason beside the finding, or the name where it differs from the printed one. An exception that lists a printed name which is no name for it says so on its `EXCEPT` line, and in the unmatched finding of a nightly run. `elements: all`, written out, still covers every element of the rule in the states and configurations it lists. On Android the same rule holds with the test tag (`Modifier.testTag`), or the resource name of a `View`'s id: the kit counts the elements that have it, in every window of the unit and off the screen too, in the call that judges the screen, in the live trees and in what the framework audited, and takes the larger count (`elementName` in a result, `{ name, count }`). Only a name with the count 1 and of at most 200 characters is one. A measured text (`android/text-contrast`) goes by its own tag, else by that of the nearest element that merges its descendants, never by any other tag around it, and its name must also lead to one text only (`{ name, count, texts }`, from the live trees). Elements of one window that are printed by one resource name are numbered (`row`, `row (2)`) by their place among all of them in the tree's order, failing or not (`elementPlace`), so a number stays with its element when another stops failing; no number made so equals another element's own name, and two results of one check on one element are one finding with both messages. An element is otherwise printed by its class and its place (`class:android.view.View#5`), which is another element's once the layout changes. The result of a kit from before this has neither key: its findings have no name, and two elements of one name stay an error of the unit, until `update`. An adapter that does not set `render.exceptable` (web today) is matched by the printed element.

  Matching happens once, in `check`, over every adapter's rendered findings. A matched finding is reported as suppressed, with the exception and its evidence: on its `SUPPRESS` line, in `--json` as `suppression.exception`, and never hidden. It keeps its baseline id. When two exceptions cover one finding, the finding names the first, and both count as matched. When a finding is both in the baseline and matched, the exception wins: the finding is suppressed, and `check --update-baseline` removes its entry like a fixed one. A run whose stages include `spec` or `rendered` gives each exception of its selected platforms one status, printed as an `EXCEPT` line and in `--json` `exceptions[]`. A run with neither stage (the edit hook, `--stage source`, a freshness-only run) judges and lists none, and a `--platform` filter lists only that platform's: a run that renders nothing an exception could cover has nothing to say about it. Both fields were added within report version 1, which readers parse loosely, so version 1 still reads.

  | Status | When | Effect |
  |---|---|---|
  | `matched` | it suppressed at least one finding | listed states where it matched nothing are printed beside it, and don't fail |
  | `unmatched` | a **nightly** run rendered every unit it selects (every listed state, each passing or failing, no coverage gap, no platform-wide rendered gap), judged every item it selects, and it matched nothing | a `<platform>/rendered-exception-unmatched` finding |
  | `not-judged` | it matched nothing in a run that did not render all it selects: every `pr` run, a platform-wide gap, a selected unit that errored or didn't run; or a unit that ran left unjudged an item it selects (below); or its platform isn't ready | printed with the reason; never fails |
  | `expired` | its `review-by` date is past | it no longer applies, so its findings fail again; a `<platform>/rendered-exception-expired` finding |
  | `refused` | the platform lets no exception cover its rule | it never applies; a `<platform>/rendered-exception-rule` finding, with the reason |
  | `unverified` | a repo path it gives as evidence is missing, or not a regular file inside the repo | it doesn't apply; a `<platform>/rendered-exception-evidence` finding (a path that can't be read is an `error` unit) |

  Each such finding fails its unit, and the command then exits as for any new finding at the platform's level (§7.1, enforcement levels): 1 at `baseline` and `strict`; reported, exit 0, at `observe`. These standings are judged once per run, in any run whose stages include `spec` or `rendered`, so each finding is reported once and an exception that is expired, refused or unverified never suppresses, whichever stages run.

  A check can run and still not be able to tell for one element: the box that cuts it off may not hold it, axe asks for a person's review, a text is cut by a scrollable edge. The unit passes or fails by the rest, and lists such elements in `--json` as `unjudged`: one entry for each rule and reason, with the elements by the name an exception would use, and `more` when there are others that are not listed. The list is bounded: at most 200 elements and reasons for a rule, 2,000 characters for a name, and 50,000 for all of a unit's; where even the names of the rules have no room, an entry with the rule `*` says `more` of every rule. An exception that selects one of them, or whose rule says `more` there, is `not-judged`, since nothing a team accepted is called stale because the measurement can't tell. For `web/reflow` and `web/text-spacing` a finding names the outermost element that is cut off, so an exception selects an unjudged element by its own path or by that of an element around it; one that the added text spacing moves is listed by where it was and by where it is then. An exception for a container is therefore never called stale while something inside it is unjudged. What a rule exempts for good (an inactive control) counts as judged.

  A step of a check can also be left out: axe where the page gives no timer back, the hover step where no animation frame comes, its time is up, its parking point is covered or an element can't be hovered (issue #318). Such a unit passes or fails for the rest, is marked `partial` in `--json`, and is never stored in the cache, so the next run measures it again. An axe that did not run at 1280 px is always the not-run unit `…#axe`, whatever else the visit found, so the id a team lists as a gap does not move.

  axe waits for such a timer inside every frame it enters too, and has no limit for it. So izzy-ds looks for the frames that give none before it starts axe, and leaves the outermost of them out with axe's documented `exclude` (issue #354). A frame without scripts (`sandbox` without `allow-scripts`) is told at once, by the media query `(scripting: none)` together with the HTML parser, which reads a `<noscript>` as elements only there: a page's own `matchMedia` can say anything. Otherwise a timer that does not come tells it. All frames share one deadline. A frame that could not be read by then is never taken for one that answers: it goes with the frame around it, and where that is the page itself, axe is not started and its unit is not-run. The unit judges the rest of the page, its detail names each frame, and `unjudged` says `more` for every rule of axe that ran, since nobody knows what axe would have named in there. Not judged with the frame are the rules on its own element, such as `frame-title`. A result without a frame that runs no scripts is stored like any other, since the next run would leave the same frame out; one without a frame that only gave no timer or no answer in time is `partial`. At 320 px a fault in a frame, or on its element, is not called absent at 1280 when any frame was left out there: a frame is named by its position, and the page may order its frames in another way.

  Only a nightly run renders every configuration of every component, so **only the nightly tier finds an exception that has gone stale**. A team that never runs nightly is never told, and a `pr` run prints the exception `not-judged` with that reason.

  Limits. An exception covers only rendered-stage findings, never the source or spec stage. It covers only the component or pattern whose spec holds it. A screen in the gallery without a spec therefore has no place for one: give the screen a pattern spec (`specs/patterns/`, named as its gallery entry is), with all a spec asks, its review record included. A web route has no spec, so a finding on a route goes to the baseline, with a reason: `check --accept <id> --reason '<who decided>: <why>'`, when the finding names an element. A crash, a timeout, a missing render or a coverage gap is an `error` or `not-run` unit, not a finding, so no exception reaches it. Each adapter names the rules an exception may cover (`Adapter.renderedExceptionRules`); an adapter that names none allows none. On the web that is axe's audit, `web/axe/<rule>`, and at 320 px `web/axe-320/<rule>` (two rules: an exception for one never covers the other), where `<rule>` is a rule of the axe-core the kit pins (its rule ids ship with the kit, so a run without a browser or an install knows them, and a misspelt id is refused, saying so), `web/reflow`, whose criterion exempts content that needs two dimensions and accepts content shown another way (issue #125), and `web/text-spacing`, whose criterion is met where the page shows the text another way (issue #126): never a screenshot difference, a hard-coded string, motion, impeccable (it has its own reasoned marker) or Storybook's a11y run. On iOS it is Apple's accessibility audit: `ios/a11y-contrast`, `ios/a11y-element-detection`, `ios/a11y-hit-region`, `ios/a11y-sufficient-element-description`, `ios/a11y-dynamic-type`, `ios/a11y-text-clipped` and `ios/a11y-trait` (a misspelt type is refused, saying so): never a snapshot, a target size (`ios/target-size`, which the kit measures) or a font that isn't registered. On Android it is Google's Accessibility Test Framework: `android/a11y.<Check>` for each check of the version the kit pins, and never one of a newer version until it is named in the table (`src/adapters/android/exception-rules.ts`, with the reason for each). `ClickableSpanCheck` is refused, because it does not run on the emulator's Android version. So are a screenshot verdict and a window that could not be read. The kit's own `android/text-contrast` may be excepted too: the measurement can be right and still not decide, on a logo or decoration, or where one weak patch leaves the text readable. A target that a scrollable edge cuts is judged by izzy-ds, by its full size, under the framework's own rule (`TouchTargetSizeCheck`), and an exception covers it as it covers the same target in the middle of the list. At `a11yFailOn: "error"` a warning is no finding, so an exception for a check that only warns is unmatched in a nightly run. A unit fails by its findings alone: a check that didn't run beside a finding is its own `not-run` unit (on the web `…#pseudo-locale` or `…#impeccable`), so suppressing every finding of a unit never hides a check that didn't run. On iOS a unit is an `error`, with its findings, when the runner failed, when its result bundle doesn't prove the run, or when an audit didn't finish: an exception then suppresses the findings, and the unit stays an `error`. On Android it is one when a check could not be done, a window could not be read, the framework did not finish or the capture failed; when the emulator's run failed, its units are errors without findings, as nothing of it is read. None of the `<platform>/rendered-exception-*` findings can be excepted, accepted or kept in the baseline: the baseline file refuses an entry for one.

  The review attestation always covers the spec, even where a `generated` or `translations` glob would leave it out, so adding or changing an exception makes the component's record stale until the reviews run again. `attest` prints each exception with the standing `check` gives it on the record's date (in force, expired, refused, unverified), and refuses to write a record when the spec changes while it runs.
- `error` outcomes are never baselineable.
- When the baseline is empty and every platform is `strict`, the project is fully strict.

### 7.6 Definition of done

A component or screen is done when:

1. `izzy-ds check` passes (no new findings). *Enforced in CI.*
2. Its spec exists and matches (section 6.4), including the tokens the code actually uses. *Enforced in CI.*
3. impeccable `harden` has run (i18n and edge cases), then `audit` (web) or `audit.native` (iOS/Android) with no P0 or P1 findings, then the unslop review, then `polish`, then one last `audit` after polish's edits. The **unslop review** runs the kit's `skills/izzy-ds/unslop.md`. It fixes only what the review found, without redesigning the screen, inside the brand that DESIGN.md describes, and puts anything larger in the report as a suggestion. These are LLM reviews, so CI can't run them. The skill writes a **review attestation** to `.izzy-ds/reviews/<spec>.json`. It records the commands run, the date, the impeccable version, the P0/P1 counts, and a digest of the reviewed context:
   - the component's spec
   - the foundations specs
   - `PRODUCT.md` and `DESIGN.md`
   - its implementation files and their import closure (on iOS and Android in v1, only the component's own file, since import closures aren't resolved there yet)
   - its gallery and fixture files
   - the resolved values of the tokens it references
   - the attestations of its `built-from` children

   Translation files are deliberately left out. Copy changes are covered by the mechanical i18n and copy checks (the pseudo-locale pass, the String Catalog gate, renders in every real locale, and `web/copy-emoji`, `web/copy-exclamation`, `ios/copy-emoji`, `ios/copy-exclamation`, `android/copy-emoji` and `android/copy-exclamation`) and by human PR review. Including them would make every review stale on each copy edit. Draft specs need no attestation.
   - Any later change to that context makes the attestation stale.
   - An attestation is a claim by the agent, not proof the review ran. The accountable step is human. izzy-ds keeps a kit-managed block in `CODEOWNERS`, regenerated by `build` (home) and `sync` (consumer). It covers:
     - `tokens/`, `specs/` and `.izzy-ds/reviews/`
     - `.izzy-ds/baseline.json` and `.izzy-ds/config.json`
     - every implementation path listed in the specs for the platforms that repo builds

     So an implementation change and its attestation need a named reviewer, in homes and consumers alike. The plan tells the team to turn on "Require review from Code Owners" in branch protection; without it, CODEOWNERS only requests a reviewer.
   - *CI requires a fresh attestation for shared components (those with a spec) whose context changed; for screens it's workflow-only.*
4. Screenshots exist for light and dark × LTR and RTL × default and largest text size. *Enforced in CI.*

## 8. Agent workflow

The kit writes a managed block into `AGENTS.md` (read by Codex, Cursor and others) and imports it from `CLAUDE.md` for Claude Code. The block is fenced by markers so the rest of the file stays the team's own.

Session start, in order:

1. Read `PRODUCT.md` and `DESIGN.md`.
2. Read `specs/index.md`, then only the specs the task touches.
3. Use only tokens that exist. If a value is missing, propose a token change in `tokens/` (with the reason) instead of a raw value.

While building:

- impeccable's craft floor applies to every UI edit, and its detector hook reports on web files.
- The izzy-ds hook runs the edit tier (section 7.1) on edited Swift and Kotlin files. It runs only in repos the developer has trusted (section 9.6), uses the project's pinned `izzy-ds` from its lockfile (never `npx …@latest`), and never runs project build code.
- v1 ships that hook for Claude Code and Codex, which both have post-edit hooks. Cursor and other agents rely on the AGENTS.md rules and CI.
- Never edit generated files (`tokens-dist/`, DESIGN.md frontmatter, `.impeccable/design.json`).
- `/impeccable document` edits DESIGN.md prose only.

Before calling anything done: section 7.6, including the unslop review.

The `izzy-ds` skill carries the longer playbooks (init, adopt, new component, token change, migration wave) and calls the CLI for every mechanical step.

## 9. Install and lifecycle

Decided: a **CLI for the repeatable steps and a skill for the decisions**. Entry is either the command or one line pasted into any agent:

> Set up izzy-ds in this project: run `npx --prefix=/ izzy-ds@0.1.0 init` and follow its instructions.

(`--prefix=/`: npm looks for no local project, so the version named is fetched from the registry or npm's cache, never an izzy-ds already in or around the checkout. Every npx fallback the CLI prints has this form, with `--root <the project root>`.)

The README always shows the **exact current version**, never `@latest`, so the prompt someone copies runs the code that was released and reviewed.

An agent is always part of the install, so the CLI takes flags and prints next steps for the agent; it doesn't run its own interview.

**Plan, then apply.** Every command that writes (`init`, `adopt`, `sync`, `update`, `migrate`, `remove`) first produces a plan and changes nothing:

- **The plan** goes to `.izzy-ds/plan.json`, with a readable diff alongside. It lists every file to create or modify, every dependency install (including the exact impeccable install command and the hooks it adds), every agent-config change, and every collision with existing files.
- **Apply** (`izzy-ds apply --plan <digest>`, the form `init` and `sync` print, naming the plan whose diff the user read) runs only after the user approves the plan. The agent shows the diff and asks. An apply given `--plan` applies that plan only: a plan another planning run wrote meanwhile is refused.
- **Collisions** (an existing `AGENTS.md`, `CLAUDE.md`, `.swiftlint.yml`, `detekt.yml` or stylelint/ESLint config) are merged into marked sections or reported as conflicts. They are never overwritten.
- **Safe to interrupt:** apply stages its writes, keeps a journal, rolls back a partial failure, and is idempotent, so re-running it after an interruption finishes the job without duplicating anything. One case is refused instead: when something else (a merge, a checkout) changed `.izzy-ds/manifest.json` since, the apply saves nothing over it, `izzy-ds apply --rollback` keeps the changed manifest and names the copy from before the apply, and the user plans again. `.izzy-ds/journal.json` is never overwritten either once something else changed it: an apply that meets such a journal rolls its own files back and stays pending, and `izzy-ds apply --rollback` finishes from the per-user record, keeps that journal and names it. A journal that still names the stopped apply loses only that mark on a rollback, and a resume adds its own entry to it. A remove deletes the journal, so a stopped one is resumed only over the entries it was planned for, and is undone, never finished, once the journal has no entry of it.
- **Finishing another user's apply:** an interrupted apply is finished only as the uid that began it. When another uid's is pending, izzy-ds prints the command that finishes it as that uid (`sudo -u <name> env XDG_CONFIG_HOME=<folder> env -C / npx --prefix=/ izzy-ds@<version> --root <root> apply --rollback`, or the `sudo` / `setpriv` form). It starts in `/`, so no `node_modules/.bin` of the checkout runs as that uid. `env -C` exists in GNU coreutils (8.28 and later) and in macOS/BSD `env`, but not in busybox, so this way out needs GNU or BSD `env`: Alpine hosts are out of scope for 0.1. Windows gets no sudo way out.

### 9.1 New project — `izzy-ds init`

1. Detect platforms (`package.json`, Xcode project / `Package.swift`, Gradle) and installed agents. Read-only.
2. Plan: impeccable at the version pinned in `compat.json` (`npx impeccable@<x.y.z> install -y --providers=<agents> --scope=project`, the flags verified against impeccable 4.7.0). The pin is the installer's version: it downloads the current skill bundle, which is a different version, so apply records the bundle version it read from the installed skill files, per agent, in `.izzy-ds/manifest.json`, and later checks compare the files on disk with that record, never with the pin, the `izzy-ds` skill from the CLI's own package (so the skill and CLI versions always match), the managed AGENTS.md / CLAUDE.md block, and `izzy-ds` as a pinned dev dependency. Apply after approval.
3. The skill runs impeccable `init` → `PRODUCT.md` (platforms, locales, accessibility level), then sets up the brand: designed with impeccable's new-work flow, or imported from an existing brand file.
4. Plan and apply: `tokens/`, built outputs and DESIGN.md, `specs/foundations/`, lint configs, state galleries, the CI workflow and the CODEOWNERS entry. Every platform starts at `strict`.
5. One component (Button) goes through the full loop on every detected platform to prove the checks run.

### 9.2 Existing project — `izzy-ds adopt`

1. **Scan, read-only.** Writes only `.izzy-ds/adoption-report.md`: platforms; where tokens live today (CSS variables, Tailwind, asset catalog, `colors.xml`, Compose theme); raw values per file; existing PRODUCT.md / DESIGN.md; i18n setup; existing accessibility tests; unsupported styling (section 7.1a). Every platform starts at `observe`.
2. **Import, don't replace.** Existing tokens are converted into DTCG. Raw values are clustered into proposed semantic tokens, shown to the user on a visual page (palette, type ramp, spacing scale) for approval. Output can keep existing variable names via aliases. An existing DESIGN.md is merged, never overwritten.
3. **Baseline** (section 7.5). Each platform moves to `baseline`, and CI fails only on new findings from this point.
4. **Specs for existing components only**, drafted from code and reviewed by the user.
5. **Migrate in waves**: each wave is one PR that replaces raw values with tokens in a set of files and shrinks the baseline. A platform moves to `strict` once its baseline is empty and its galleries exist.

### 9.3 Ownership

| Class | Examples | Who changes it |
|---|---|---|
| Project-owned | `tokens/**`, `specs/**` in a home, `PRODUCT.md`, DESIGN.md prose, `.izzy-ds/config.json`, `.izzy-ds/baseline.json`, app source | The team (and its agents). The kit changes these only through an approved plan, and only for the reasons in the table below. |
| Generated | `tokens-dist/**`, `tokens-dist/registry.json`, DESIGN.md frontmatter, the `.impeccable/design.json` header and `extensions`, `specs/index.md`, and in consumers `.izzy-ds/home/**` | Only `izzy-ds build` (home) or `izzy-ds sync` (consumer). Never edited by hand; CI fails if stale or if digests don't match. The sidecar's `components` and `narrative` are project-owned: impeccable's `document` writes them, `build` preserves them, and freshness ignores them, the same split as DESIGN.md's frontmatter and prose. |
| Kit-managed | lint rule packs, the detekt rules JAR, Swift test-kit package, CI workflow, hook config, skill, the AGENTS.md / CLAUDE.md block, galleries' kit files | `izzy-ds update`. Tracked with checksums in `.izzy-ds/manifest.json`; a locally modified file is shown as a conflict, never overwritten. A recorded file that already holds what the kit would write now is the kit's: the plan records its new checksum and changes no byte of it (issue #207). |

Removing generated files trusts nothing a pull request can edit. `tokens-dist/registry.json` is committed, so a listed file no longer generated is removed only when its real path lies in `tokens-dist/` it carries the kit's marker (the `/* Generated by izzy-ds ` banner) and, where `tokens-dist/artifact.json` recorded a digest for the path, its bytes still hash to that digest, so a hand edit under the banner is kept (the setup plan's build replaces a listed file in `tokens-dist/` only on that digest where one is recorded, the banner counting only for a path with none); any other listed file is reported for a person to delete, never removed, and stays listed under the registry's `orphans` while it exists, so every later build and check reports it again (an `orphans` entry is only ever reported). The web token outputs write no header, so their orphans are always reported. The DESIGN.md mirror is never removed.

**Integration edits** are the small changes the kit makes inside project-owned files to wire itself in: an Xcode package reference, a Gradle `includeBuild`, the gallery's entry line, `devDependencies`, an i18n config entry for the pseudo-locale. Each one is recorded in `.izzy-ds/journal.json` with its exact before/after, so `remove` can undo it.

**What each command may change:**

| Command | Project-owned | Generated | Kit-managed |
|---|---|---|---|
| `build` | — | writes | — |
| `check` | — (`--update-baseline` prunes the baseline only) | reads | reads |
| `init`, `adopt` | creates or integrates, via plan | writes | creates, via plan |
| `sync` | the whole `home` pin `{ref, commit, digest}`, updated atomically with the verified artifact, via plan | writes `.izzy-ds/home/**` | the CODEOWNERS block |
| `update` | dependency manifests and lockfiles (devDependencies, Gradle version catalog entries), to the versions in the new `compat.json`, journaled, via plan | — | updates, via plan |
| `migrate` | upgrades schema-bearing files (specs, config) to a new format version, via plan | rebuilds | — |
| `remove` | undoes journaled integration edits, via plan | detaches (section 9.5) | removes, via plan |
| `doctor` | — | — | — (read-only, always; `--rendered` allows the project's own builds, which write their output: section 9.5) |

### 9.4 Home and consumer repos

Decided: v1 supports both one repo for every platform and separate repos per platform. IZZY's own projects already do both (one repo with an Astro site and an iOS app; separate iOS-only repos).

- A **home** holds `tokens/`, `specs/`, `PRODUCT.md` and `DESIGN.md`, and builds the token outputs for every platform in its config's `outputs` list: its own platforms plus those its consumers need. It checks only the platforms it builds itself. Each release is a git tag (`izzy-ds-home@<semver>`) whose tree contains a **home artifact** under `tokens-dist/`:
  - the canonical token inputs (DTCG files and resolver)
  - the registry and the built outputs for every platform
  - `specs/` and `specs/index.md`
  - `PRODUCT.md`, `DESIGN.md` and the impeccable sidecar
  - `artifact.json`: the kit version, Style Dictionary and generator versions, the source commit, and a SHA-256 for every file

  The artifact holds **data only**: no scripts, hooks, plugin paths or executable config.
- A **consumer** is a platform repo that pins a home version in `.izzy-ds/config.json`: `home: { url, ref, commit, digest }`. Tags can move, so the resolved commit SHA and the artifact digest are what's trusted. `izzy-ds adopt --home <git-url|path>#<ref>` sets it up. `izzy-ds sync`:
  1. fetches that exact commit
  2. verifies every digest
  3. refuses any file outside the artifact's allowed list
  4. writes the artifact to `.izzy-ds/home/`, the generated class
- **What consumers check:**
  - Freshness means verifying digests, not rebuilding. Only the home rebuilds tokens. A consumer's freshness is one unit, `core:freshness:home-artifact`, which verifies the home `izzy-ds sync` mounted against the pinned artifact's digests; a home it can't verify fails it, so a consumer's check doesn't pass.
  - Consumers run spec integrity, source rules and rendered rules for their own platforms.
  - The agent reads `PRODUCT.md`, `DESIGN.md` and specs from `.izzy-ds/home/`.
- **A single repo is both**: home and consumer in one place, with no sync step.
- **Implementation paths** in a spec are keyed by platform. Each repo's `check` verifies only the platforms it builds: the home skips platforms that live elsewhere, and each consumer checks its own.
- **Token changes** flow one way: change in the home → tag → each consumer bumps `ref` with a planned `izzy-ds sync --ref <new>` in a PR, with its own checks. `doctor` reports when a consumer is behind its home.

### 9.5 Other commands

- `izzy-ds sync`: consumers only. Pulls and verifies the pinned home artifact (section 9.4).
- `izzy-ds update`: updates kit-managed files to the installed version and `compat.json`, via a plan.
- `izzy-ds migrate`: upgrades project-owned schema-bearing files (spec frontmatter, config) to a new format version, via a plan. Kept separate from `update`, so kit updates never rewrite the team's files.
- `izzy-ds doctor`: **read-only**. Reports stale outputs, specs pointing at missing tokens or files, version mismatches against `compat.json`, missing hooks or trust, consumers behind their home, unsupported styling, and how ready each platform is to move up a level.
  - Without `--rendered` it starts no build of the project and writes nothing into it, ignored files included. A source check that needs such a build (Android Lint, the iOS String Catalog check) is reported as not verified, with the command that runs it, and counted once, on a `platforms` line the closing line points to; it is never `ok`, and no gap makes its platform ready for the next level. The checks that need no build still run, with their own files in the system temp folder (one that lies inside the project is refused). The promise covers izzy-ds and the tools it starts: `doctor` loads the project's own style configuration and plugins (a Tailwind plugin, for example) to judge the source, and what that code does, a file it writes included, is the project's.
  - On its `platforms` lines it also reports what a platform's own project files lack for the generated code or the checks to work, where the adapter can read that without a build. Android has two such reads. The first is `android:supportsRtl` in the module's manifests: every render matrix has right-to-left configurations, and without the attribute Android mirrors nothing. The second is Material 3 in the module's own dependencies (on `implementation` or `api`, or on a configuration the build file itself writes that one of them extends), which the generated `DsMaterialTheme.kt` imports; it is made only where the kit's plugin is applied, and where that is left open, by a plugin alias izzy-ds cannot resolve or by a call it does not follow, an `info` says so. The files read can't show what a Gradle build resolves, so a problem is only what they decide by themselves: a manifest that says `"false"`, with no merge directive izzy-ds does not model, nothing else read that says otherwise, and no plugin or script it does not know applied by the module or by a project the module is inside (one may name another manifest). All else is an `info` that names what was read and the line to add: a library's manifest may supply the attribute, and a dependency, a plugin or another build file may bring Material 3 in, so that line is never a problem. A platform with a setup problem is not called ready for its next level. The install prints the same messages as next steps and is never refused for them. iOS and web have no such read.
  - `--rendered` allows the project's builds: the rendered stage and those source checks run as in `check`. The builds write their output, and their checks their run folders in the ignored `.izzy-ds/cache/`. `doctor` itself still writes no config, baseline or last report.
- `izzy-ds remove`: via a plan, removes kit-managed files and the managed blocks, and reverses every journaled integration edit (Xcode package reference, Gradle include, gallery entry, dependencies). If a journaled file changed since, it's shown as a conflict instead of being reverted blindly. Generated outputs are **detached**, not deleted: they stay as plain project-owned files, so the app keeps building with its current tokens.
- `izzy-ds trust`: marks this repo as trusted for automatic hooks on this machine (section 9.6).

### 9.6 Security contract

The kit writes code and config into other people's repos and runs commands automatically, so these rules are part of the design, not hardening for later.

**Writing files**

- Every write resolves to a real path inside the repo root. `..`, absolute paths and symlinks pointing outside are rejected; the kit never writes through a symlink.
- Resolver `$ref`s may only point at relative paths inside `tokens/`: no URLs, no absolute paths.
- A home URL must be `https://` git or a local path.
- Token names must match `^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$`, and values must be valid for their DTCG type.
- Every output language has its own escaping (CSS identifiers and strings, Swift and Kotlin identifiers and string literals, XML, YAML, JSON, Markdown). Generated code never pastes raw token or spec text.
- Token, spec and home data can never supply executable config: no hook commands, scripts, plugin paths or tool arguments come from them.
- Threat model: hostile or mistaken repo *content* (committed symlinks, crafted paths and config) is in scope. It is refused before any write or `mkdir`, because the kit checks the deepest existing ancestor first. A concurrent process running as the same user is out of scope, since it already has the user's privileges; Node has no `*at()` or directory-handle APIs, so the pathname re-checks are best effort.
- What that means for `apply`, `sync` and `build`: they are safe against any state of the checkout that is there when the command starts, and against any state a stopped or killed run left behind. A change another process or person makes to the checkout while the command runs (a save, a branch switch, an install, a file or folder swapped in) is outside that guarantee, so don't edit the checkout, switch branches or run an install in it during an apply. izzy-ds adds no lock, retry or extra re-check against such a change.
- What `apply --rollback` counts as the apply's own write after a stop: a file that holds exactly the bytes the plan writes, at a step the apply had marked as being written when it stopped, counts as the apply's own write: `izzy-ds apply --rollback` puts that file back as it was before the apply and names its path, even when a person saved those same bytes there while the apply was stopped. izzy-ds can't tell the two apart, and no order of marker and write removes the doubt (marking after the write would leave the apply's own write behind after a rollback); the bytes stay in the plan and its diff (ruling on Codex pass 5 U1-1, U2-1, U4-1).

**Running commands**

- `check` never installs anything or downloads tools. Tools come from the project's lockfile and pinned dev dependencies, and a missing or mismatched tool is an `error` outcome.
- **Hooks** run only in repos trusted with `izzy-ds trust`. Trust is stored in a per-user file outside the repo and records:
  - the repo path
  - a digest of the izzy-ds config and lint configs
  - the integrity hash of the installed `izzy-ds` package
  - the digests of every executable the hook will run: the SwiftLint binary, the Swift checker binary, detekt-cli and the detekt rules JAR

  The approved digests for those executables come from the published `izzy-ds` package's own manifest, which npm provenance ties to izzy-ds's release workflow. They never come from a file in the user's repo.
  - Before each run the hook re-checks every digest. Any change, including a pull request swapping a JAR or bumping the `izzy-ds` version, suspends the hook until the developer runs `izzy-ds trust` again.
  - Hooks run the edit tier only: SwiftLint with the kit's YAML rules, the Swift checker, and detekt-cli with the rules JAR. Each binary is loaded from the installed `izzy-ds` package, not from the repo's copy.
  - They never start Gradle, Xcode builds, build plugins or package scripts. A malicious pull request therefore can't get code executed on a developer's machine just because an agent edited a file.
  - CI verifies the repo's kit-managed copies against the same published digests.
- impeccable's own hooks are listed in the install plan with their exact commands, so the team approves them knowingly.

**CI workflows the kit generates for user repos**

- PR checks run on `pull_request` (never `pull_request_target`) with `permissions: contents: read`, no secrets and no `id-token`.
- Every third-party action is pinned to a full commit SHA, with `persist-credentials: false` on checkout.
- Simulator and emulator jobs get timeouts.

**The izzy-ds repo's own release**

- A separate `release.yml`, triggered only by tags matching `v*` on protected refs.
- It runs in a GitHub environment `npm-release` with required reviewers, and `id-token: write` is granted only to the publish job.
- Actions are pinned by SHA. npm trusted publishing gives provenance, and the package is set to "require 2FA and disallow tokens".
- PR workflows in the izzy-ds repo are separate files and never have publish permissions.

## 10. The example

Built from **IZZY's own brand and real content**, never invented data.

Source: the IZZY Agency website (Astro, `izzy.agency`), which today has a `tokens.css` with a dark palette (background `#0a0b10`, amber accent `#f5c542`), Space Grotesk and JetBrains Mono, bilingual EN/FR content in `src/content` and `src/i18n`, and 27 uses of physical `margin/padding-left/right` in its stylesheets — a real adoption case for the logical-properties rule.

The example shows:

- `examples/izzy/tokens`: IZZY's brand in DTCG, with two appearances.
  - **Dark** is the site's existing palette, plus one fix. The site's field border `#2e3148` is 1.54:1 against the page, below WCAG 1.4.11's 3:1, so a control-border token `#626a8a` (3.70:1 on the page, 3.52:1 on raised surfaces) is added. `#2e3148` stays the divider colour.
  - **Light** is option "B · Daylight terminal", chosen by IZZY on 2026-10-26:
    - page `#eceef5`, card `#ffffff`, divider `#cfd3e3`
    - text `#101219`, body `#2e3148`, muted `#555c76`, link `#7d5800`
    - primary action `#101219` with an amber `#f5c542` label
    - control border `#7d84a0`, focus `#2e3148`, success `#1d6b3a`, error `#a8261f`
    - Every listed pair passes AA. The light palette exists for the native apps: Apple's HIG asks apps to look good in both appearances and reserves dark-only for rare cases. The izzy.agency website stays dark-only unless IZZY decides otherwise.
- `examples/izzy/web` (**Astro**, matching IZZY's real web stack), `examples/izzy/ios` (SwiftUI) and `examples/izzy/android` (Compose) — the same small set of components (Button, Text field, Card, Navigation, Empty state) and one real screen on each platform, all passing `izzy-ds check`. The kit's own test fixtures cover React/TSX separately, so the web adapter is proven on both.
- The real screen is the **services list** from the site's EN/FR content: IZZY's own words, with no client names. Case studies are not used, because they name third-party clients and their figures.
- **Confirmed by IZZY on 2026-10-28:**
  - The example shows a curated subset of 12 services, not all 16, in site order and keeping the site's own `num` and `slug` (so `service.004.*` stays traceable to `src/content/services/{en,fr}.json`, and the numbering has gaps): 001 `ai-training`, 002 `agent-readiness-audit`, 003 `ai-security`, 004 `automatisation-ia-n8n`, 005 `ai-visibility-audit`, 006 `ai-integration`, 007 `product-engineering`, 008 `rescue-scale`, 009 `product-design`, 012 `fractional-cto`, 014 `branding`, 016 `long-term-support`. Left out: 010 `platform-infra`, 011 `web3`, 013 `due-diligence`, 015 `content-strategy`. Services naming tools IZZY works with (004 n8n, 005 AI Visibility) are in. The restriction is on client names.
  - "Book a Scoping Call" opens the contact page (`/en/contact/`, `/fr/contactez-nous/`), not the booking calendar.
  - One recorded exception (waiver) keeps Space Grotesk as the brand typeface where impeccable flags it as overused. Its reason text is `IZZY (2026-10-28): Space Grotesk is IZZY's brand typeface`.
  - The iOS app uses typography option B: Space Grotesk titles, JetBrains Mono section labels, San Francisco body, rows and buttons. Android keeps the brand fonts through the Material 3 type scale.
- RTL and text expansion are proven with platform pseudo-locales and `dir="rtl"`, since IZZY has no right-to-left content. No fake translations.

Licensing: example **code** is MIT. The IZZY name, logo, brand assets **and the example's copy** are © IZZY Agency, excluded from the MIT grant, and stated as such in the README and in `examples/izzy/BRAND-LICENSE.md`.

After 0.1, as separate work, `izzy-ds adopt` runs on the real izzy.agency site repo as the proof for an existing project. That work happens in PRs on that repo, which has 27 physical `margin/padding-left/right` uses to migrate.

## 11. Repository layout (izzy-ds itself)

One published npm package (`izzy-ds`), with module boundaries as folders, so there's one trusted publisher and one version to pin:

```
izzy-ds/
  src/
    cli/                 npx izzy-ds (TypeScript, Node ≥ 22.20)
    core/                shared types, config, safe file writing, escaping, outcomes, compat
    tokens/              DTCG + resolver → Style Dictionary runs, registry, DESIGN.md projection
    spec/                spec schema, validator, index generator
    check/               orchestrator, dependency graph, cache, baseline
    lifecycle/           plan/apply/journal, init, adopt, sync, update, migrate, doctor, remove, trust, home artifact
    adapters/web|ios|android/   the TypeScript side of each platform adapter
  native/
    ios/                 Swift checker (swift-syntax) + IzzyDSTestKit Swift package
    android/             detekt rules (built to a JAR) + Compose test kit
  skills/izzy-ds/        SKILL.md + playbooks (init, adopt, component, token change, wave)
  plugins/izzy-ds/       Claude Code plugin: manifest, per-edit hook, a script-made copy of skills/izzy-ds/
  templates/             AGENTS.md block, CI workflows, spec templates, foundations
  examples/izzy/         section 10
  docs/                  this design, guides
  compat.json · LICENSE (MIT) · CREDITS.md · NOTICE (if any Apache-2.0 text is ever included)
```

## 12. Distribution and release

- **npm**: package `izzy-ds`; `npx izzy-ds …`. First version published by hand; afterwards only from GitHub Actions via trusted publishing (OIDC, npm ≥ 11.5.1, Node ≥ 22.14.0), with provenance, and the package set to "require 2FA and disallow tokens".
- **Skill**: `skills/izzy-ds/SKILL.md` (frontmatter `name`, `description`) ships inside the npm package, and `init` installs that copy, so the skill always matches the CLI version. The same folder is also found by `npx skills add IZZY-Agency/izzy-ds` (vercel-labs/skills, Node ≥ 22.20) for Claude Code, Codex, Cursor and the other agents it supports. That route is documented as a convenience: it tracks the repo, not a pinned release.
- **Claude Code plugin**: optional extra route. The repo hosts `.claude-plugin/marketplace.json`, whose `izzy-ds` entry points at `./plugins/izzy-ds`. That folder holds only what the plugin bundles, the skill and the native per-edit hook, so the example's brand assets and fonts never ship in it. Its skill is a copy of `skills/izzy-ds/` made by a script, and a hygiene test fails when the two differ. `skills/izzy-ds/` stays the one source, read by npm and `npx skills add`. There is no symlink, because Claude Code skips links that leave the plugin folder when it installs from a local path. The plugin declares impeccable's own plugin as a dependency (`{ "name": "impeccable", "marketplace": "impeccable" }`, with `allowCrossMarketplaceDependenciesOn: ["impeccable"]` in our marketplace), so impeccable is installed from its source, never copied. `claude plugin validate --strict` runs in CI.
- **Native adapters**: delivered by the CLI as kit-managed files, tracked by checksum, so v1 needs no Swift Package Index, Maven Central namespace or signing pipeline:
  - iOS: the Swift checker as a **prebuilt macOS binary** (arm64 and x86_64), built and digested in izzy-ds's own CI and run from the installed npm package; SwiftLint config with the custom rules; and the test helpers (44 pt check, audit issue recorder, snapshot matrix, gallery) as a local Swift package under `.izzy-ds/ios/`.
  - Android: the detekt rule set as a **prebuilt JAR**, built and checksummed in izzy-ds's own CI and shipped inside the npm package. The edit-tier hook uses it with detekt-cli, and Gradle loads the same file as a `detektPlugins` dependency, so the edit tier never compiles anything. The Compose test helpers ship as a Gradle included build under `.izzy-ds/android/`, used only by CI and local test runs.
  - Publishing them as packages is a later step if teams ask for it.
- **Compatibility manifest**: each izzy-ds release ships `compat.json` with the exact tested versions of impeccable, Style Dictionary, `@google/design.md`, stylelint and its plugins, ESLint plugins, SwiftLint, detekt and Roborazzi. `init` and `update` install those versions, and `check` and `doctor` report any mismatch as an `error`. For impeccable the compared value is the recorded bundle, not the pin (§9.1 step 2): `init` (its wire plan) reports it today, and `doctor` will; `check` does not. Drift from the record is an `error` naming both versions (a plan note starting `error: `, printed as an error line), and an unrecorded install is a note; a SKILL.md with no readable version counts as unrecorded with no record and as drift with one. Each names the repair, `<cli> init [--package-dir <dir>] --agents <agent>`. Upgrading anything is an explicit, reviewable `update` plan. The Claude Code plugin pins impeccable where the plugin system allows; otherwise `doctor` reports the mismatch.
- **Versioning**: semver for the kit. The spec format and token-build output carry their own schema versions (`spec: izzy-ds/component@1`). `migrate` upgrades them; `doctor` reports when it's needed.

### 12.1 Release order

Decided: every stream is built in parallel, and releases land in this order. No date has been set.

| Release | Contents |
|---|---|
| 0.1 | Core: tokens build (resolver, registry, expected-output and contrast tests, DESIGN.md projection), spec format and validator, `check` (outcomes, levels, tiers, dependency expansion), the one baseline, plan/apply with journal, `init`/`adopt`/`sync`/`update`/`migrate`/`doctor`/`remove`/`trust`, home/consumer artifact, `compat.json`, the security contract, impeccable wiring, the skill and the AGENTS.md block. Plus the web adapter, passing on the Astro example |
| 0.2 | iOS adapter, passing on the SwiftUI example |
| 0.3 | Android adapter, passing on the Compose example (includes the pseudo-locale-under-Robolectric spike) |
| 1.0 | All three examples pass; the format versions are frozen at `@1` |

Decided by IZZY: the repo stays private until IZZY has reviewed everything. Only IZZY switches it to public.

## 13. Licensing and credits

- izzy-ds's code is MIT. It depends on, and never copies, Apache-2.0 projects (impeccable, Style Dictionary, Google's DESIGN.md tooling). Installing them as dependencies carries no Apache obligations; if any of their files or text is ever bundled, that part ships with the Apache-2.0 licence, a statement of changes, and their NOTICE text (Style Dictionary has one; impeccable's `NOTICE.md` credits ehmo's MIT `platform-design-skills` for its iOS/Android references).
- `skills/izzy-ds/unslop.md` adapts unslop by Damir Sokolovsky. It ships under CC BY 4.0, not MIT, with the credit, the links and a statement of changes at its top. It's the only third-party text the kit includes.
- Licences, as `CREDITS.md` lists them:
  - The **npm package** is `MIT AND CC-BY-4.0`. It contains only `dist`, `skills`, `templates`, `native-dist` and `compat.json`, and `skills/izzy-ds/unslop.md` is its one CC BY 4.0 file. `package.json` and the Claude Code plugin's `plugin.json` carry that SPDX expression. The skill's frontmatter is exactly `license: MIT AND CC-BY-4.0`, and the closing credits line of `SKILL.md` names `unslop.md` as CC BY 4.0, with the credit, because `CREDITS.md` isn't copied into projects.
  - The **repository** is MIT, except `skills/izzy-ds/unslop.md` (CC BY 4.0), the example's IZZY brand assets and copy (© IZZY Agency, outside MIT, sections 10 and 14), and the example's fonts (SIL Open Font License 1.1).
- Implementing the DESIGN.md format copies no files. Spec text, examples and schema files from that repo are never copied.
- The W3C Community Final Specification Agreement asks implementers to credit the spec by name and version: "Design Tokens Format Module 2025.10" and "Design Tokens Resolver Module 2025.10".
- Third-party names are used only to describe compatibility, never to suggest endorsement (Apache-2.0 §6 grants no trademark rights).
- `CREDITS.md` and the README credit, with links and licences:
  - Hardik Pandya — *Expose your design system to LLMs* — the method this kit generalises.
  - Paul Bakaus — impeccable — design judgement, quality floor, detector, reviews (and, through it, ehmo's `platform-design-skills`).
  - Google Labs — DESIGN.md format and CLI.
  - W3C Design Tokens Community Group — Design Tokens Format Module 2025.10 and Resolver Module 2025.10.
  - Style Dictionary contributors — token compilation.
  - Damir Sokolovsky — unslop — the AI-tell checklist adapted in `skills/izzy-ds/unslop.md` (CC BY 4.0).
  - Prior art: Buoy, VoltAgent/awesome-design-md, Open Design.
- Legal confirmation that reusing DESIGN.md's section names and schema shape needs no notice is a question for counsel before v1; the research found no clause requiring one.

## 14. Decisions

Made by IZZY:

- Option "DTCG is the source of truth; DESIGN.md generated".
- Public MIT repo under `IZZY-Agency` (code MIT; the exceptions are in section 13), with full credits.
- A kit people apply to their own design system, with one example on three platforms.
- Accessibility and i18n are required, not optional.
- Install: a CLI for repeatable steps plus a skill for decisions, for new and existing projects.
- Name `izzy-ds`.
- The example uses IZZY's own brand and real content; brand assets outside MIT.
- One repo or separate repos per platform are both supported (home and consumers, section 9.4).
- Release order 0.1 web + core → 0.2 iOS → 0.3 Android → 1.0, built in parallel; no date.
- The example content is IZZY's own (services list), with no client names; the copy is © IZZY and outside MIT.
- The web example is Astro; React is covered by the kit's own tests.
- `adopt` runs on the izzy.agency site after 0.1, as separate work.
- unslop is adopted as checks plus a review step (2026-11-01).

Calls made by Claude (open to change):

- WCAG 2.2 AA as the default level.
- Baseline that only shrinks, fingerprinted by snippet hash.
- Brands as a Resolver modifier; components never change per brand.
- `check` stages and the definition of done in 7.6.
- TypeScript CLI; Node ≥ 22.20 (the floor of vercel-labs/skills, above npm trusted publishing's 22.14).
- Example scope: five components and one real screen per platform.
- Supported agents for v1: Claude Code, Codex, Cursor.
- An izzy-ds per-edit hook for Swift and Kotlin, matching impeccable's for web, for Claude Code and Codex in v1.
- Native adapters ship as kit-managed source (local Swift package, Gradle included build), not published packages.
- State galleries per platform (section 6.3), proposed as diffs; stage 4 reports "not run" without one.
- Fixtures never invent content: pseudo-locales from real strings; edge-case inputs only in test code.
- Hard-coded strings on web are caught by a pseudo-locale render pass, so any web framework is covered; source linters are an extra.
- impeccable reviews, and alongside them the kit's own unslop review, are recorded as attestations over the full reviewed context; CI requires a fresh one for shared components; CODEOWNERS plus branch protection is the accountable step.

Calls made after the Codex review (2026-10-26):

- A closed token registry; raw values in locally declared variables fail.
- A fixed brand → appearance → brand-appearance composition, with expected-output and contrast tests for every permutation.
- DESIGN.md is a defined, lossy projection, and the round trip compares against the projection only.
- `check` outcomes `pass` / `fail` / `error` / `not-run`; per-platform levels `observe` / `baseline` / `strict`; edit, PR and nightly tiers; CI scope expanded through dependencies, never by `--changed`.
- One baseline authority; tools run unsuppressed; occurrence-aware and configuration-aware identities; pruning only for scopes that ran.
- iOS colours reference Asset Catalog colour sets by name.
- The String Catalog gate compares a temp sync against the committed catalog.
- The 44 pt check applies to actionable elements only.
- Every writing command is plan → approve → apply, journaled and idempotent; `doctor` is read-only; `migrate` is separate from `update`; `remove` reverses integration edits and detaches generated outputs.
- Consumers sync a data-only home artifact pinned by commit and digest.
- `compat.json` pins every tool; install prompts use exact versions.
- The security contract in section 9.6, including trusted-repo hooks that never run project build code, and a prebuilt detekt rules JAR.

Calls made after the second Codex review (2026-10-26):

- Hook trust covers the executables too (CLI package integrity, Swift checker binary, detekt JAR). The approved digests come from the published package, and the hook re-checks them before every run.
- The closed token set is enforced on native by syntax-tree rules: an izzy-ds Swift checker (swift-syntax, prebuilt) and custom detekt rules. Use and declaration rules, generated files exempt only, no theme-module exemption.
- A kit-managed CODEOWNERS block covers reviews, baseline, config and every spec'd implementation path.
- One dependency graph drives both check selection and caching. Swift and Kotlin treat any UI change as affecting the whole platform until import closures are resolved.
- Spec `tokens:` is a per-platform allowlist, validated locally in each repo.
- `update` may change dependency manifests and lockfiles via a journaled plan; `sync` updates the whole home pin atomically.
- Review attestations also cover the spec, foundations, `PRODUCT.md`, `DESIGN.md` and the galleries.
- DESIGN.md name collisions fail the build, and the name map goes to the sidecar.
- One npm package with folder modules instead of several packages (section 11).

## 15. Left to the builder

- Exact rule IDs and configuration of each linter (within the verified tools in section 7).
- Spec frontmatter schema details beyond what section 6.2 shows.
- Report formatting.
- Which screenshot tool each platform adapter uses, among the verified options.

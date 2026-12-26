# The unslop review

Adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), commit a6f121e: the checklist in its `SKILL.md` and the signs in its `references/signs.md`. unslop is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This file is licensed CC BY 4.0, not MIT. Keep this credit in every copy. The rest of izzy-ds is MIT.

Changes:
- Values come from the project's tokens and DESIGN.md, never from unslop's `tokens.md`.
- Fixes only what the review found, without redesigning the screen: no new direction, palette, typeface, generated image or story video.
- Signs that izzy-ds or impeccable already check are listed as "checked by" instead of being reviewed.
- Wording adapted.

## When

Run this review after impeccable's `harden`, once `audit` (`audit.native` on iOS and Android) has no P0 or P1 findings. Run `polish` after it. It is one step of the definition of done.

- Look at the rendered screen, light and dark, not only at its code.
- Fix only what the review finds, without redesigning the screen, inside the brand that DESIGN.md describes. A choice DESIGN.md makes on purpose is the brand, not a sign.
- Every value in a fix is a token. If no token fits, propose a token change with its reason instead of a raw value.
- Larger ideas, such as a new layout, a new visual or a brand change, go in the report as suggestions.
- A screen with no slop is reported as such and left alone.

## Checked by the kit

`izzy-ds check` and impeccable's detector already catch these signs. Don't review them again: fix what they report. Some impeccable rules are advisories, which impeccable lists but `izzy-ds check` doesn't fail on. Fix those too. Where a line names the files a check reads, review the sign by hand everywhere else: W2's rendered pass reads every page. These checks read web code, on iOS the copy of String Catalogs and on Android the copy of string resources, so on iOS and Android review the other signs as well.

- **Surfaces and colour:** colours outside the tokens (`web/registry-only`; on Tailwind projects also `web/tailwind-off-scale` and `web/tailwind-utility-value`), purple and violet AI palettes (`impeccable:ai-color-palette`, HTML pages and Tailwind gradient classes only), gradient text (`impeccable:gradient-text`, stylesheets, style blocks, HTML pages, Tailwind classes and inline styles outside JSX), coloured glows (`impeccable:dark-glow`, the inline styles and style blocks of HTML pages only).
- **Type:** font sizes, weights, line heights and letter spacing outside the tokens (`web/registry-only`; on Tailwind projects also `web/tailwind-off-scale` and `web/tailwind-utility-value`), an overused default typeface (`impeccable:overused-font`, stylesheets, style blocks, HTML pages and inline styles outside JSX; not Tailwind classes).
- **Icons:** emoji used as icons or decoration in UI text (`web/copy-emoji`, in JSON catalogs only: review hard-coded strings and other catalog formats (`.po`) by hand until W2's pseudo-locale pass).
- **Spacing:** values outside the spacing tokens (`web/registry-only`; on Tailwind projects also `web/tailwind-off-scale` and `web/tailwind-utility-value`), Tailwind arbitrary values such as `mt-[13px]` (`web/tailwind-arbitrary-value`).
- **Copy:** emoji (`web/copy-emoji`) and exclamation marks, `!!` included (`web/copy-exclamation`), both in JSON catalogs only: review hard-coded strings and other catalog formats (`.po`) by hand until W2's pseudo-locale pass. A finding names its string by JSON Pointer; one longer than 200 characters is shown by its first and last segments (`/a/…/m`) and told apart by a hash of the whole pointer. On iOS, the same two in String Catalogs (`ios/copy-emoji`, `ios/copy-exclamation`), named by key and locale: review strings written in Swift by hand. On Android, the same two in string resources (`android/copy-emoji`, `android/copy-exclamation`), named by resource name and locale: review strings written in Kotlin by hand. Hype words (`impeccable:marketing-buzzword`, HTML pages only).
- **Components:** cards inside cards (`impeccable:nested-cards`, HTML pages only), radii and shadows outside the tokens (`web/registry-only`; on Tailwind projects also `web/tailwind-off-scale` and `web/tailwind-utility-value`).
- **Landing pages:** a hype-word headline (`impeccable:marketing-buzzword`, HTML pages only), a gradient on the headline (`impeccable:gradient-text`, stylesheets, style blocks, HTML pages, Tailwind classes and inline styles outside JSX), grid lines drawn behind the hero (`impeccable:codex-grid-background`, stylesheets, style blocks, HTML pages and inline styles outside JSX; not Tailwind classes).
- **Motion:** a transition of `all`, whether written, implied by a shorthand that names no property, or the `transition-all` class (`web/transition-all`); animated width, height, insets, margins, padding or font size (`web/animated-layout-property`); a scale-up on hover (`web/hover-scale`). At source, these three report only what one place proves: one CSS, SCSS or Less block, as written; all of one element's literal Tailwind classes; one element's static inline style. A block or element is judged as written: another rule, or a Vue parent's fallthrough class or style on a component's root element, may override it, and the finding stands. They read valid CSS: a malformed declaration value, at-rule prelude, descriptor or block structure is one a browser drops, so a finding on it may not apply, and stylelint's own validity rules report it (`declaration-property-value-no-unknown`, `at-rule-prelude-no-invalid`, `at-rule-descriptor-value-no-unknown`, `at-rule-descriptor-no-unknown`, `at-rule-no-unknown`, `selector-no-invalid`, `no-invalid-position-declaration`, `syntax-string-no-invalid` and `media-query-no-invalid`, which stylelint ships and the kit's config doesn't enable). The readers that real code needs stay: the strict selector subset, unknown at-rules and `@starting-style`, keyframe selectors, `var()` names, `@property` registrations. A `var()`, a preprocessor variable or a run-time value in the duration slot counts as a non-zero duration; one elsewhere, a math function without one (`calc(0s)`), an `inherit` or `revert-layer` duration and a missing duration (longhands that set none) decide nothing. In a transition list each property is judged by its last occurrence, a later shorthand (`margin`) included, side by side in every writing mode: a later logical property that may be the same edge (`margin-inline-start` after `margin-left`) skips it, and one that leaves other sides moving (`padding 1s, padding-inline-start 0s`) doesn't. A custom property a class in the list sets, a Tailwind slot or any other (`[--my-dur:0s]`), is filled in where the transition reads it, keeping its own tokens (`var(--n)s` with `--n: 1` is no time, so it's skipped; whitespace beside it is harmless); one set to `initial` (read as CSS reads a keyword: `\69nitial` and `INITIAL` are `initial`), or to `unset` when it's registered and doesn't inherit, takes its `initial-value`, or its `var()`'s fallback when it has none, and one set to `inherit`, `revert` or another `unset` is skipped. A slot whose value names itself through any `var()`, a fallback's included, is on a cycle, so it's skipped too. A declaration holding a malformed `var()` (`var(--x foo)`, `var(1)`, one in a fallback included) is invalid, so it decides nothing. One the list doesn't set is read as CSS defines it: a property the build registers with a valid top-level `@property` of the universal syntax `"*"` and `inherits: false` (its descriptors read as CSS reads them: `"\2a"` is `"*"`, `f\61lse` is `false`, `inherits: false x` makes the rule invalid) (Tailwind's own slots are read whatever classes the build holds) holds its `initial-value`, or takes its `var()`'s fallback; a typed registration, or one nested in `@supports`, `@media` or `@layer`, decides nothing, so the transition is skipped; so under a theme that resets Tailwind's default duration (the kit's) a bare `transition-all` animates nothing and gives no finding (`transition-all duration-300` gives one); an unregistered or inheriting one counts as non-zero. A hover is a `:hover` in the block's own selector, or a hover variant (`hover`, `group-hover`, `peer-hover`, `[&:hover]`) beside only condition variants (breakpoints, `dark`, `motion-safe`, `pointer-fine`, `supports-*` and the like; only Tailwind's default breakpoint names, since a theme's own can't be read); a project that redefines a built-in variant is out of scope. Any other variant (custom, package, `focus`, `not-hover`, a child or pseudo-element one, `[&:before]` included), and any negated hover (`:not(:hover)`, `[&:not(:hover)]`), means the class or block isn't judged at all; so does another class touching scale under any variant but those conditions, for a hover scale. They skip anything that needs a second place: a class or style under a condition, from a spread or touching a run-time part, a shared style object, a component's classes or style, a repeated `class` or `style` attribute, a repo `@utility` used as a class, an `@apply` beside hand-written transition, scale, transform or `all` declarations, any block child that may add to it (an `@include`, a Less mixin call, SCSS control flow, a nested `@import`, a nested or interpolated property), a block whose emission or placement another place decides (an `@include` content block, SCSS `@if`, `@else`, `@each`, `@for` and `@while`, a Less detached ruleset or guarded mixin body; a `@mixin` definition is still judged), a rule inside an at-rule a browser drops or never applies it in (any but `@media`, `@supports`, `@container`, a block `@layer`, `@scope` and `@keyframes`, a Tailwind source's or a preprocessor's own, each matched by its exact name as its compiler matches it, so `@AT-ROOT` and `@UTILITY` are unknown, and so is an escaped at-keyword in Less, which mangles it; a Less mixin call or detached ruleset is read by its own flag, whatever its name (`.media();`, `@media: { … }`); SCSS's `@at-root` is read as Sass resolves it, its `&` standing for the parent's whole selector, hover and negation included: `@foo`, a vendor's, `@starting-style`, `@font-face`), a class site from a helper joined to a neighbour with no space between, called, called optionally or tagged (`"x" + cn("p-[13px]")` is `xp-[13px]`; so are `cn?.(…)` and `` tw`…` ``), an interpolated selector, a selector outside a strict Selectors Level 4 subset, read on CSS tokens (a block's or an arbitrary variant's: a pseudo-class or pseudo-element every browser doesn't know, its name compared ASCII case-insensitively (a Kelvin sign is no `k`), a vendor's or a framework's such as `:-webkit-autofill` or `:global()`, a string outside an attribute selector, a named namespace prefix, `:lang()` with more than one identifier, an `s` flag, a comment that splits a token, a stray `.` or combinator, and in plain CSS a name right after `&`, which SCSS and Less read as a suffix; a browser drops its rule; a rule in `@keyframes` is read by the keyframe selector grammar: `from`, `to`, a percentage from 0% to 100%, or a timeline range name and any percentage, `entry 150%`; an `@scope` whose prelude a browser drops, `to junk` or a limit outside the subset, leaves every rule in it unjudged), a Tailwind slot chain past 32 steps, a class list whose transitions use more than 32 variant sets, and a stylesheet `izzy-ds check` doesn't scan; a file nested more than 2,000 deep (elements and brackets, as an Astro file's compiler or oxc reads it; more than 2,000 unclosed `<li>` or `<p>` in an Astro file count, and a capitalised `<BR>` or `<SCRIPT>`, which Astro reads as a component, nests) is an error unit, never parsed; compiled SCSS and Less aren't read for motion. W2's rendered pass reads what the browser computes, so it reports those too: all three rules, on every page. Until W2 runs, review that motion by hand, and motion that a JavaScript animation library drives (framer-motion's `whileHover` and `animate`, GSAP) always. Also bouncy easing (`impeccable:bounce-easing`, stylesheets, style blocks, inline styles, and Tailwind classes in JSX, Vue, Svelte and Astro); durations and easings outside the tokens (`web/registry-only`); a looping animation on something that isn't live (`web/looping-animation`, rendered, W2).

## Review

The other signs need judgement. Go through every group. Each line is a sign, then its fix, and every value in the fix comes from a token or a DESIGN.md rule.

### Surfaces

- Blobs, orbs or colour washes behind content: remove them. The background is the plain surface token.
- Neon or bright borders: the quiet border token.
- Text in many close tints of one hue: the text roles the colour tokens define, usually primary, secondary and muted.
- Everything highlighted, so nothing leads: neutral tokens for the chrome, and the accent token on the one thing that matters, such as the primary action, the selection or the key figure.
- Glass cards, with a blur, a white inner highlight and a coloured shadow: a plain raised surface token with the border token.

### Type, when DESIGN.md doesn't choose it

A brand may choose heavy headings or uppercase labels on purpose. Review these only where DESIGN.md is silent.

- Headings at weight 800 or 900: a lighter weight token. Size and colour carry the hierarchy.
- Uppercase labels with wide tracking (`RECENT ORDERS`): sentence case (`Recent orders`) with the default tracking token.
- Italic for emphasis: a colour or weight token instead.
- Negative tracking on small text: zero, or the tracking token for small text. Tight tracking suits large display text only.
- Numbers in mixed formats (`$1,200` next to `$3,450.75`): one format, from the locale's number formatter, with tabular figures (`font-variant-numeric: tabular-nums`).

### Icons

- Icons in mixed sizes, strokes or colours: one icon set from the project, at one size and one stroke, in the colour of their text role.
- Icons off their column: the same icon box width in every row, and one gap token between icon and label.
- A sparkle for anything AI: remove it, or use a plain icon where it explains something.

### Spacing rhythm

The kit checks each value. Review how the values work together.

- Rows of one list with different heights or gaps: one height and one gap token for all of them.
- Groups that sit closer to their neighbours than to their own items: a smaller spacing token inside a group, a larger one between groups.
- Sibling cards with different padding: one padding token.
- A large gap above a section and a cramped one below it: balance them with spacing tokens.

### Copy

Fix copy where it lives: in the source locale's catalog, flagging the other locales for translation, or in the component for a hard-coded string, which belongs in the catalog.

- A greeting headline (`Hi Sam, good to see you`): a title that names the page or the period (`Orders`).
- A change with no reference (`+8%`): say what it compares to (`+8% vs last week`).
- A wordy placeholder (`Type here to search everything...`): one or two words (`Search`).
- A trailing period on a label, button, heading or caption: remove it. Paragraphs keep theirs.
- A claim no one can check (`Trusted by thousands of teams`, `5x faster`): ask the team whether it is true and has a source. Make a true one specific and quiet, and remove the rest. List each one in the report.
- Data that looks fake (`$99,999`, `[X]`): real data, or the component's fixtures. Never invent figures.

### Components

- Glowing pills for counts, plans or status: quiet text, often muted. A keyboard shortcut becomes a small keycap.
- Badges such as `PRO`, `New` or `Beta` everywhere: remove them. Keep one, as quiet text, only where the product needs it.
- Every element a full pill: radius tokens by size. An inner radius is the outer radius minus the padding between them, rounded to the nearest radius token.
- Charts that compete: one main chart, clearly the largest. Other data is smaller and different in kind, such as a ranked list or a short table.
- A chart in many hues, or in many shades of the accent: the accent token on the one series that matters, neutral steps for the rest, a muted grid and muted labels.
- Stat cards filled with sparklines, mini bars or icons: a label, the figure and its change.
- A row of equal cards with the same content: suggest varied widths in the report, such as compact stats above one wide chart.
- A gradient or glossy logo: the brand's mark as DESIGN.md gives it. If the brand's own mark is the problem, suggest a change in the report and never redraw it.

### Landing pages

- A pill badge above the headline (`New: version 3`): remove it, or make it a quiet text link when the news is real.
- A headline that would fit any product: say what this product does and for whom, with facts already on the page.
- Everything stacked and centred: suggest an asymmetric split, or text over a large product view, in the report.
- More than one primary and one secondary action, or chips and avatars under the buttons: one primary action and at most one secondary. Move the rest out of the hero.
- Parallax, or elements that float on scroll: a static layout.
- Feature cards that each have an emoji, a bold title and a vague line: concrete copy, with the project's line icons or none.

### Visuals

Never generate an image in this review. Suggest one in the report instead.

- Filler 3D, such as glossy blobs, orbs, chrome shapes or a nebula: remove it. Suggest the product itself, or one concrete image of what it does.
- AI cliches, such as robots, glowing brains, circuit lines or holograms: remove them, or show what the AI actually produces.
- Text baked into an image: real text on the page. Text in an image can't be translated.
- A visual on every section: keep the one that carries the page, usually the hero's, and drop the decorative rest.

### Motion

- Everything flying in on load: at most one entrance, a short fade and rise of the main content, with the motion tokens.

### Template check

- Swap another product's name in. Would the screen still fit? Judge it against PRODUCT.md and DESIGN.md. If it would, rewrite the copy with this product's own nouns and facts, and put anything larger in the report as a suggestion.

## Report

In the PR description, list:
- each sign found, and where it lives;
- what changed for each one;
- the claims you asked about, and the answers;
- the suggestions you didn't apply.

A screen with no slop gets one line that says so.

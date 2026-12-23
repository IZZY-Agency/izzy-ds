---
spec: izzy-ds/component@1
name: Navigation
status: stable
platforms: [web, ios, android]
built-from: []
tokens:
  web: [border.width.default, color.action.primary, color.border.divider, color.focus.ring, color.surface.page, color.text.link, color.text.muted, color.text.on-action, focus.ring.offset, focus.ring.width, letter-spacing.nav, motion.duration.color, motion.easing.standard, size.nav.height, size.target.web, space.inline.lg, space.inline.md, space.inline.sm, space.page.gutter, space.stack.xs, typography.label]
  ios: [color.surface.page, color.text.link]
  android: [border.width.default, color.border.control, color.border.divider, color.focus.ring, color.surface.page, color.text.default, color.text.link, color.text.muted, focus.ring.offset, focus.ring.width, letter-spacing.nav, radius.control, size.target.android, space.inline.md, space.inline.xs, space.page.gutter, space.stack.xs, typography.label, typography.title]
states: [default, focus]
a11y:
  role: navigation
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/Navigation.astro
  ios: ios/IzzyExample/Components/DSNavigation.swift
  android: android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsTopBar.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark]
---

## Purpose

The site header: the logo, the main links, the language switch and the contact link. It is built from izzy.agency's Nav.astro and LangSwitcher.astro (src/styles/nav.css at b078e5c). The example has only its services page, so the other links go to the same pages on izzy.agency, with the site's localized slugs (src/i18n/slugs.ts).

## Anatomy

A `<header>` at least `size.nav.height` tall, `space.page.gutter` on each inline side, a `border.width.default` bottom border of `color.border.divider` on `color.surface.page`:

- the logo link: the site's Logo.svg as an `<img alt="">`, its link named by `nav.logoLabel`;
- a `<nav>` named by `nav.mainNavLabel`, holding a list of the five main links (`nav.capabilities`, `nav.caseStudies`, `nav.products`, `nav.blog`, `nav.about`), a list of the two language links (EN, FR) and the contact link (`nav.contact`).

Links are `typography.label` at normal weight with `letter-spacing.nav` in `color.text.muted`, `space.inline.lg` apart (the language links `space.inline.sm`); when they wrap onto more rows, the rows are `space.stack.xs` apart and the header keeps `space.stack.xs` above and below. The contact link is `color.text.on-action` on `color.action.primary` with `space.inline.sm` padding.

## Variants and states

- `default`: as in Anatomy. The current page's link and the current language are `color.text.link` and underlined, and carry `aria-current`.
- `focus`: the focus ring, `focus.ring.width` of `color.focus.ring` at `focus.ring.offset`, on the focused link; the gallery forces it on the logo link with `data-state="focus"`, which mirrors `:focus-visible`.

A hovered link turns `color.text.link` and underlined, over `motion.duration.color` with `motion.easing.standard`; with Reduce Motion it is instant.

## Accessibility

Role `navigation`, named "Main navigation" / "Navigation principale". The logo image is decorative (`alt=""`); its link is named by `nav.logoLabel`. Each language link is named by its visible code, EN or FR (WCAG 2.5.3, label in name; izzy.agency's `aria-label="Switch to English"` hides the code, which axe reports as `label-content-name-mismatch`), and described by the site's text, "Switch to English" / "Passer en anglais", through `aria-describedby`; the current one has `aria-current="true"`; the current page's link has `aria-current="page"`. Every link takes focus in document order and is at least 24px in each direction (`a11y.min-target`, `size.target.web`). The logo keeps the site's colours, #dddacf and #f5c542, in both appearances: a logotype is exempt from WCAG 1.4.3 and 1.4.11.

iOS: the bar is the system's and takes its accessibility from it: the title is read as a header, the contact link is the system's `Link`, announced as a link and named by its text, and `nav.mainNavLabel` is not used, since the bar holds no main links. The bar is the system's, so izzy-ds reports none of the three (44 pt, text size, contrast) for items inside a navigation bar, toolbar or tab bar; what is lost: a team's own colours on a bar item are not contrast-checked in the rendered stage, and that includes the contact link's tint. Every other audit still judges the bar's items.

On Android, the title is a heading. Each language segment is named by its code, EN or FR (WCAG 2.5.3), and carries the site's "Switch to English" / "Passer en anglais" as its click label, so TalkBack says "double tap to Switch to English". Each segment is at least `size.target.android` in each direction. A focused segment shows the focus ring alone: Material's tint and ripple are off, as on the Button.

## Internationalisation

Every label comes from `src/i18n/{locale}.json`. EN and FR are language codes, not copy: each carries `translate="no"`, its own `lang` and `hreflang`. The header wraps onto more lines when the labels grow (French and the pseudo-locale), rather than clipping or scrolling. In right-to-left the logo moves to the right edge and the links follow; nothing flips, since there is no icon.

iOS: the title comes from the String Catalog, and the app follows the system's language setting, so there is no language switch. In right-to-left the system moves the large title to the right edge and the contact link to the left. The system keeps the large title on one line and truncates one that is wider than the screen, so keep titles short in every locale. The contact link's text comes from the catalog too, and the system caps the text size of a bar's items.

## Platform mapping

Web: a `<header>` with a `<nav>` landmark and lists of native `<a>` links.

iOS: the system's `NavigationStack` with a large title on `color.surface.page`, tinted `color.text.link`. The title is in the system's font and label colour and collapses into the bar when the screen scrolls; the screen fills the space under it. The bar shows no logo, main links or language switch; it holds the contact link (`nav.contact`, opening the site's contact page in the app's language) as the system's own `Link` at the trailing edge, with no style of ours, only the stack's tint. The bar's own insets are the system's, and the content keeps `space.page.gutter`. iOS draws a bar item's focus itself, under Full Keyboard Access, which a UI test could not drive (with it on, the Tab key moved no focus on Button or Card): the gallery's `focus` entry shows the bar as it is, so its 13 reference pictures are pictures of the default bar and prove nothing about the focus look (issue #179).

Android: a Material `TopAppBar` with the title and an EN/FR `SingleChoiceSegmentedButtonRow`, over a `border.width.default` divider of `color.border.divider`. The current language is `color.text.link` and underlined. The language switch stands beside the title when both fit on one line with at least `space.inline.md` between them; when they don't, as at the largest text sizes or on a narrow phone, it moves to a row of its own below the title (`space.stack.xs` between them), so no word of the title is broken and both segments keep their target. There is no logo and no main links, as on iOS, and no contact link, which on iOS the bar holds. The title starts on `space.page.gutter`, as the content under the bar does: Material's 16dp and `space.inline.xs`. The `focus` state puts the focus ring on EN. The labels are `typography.label` at its token weight (700).

## Do's and don'ts

- Do keep the language codes untranslated, with `lang` set.
- Do mark the current page with `aria-current="page"`.
- Don't hide links behind a menu for long labels: the header wraps instead.
- Don't recolour the logo: it is IZZY's brand asset (© IZZY Agency).

---
spec: izzy-ds/component@1
name: Card
status: stable
platforms: [web, ios, android]
built-from: [Button]
tokens:
  web: [border.width.default, color.border.divider, color.surface.page, color.text.body, color.text.link, color.text.muted, letter-spacing.label, letter-spacing.nav, motion.duration.color, motion.easing.standard, radius.surface, size.target.web, space.stack.xl, space.stack.xs, typography.label, typography.title]
  ios: [border.width.default, color.border.divider, color.surface.page, color.text.body, color.text.default, color.text.link, letter-spacing.nav, motion.duration.color, radius.surface, space.stack.xl, space.stack.xs, typography.body, typography.label, typography.title]
  android: [border.width.default, color.border.divider, color.focus.ring, color.surface.page, color.text.body, color.text.default, color.text.link, color.text.muted, focus.ring.offset, focus.ring.width, letter-spacing.label, letter-spacing.nav, motion.duration.color, motion.easing.standard, radius.surface, size.target.android, space.stack.xl, space.stack.xs, typography.body, typography.label, typography.title]
states: [default, hover]
a11y:
  role: article
  min-target: { web: 24px, ios: 44pt, android: 48dp }
i18n:
  expansion: 40%
  rtl: none
implementations:
  web: web/src/components/Card.astro
  ios: ios/IzzyExample/Components/DSCard.swift
  android: android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsCard.kt
fixtures: [pseudo-long, pseudo-rtl, real-locales, largest-text, dark]
---

## Purpose

One service in the services list: its number, title, subtitle and a link to its page. It is built from izzy.agency's services list (`.acc-num`, `.acc-title`, `.acc-subtitle` and the "VIEW DETAILS" link of src/components/Accordion.astro at b078e5c) on the bordered card of the site's product grid (`.product-card`). Use it for an item that leads to its own page; it is not an accordion and doesn't expand.

## Anatomy

An `<article>` with a `border.width.default` border of `color.border.divider` on `color.surface.page`, square corners (`radius.surface`), `space.stack.xl` padding and `space.stack.xs` between its parts:

- the number (`num`, e.g. 001) in `color.text.link`, `typography.label` at normal weight with `letter-spacing.nav`, marked `translate="no"`;
- the title, a heading (`h3` by default, `h2` when the page asks), in `typography.title`;
- the subtitle in `color.text.body`;
- the link `accordion.viewDetails`, the site's `.btn-secondary`, so it looks like the secondary Button: the web card's link is its own rule with that look, the iOS card draws it with the Button's own secondary style, and the Android card draws its own link with the underline the secondary Button uses. It is in `color.text.muted`, underlined, `typography.label` at normal weight with `letter-spacing.label`, at least `size.target.web` in each direction. The link's click area covers the card (a `::after` over the card), so the card's hover and its click target are the same area, except the subtitle: it sits above that area and stays selectable text. The focus ring stays on the link.

## Variants and states

- `default`: as in Anatomy.
- `hover`: the title and the link turn `color.text.link` (the site's `.product-card:hover .product-card-title` and `.btn-secondary`). The gallery forces it with `data-state="hover"`, which mirrors `:hover`.

The colour change takes `motion.duration.color` with `motion.easing.standard`; with Reduce Motion it is instant.

## Accessibility

Role `article`; its title is a heading, so the list reads as a sequence of headed items. The link's accessible name is its visible text followed by the title (`aria-label`, visible text first for WCAG 2.5.3), so twelve "VIEW DETAILS" links each name their service; the card uses no `id`, so a page can show one service twice. The link opens the service's own page on izzy.agency, `https://izzy.agency/<locale>/services/<slug>/`, with the locale's slug (the English one for the pseudo-locale). The link takes focus in document order and shows the global focus ring. It is at least 24px in each direction (`a11y.min-target`). Every text pair passes AA in both appearances (tokens/contrast.json).

On iOS, the card is a container: VoiceOver reads the title, a heading, then the subtitle, then the link, as separate elements, and skips the number. The link is a SwiftUI `Link`, so it is announced as a link, and is named by its visible text alone (WCAG 2.5.3); the service's title is its value, read right after the name, so each of the twelve links is heard with its service. The web names the link with both; on iOS a label composed of two views needs iOS 18, and the app's floor is iOS 17. A tap anywhere on the card follows the link, except on the subtitle: its own box is outside the tap area, and it stays selectable text (a long press offers Copy). The link is at least `size.target.ios` in each direction, takes the focus (Full Keyboard Access, a pointer) and shows `color.focus.ring` outside it.

On Android, TalkBack stops three times: the title, a heading; the subtitle; the link. The number is shown but hidden from TalkBack. The link is a clickable box at least `size.target.android` in each direction, named by its visible text followed by the title (`card_link_name`, a positional pattern so a locale can order the two), so each of the twelve links is heard with its service; iOS carries the title as a value, and Android has no such slot. The link has no role: Compose has no link role outside annotated text, and its own link there (`LinkAnnotation`) is a 17dp target, so TalkBack reads "VIEW DETAILS, Corporate AI Training, double tap to activate" and does not say "link". A tap anywhere else on the card opens the same page (a pointer gesture with no node of its own), except on the subtitle: it sits in a `SelectionContainer` whose own box takes the tap, so a tap there opens nothing and a long press selects it. The keyboard skips the subtitle: its one stop on a card is the link.

## Internationalisation

The title and subtitle come from `src/content/services/{locale}.json` and the link text from `src/i18n/{locale}.json`; the number and the slug stay as the site has them in every locale. Text wraps; nothing truncates. In right-to-left the card's content starts on the right; nothing flips, since it has no icon, and its padding and borders are logical.

On iOS, the title, the subtitle and the link text come from the app's String Catalog, filled from the same site files; the number is formatted with a fixed locale, so its digits are the same in every language. The link opens the service's page in the language the app runs in (French for French, English otherwise). At the largest accessibility text sizes a word wider than its line breaks inside the word, with no hyphen (SwiftUI's `Text` has no hyphenation on iOS 17). Words of about ten letters or more can, in either language. By their measured width these do: in French, "Automatisation" (card 004's title), "durcissement" (003 and 008), "Maintenance" (016) and "approximation." (012's subtitle); in English, "Automation" (004), "Engineering" (007) and "Maintenance" (016). The text stays whole and readable and nothing is clipped; the card keeps its `space.stack.xl` padding at every size.

On Android, the title, the subtitle and the link text come from the app's string resources, filled from the same site files; the number is untranslatable. The link opens the service's page in the app's language (French for French, English otherwise, the pseudo-locales included). A word of the title or the subtitle that is wider than its line, as "Automatisation" (card 004) is on a 360dp phone at the largest text size, is hyphenated between syllables; a word that fits is never broken.

## Platform mapping

Web: an `<article>` with a heading and a native `<a>`.

iOS: a SwiftUI `VStack` of the number, the title, the subtitle and a `Link`, named by its text with the title as its value, in an accessibility container. The link is the site's `.btn-secondary`, so it is drawn by the Button's secondary style (`DSButtonStyle`, Button spec): its tokens are the Button's, and its underline sits `space.inline.xs` (4pt) under the text, as the site's `padding: 0 0 4px` with its 1px line at the bottom; the card's own tap opens the same page, and the subtitle's box takes its own (empty) tap so that it stays outside. `hover` shows only with a pointer (the title and the link turn `color.text.link`); the colour change eases out over `motion.duration.color`, and is instant with Reduce Motion.

Android: a Material `Card` holding a `Column` of the number, the title, the subtitle and the link's clickable box. `hover` shows with a pointer (`hoverable`); the colour change takes `tween(motion.duration.color, motion.easing.standard)`. The number and the link are `typography.label` at its token weight (700), not normal weight: the font weights are not UI tokens, and JetBrains Mono is instanced at 600 and 700 only.

## Do's and don'ts

- Do keep the site's own number and slug: the curated list has gaps (010, 011, 013, 015 are left out), and the numbers stay traceable to the site.
- Do give each card's heading the level its page needs.
- Don't make the whole card one link: the subtitle stays selectable text, and the link stays one clear target.
- Don't show a service's tags or description: they name vendors and products.

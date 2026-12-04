# Typography

This foundation covers the type families, the type scale and its roles, line heights and how text scales.

## Decisions

The decisions in this file are written with the developer, one at a time, and recorded here with the reason for each.
izzy-ds never fills in a value: every value below is designed with the developer and then written in the token source.

- Two families, as on izzy.agency: Space Grotesk for text and titles, JetBrains Mono for labels, numbers and navigation. Both are served from the pinned google/fonts files in fonts/ (SIL OFL 1.1), never from a font CDN.
- Space Grotesk stays the brand typeface where a review flags it as overused: `IZZY (2026-10-28): Space Grotesk is IZZY's brand typeface`.
- Labels are upper case through CSS, with the site's letter-spacing: `.06em` for buttons (`letter-spacing.label`), `.1em` for navigation and field labels (`letter-spacing.nav`), `.15em` for eyebrows (`letter-spacing.eyebrow`), each converted to px at the site's 13px.
- Body text is 16px at 1.5; titles are 24px bold.

## Standard tokens

- `typography.body` (typography, required): Running text
- `typography.display` (typography, optional): Largest text, such as a hero heading
- `typography.headline` (typography, optional): Page and section headings
- `typography.title` (typography, optional): Titles of cards, dialogs and list items
- `typography.label` (typography, optional): Text of buttons, tabs and form labels
- `typography.eyebrow` (typography, optional): Short overline text above a heading

Open groups, where the prefix, its separator and any one more segment make a standard name: `typography.display-*`, `typography.headline-*`, `typography.title-*`, `typography.body-*`, `typography.label-*`, `typography.eyebrow-*`.

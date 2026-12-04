# Color

This foundation covers the palette, the semantic colour roles and how they change across brands and appearances (light, dark, high contrast).

## Decisions

The decisions in this file are written with the developer, one at a time, and recorded here with the reason for each.
izzy-ds never fills in a value: every value below is designed with the developer and then written in the token source.

- Dark is the default appearance: izzy.agency's own palette (src/styles/tokens.css at b078e5c): page `#0a0b10`, raised `#101219`, text `#dddacf`, body `#bcc1cb`, muted `#8b92a5`, amber `#f5c542` for the main action, links and focus.
- One fix to the site's dark palette (owner decision 2026-10-26): the site's field border `#2e3148` is 1.54:1 against the page, below WCAG 1.4.11's 3:1, so `color.border.control` is `#626a8a` (3.70:1 on the page). `#2e3148` stays `color.border.divider`.
- Light is option "B · Daylight terminal", chosen by IZZY on 2026-10-26: page `#eceef5`, raised `#ffffff`, divider `#cfd3e3`, text `#101219`, body `#2e3148`, muted `#555c76`, link `#7d5800`, primary action `#101219` with an amber `#f5c542` label, control border `#7d84a0`, focus `#2e3148`, success `#1d6b3a`, error `#a8261f`. It exists for the native apps; the website stays dark-only unless IZZY decides otherwise.
- Every pair in tokens/contrast.json passes AA in both appearances; `izzy-ds check` measures them.

## Standard tokens

- `color.text.default` (color, required): Default text colour on pages and surfaces
- `color.text.on-action` (color, required): Text and icons on a \`color.action.primary\` fill
- `color.surface.page` (color, required): Background of the page itself
- `color.action.primary` (color, required): Fill of the main call to action
- `color.border.control` (color, required): Border of form controls such as text fields and checkboxes
- `color.focus.ring` (color, required): Colour of the keyboard focus indicator
- `color.status.error` (color, required): Error text and invalid-field indicators
- `color.text.muted` (color, optional): Secondary text: captions, hints, metadata
- `color.surface.raised` (color, optional): Surfaces above the page: menus, popovers, dialogs
- `color.text.body` (color, optional): Paragraph text, when it differs from \`color.text.default\`
- `color.text.link` (color, optional): Inline link text
- `color.surface.default` (color, optional): Background of cards and panels on the page
- `color.action.secondary` (color, optional): Fill of secondary actions
- `color.action.tertiary` (color, optional): Fill or text of low-emphasis actions
- `color.border.divider` (color, optional): Lines that separate content
- `color.border.default` (color, optional): Borders of cards and other surfaces
- `color.status.success` (color, optional): Success messages and confirmations

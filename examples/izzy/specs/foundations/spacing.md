# Spacing

This foundation covers the spacing scale, the radii and the control and navigation sizes.

## Decisions

The decisions in this file are written with the developer, one at a time, and recorded here with the reason for each.
izzy-ds never fills in a value: every value below is designed with the developer and then written in the token source.

- The site's spacing values, named by role: inline gaps of 4, 12, 16 and 24px; stack gaps of 8, 24, 28 and 36px; a 14px field inset; a 20px page gutter.
- Controls are 40px tall (`size.control.height`, the site's `.btn-primary`); the header is 48px (`size.nav.height`).
- Every interactive element without a fixed control height is at least `size.target.web` (24px) in each direction, WCAG 2.2 2.5.8.
- Corners are square throughout (`radius.control` and `radius.surface` are 0), as the brand's navigation rules say (src/styles/nav.css:386).
- Spacing uses logical properties only, so it follows the writing direction.

## Standard tokens

- `radius.control` (dimension, required): Corner radius of buttons, fields and other controls
- `radius.none` (dimension, optional): No corner rounding
- `radius.xs` (dimension, optional): Smallest step of the corner-radius scale
- `radius.sm` (dimension, optional): Small step of the corner-radius scale
- `radius.md` (dimension, optional): Medium step of the corner-radius scale
- `radius.lg` (dimension, optional): Large step of the corner-radius scale
- `radius.xl` (dimension, optional): Largest step of the corner-radius scale
- `radius.surface` (dimension, optional): Corner radius of cards, sheets and dialogs
- `space.page.gutter` (dimension, optional): Horizontal space between the screen edge and page content
- `size.control.height` (dimension, optional): Height of buttons and single-line fields
- `size.nav.height` (dimension, optional): Height of the navigation bar

Open groups, where the prefix, its separator and any one more segment make a standard name: `space.inline.*`, `space.stack.*`, `space.inset.*`.

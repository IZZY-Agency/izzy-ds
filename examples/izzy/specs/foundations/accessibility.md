# Accessibility

This foundation covers focus indication, target sizes and the contrast rules beyond the configured WCAG level.

## Decisions

The decisions in this file are written with the developer, one at a time, and recorded here with the reason for each.
izzy-ds never fills in a value: every value below is designed with the developer and then written in the token source.

- The target is WCAG 2.2 AA (PRODUCT.md, `a11yLevel` in .izzy-ds/config.json).
- Keyboard focus is always visible: a 2px ring of `color.focus.ring` 2px outside the element (the site's `:focus-visible`, src/styles/base.css:45-48).
- Form-control borders reach 3:1 against the page in both appearances (WCAG 1.4.11), which is why `color.border.control` differs from the divider.
- Targets are at least 24px (`size.target.web`); buttons and fields are 40px tall.
- Every page starts with a skip link to the main content (`nav.skipToMain`).
- Motion is limited to short colour and scale changes, and none plays under Reduce Motion.

## Standard tokens

- `size.target.web` (dimension, required): Minimum pointer target on web: 24 × 24 CSS px \(WCAG 2.2 SC 2.5.8\)
- `focus.ring.width` (dimension, optional): Thickness of the focus indicator
- `focus.ring.offset` (dimension, optional): Gap between an element and its focus indicator

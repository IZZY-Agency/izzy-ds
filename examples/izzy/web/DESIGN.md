---
version: "alpha"
name: "IZZY"
description: "IZZY Agency's design tokens, from izzy.agency. © IZZY Agency: the brand values are outside the MIT grant."
colors:
  "action-primary": "#101219"
  "border-control": "#7d84a0"
  "border-divider": "#cfd3e3"
  "focus-ring": "#2e3148"
  "status-error": "#a8261f"
  "status-success": "#1d6b3a"
  "surface-page": "#eceef5"
  "surface-raised": "#ffffff"
  "text-body": "#2e3148"
  "text-default": "#101219"
  "text-link": "#7d5800"
  "text-muted": "#555c76"
  "text-on-action": "#f5c542"
typography:
  "body":
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: "400"
    lineHeight: "1.5"
    letterSpacing: "0px"
  "eyebrow":
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "13px"
    fontWeight: "600"
    lineHeight: "1.35"
    letterSpacing: "1.95px"
  "label":
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "13px"
    fontWeight: "700"
    lineHeight: "1.5"
    letterSpacing: "0.78px"
  "title":
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: "700"
    lineHeight: "1.5"
    letterSpacing: "0px"
rounded:
  "control": "0px"
  "surface": "0px"
spacing:
  "inline-lg": "24px"
  "inline-md": "16px"
  "inline-sm": "12px"
  "inline-xs": "4px"
  "inset-field": "14px"
  "page-gutter": "20px"
  "stack-lg": "28px"
  "stack-md": "24px"
  "stack-xl": "36px"
  "stack-xs": "8px"
---

# Design System: IZZY

## Overview

The IZZY example is IZZY's services list, built from izzy.agency's own tokens and copy. It is a dark interface by default: a near-black page, warm off-white text and one amber accent. An approved light appearance ("Daylight terminal") mirrors it with ink on a pale page and the same amber kept for the label of the primary action. Surfaces are flat, corners are square, and labels are set in a monospace face in capitals, which gives the interface its terminal voice.

## Colors

One accent, amber `#f5c542`, does the work of emphasis; everything else is neutral.

### Primary
- **Amber** (`#f5c542`, dark appearance): the primary action's fill, the focus ring, the link colour and the current navigation item. In the light appearance the primary action is ink (`#101219`) with an amber label, and links are a dark amber (`#7d5800`) so they keep their contrast on the pale page.

### Neutral
- **Page** `#0a0b10` dark, `#eceef5` light (`color.surface.page`); a raised surface `#101219` dark, `#ffffff` light.
- **Text**: default `#dddacf` / `#101219`, body `#bcc1cb` / `#2e3148`, muted `#8b92a5` / `#555c76`.
- **Borders**: the divider `#2e3148` / `#cfd3e3` separates regions; the control border `#626a8a` / `#7d84a0` outlines fields and reaches 3:1 against the page (WCAG 1.4.11), which the site's divider colour did not.

### Named Rules
**The One Accent Rule.** Amber marks the one thing that matters in a view: the primary action, the current page, the focused control. It is never a background wash.

## Typography

**Display and body:** Space Grotesk. **Labels:** JetBrains Mono. Both are self-hosted from the pinned google/fonts files.

### Hierarchy
- **Title** (Space Grotesk 700, 24px, line height 1.5): the page heading and each card's title.
- **Body** (Space Grotesk 400, 16px, line height 1.5): descriptions and running text, capped near 60 characters per line.
- **Label** (JetBrains Mono, 13px, capitals, letter spacing 0.78px; the navigation uses the wider nav tracking): buttons, navigation links, field labels, card links and the footer line.
- **Eyebrow** (JetBrains Mono 600, 13px, letter spacing 1.95px): the empty state's title.

### Named Rules
**The Mono Label Rule.** Anything that acts or names a control is set in the monospace label style in capitals; prose is never set in it.

## Layout

A 20px page gutter on both sides, cards in a grid that fits as many 32-character columns as the width allows, and stack spacing from 8px to 36px. Controls are 40px tall; every other interactive element is at least 24px in each direction. All spacing uses logical properties, so the layout mirrors in a right-to-left page. On a narrow screen the navigation wraps onto rows instead of collapsing into a menu.

## Elevation & Depth

Flat. No shadows: regions are separated by a 1px divider border, and cards by a 1px border on the page colour.

## Shapes

Square corners throughout: `radius.control` and `radius.surface` are 0, as on the site.

## Components

### Buttons
- **Shape:** square (0).
- **Primary:** amber fill with near-black label (dark), ink fill with amber label (light); 40px tall, 16px inline padding.
- **Hover / Focus / Pressed:** hover lowers the fill's opacity; pressed scales to 0.97; focus draws the 2px focus-ring outline with its offset.
- **Secondary:** a muted text link in the label style with a 1px underline; amber on hover.
- **Disabled / Loading:** only on a native button, at half opacity; loading reads "SENDING…".

### Cards / Containers
- **Corner Style:** square (0).
- **Background:** the page colour, with a 1px divider-colour border.
- **Shadow Strategy:** none.
- **Internal Padding:** 36px.
- **Content:** the service number in amber mono, the title, the subtitle and a "VIEW DETAILS" link; the whole card follows the link, and on hover the title and link turn amber.

### Inputs / Fields
- **Style:** a 1px control-colour border on a transparent background, square, 40px minimum height, 14px inline inset; the label sits above in amber mono capitals.
- **Focus:** the border takes the focus-ring colour and the focus-ring outline is drawn outside it.

### Navigation
- The logo, then the main links in the muted label style; the current page and the current language are amber with an underline; a filled contact action closes the row. It is static, sits on the page colour with a divider below, and wraps on narrow screens.

### Empty state
- A centred stack: a small muted title in the eyebrow style, one sentence, a primary action and an optional secondary action.

## Do's and Don'ts

### Do:
- **Do** use the token aliases (`--bg`, `--fg`, `--muted`, `--border`) and the `--izzy-*` variables for every value.
- **Do** keep amber for the one thing that leads in each view.
- **Do** keep corners square and surfaces flat.

### Don't:
- **Don't** add shadows, gradients or rounded corners.
- **Don't** set running text in the monospace label style.
- **Don't** use physical properties (`margin-left`, `padding-right`); the layout must mirror.

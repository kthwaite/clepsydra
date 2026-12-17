---
name: Clepsydra
description: Approved desktop design for Atrium, compact Folio and Tasking.
colors:
  primary: "#101010"
  canvas: "#ffffff"
  prose: "#1c1c1c"
  secondary: "#606060"
  rule: "#d4d4d4"
  hover: "#f3f3f3"
  dark-canvas: "#101010"
  dark-primary: "#f3f3f3"
  dark-prose: "#dadada"
  dark-secondary: "#adadad"
  dark-keyline: "#747474"
  dark-rule: "#383838"
  dark-grid: "#2b2b2b"
  dark-hover: "#242424"
  dark-raised: "#191919"
typography:
  display: {fontFamily: Satoshi, fontSize: 52px, fontWeight: 900, lineHeight: 1.08, letterSpacing: -0.04em}
  headline: {fontFamily: Satoshi, fontSize: 25px, fontWeight: 850, lineHeight: 1.2, letterSpacing: -0.04em}
  title: {fontFamily: Satoshi, fontSize: 17px, fontWeight: 850, lineHeight: 1.1, letterSpacing: -0.035em}
  body: {fontFamily: Satoshi, fontSize: 17px, fontWeight: 460, lineHeight: 1.52, letterSpacing: -0.012em}
  label: {fontFamily: Satoshi, fontSize: 14px, fontWeight: 650, lineHeight: 1.4, letterSpacing: -0.01em}
  wordmark: {fontFamily: Satoshi, fontSize: 21px, fontWeight: 900, lineHeight: 1.4, letterSpacing: -0.04em}
rounded:
  square: 0px
spacing:
  inline: 6px
  tight: 8px
  gutter: 16px
  panel: 20px
  section: 24px
components:
  button-primary: {backgroundColor: "{colors.primary}", textColor: "{colors.canvas}", rounded: "{rounded.square}", padding: "9px 15px"}
  button-secondary: {backgroundColor: "{colors.canvas}", textColor: "{colors.primary}", rounded: "{rounded.square}", height: 38px}
  navigation: {typography: "{typography.label}", height: 46px}
  rail-item: {height: 30px, rounded: "{rounded.square}"}
  rail-item-selected: {backgroundColor: "{colors.primary}", textColor: "{colors.canvas}"}
  search: {height: 28px, rounded: "{rounded.square}"}
  status-bar: {height: 30px}
---

# Design System: Clepsydra

## Overview

**Creative North Star: "The water clock"**

The approved desktop design uses the proportions of a measuring instrument: a steady frame, aligned readings and a few high-contrast marks. The writer can scan the edges without losing the line they are reading.

This is the target for implementation, not a claim that the production app has changed. The references use synthetic content. The selected icon is **B — Vessel**; the selected Folio layout is **B — Compact**.

**Key Characteristics:**
- One Satoshi family in both themes.
- Flat, ruled columns with square controls.
- Solid selections and labelled geometric status symbols.

## Colors

The light canvas is pure white, with near-black headings and softer prose. The dark canvas is neutral near-black. Reserve the brightest white for headings, primary actions and selections. Give structural keylines more contrast than row dividers, and row dividers more contrast than the Timeline grid.

**The source colour rule.** Keep the interface monochrome without recolouring the user's material. The Moon reveals its full colour on inspection.

## Typography

Use [Satoshi](https://www.fontshare.com/fonts/satoshi) variable (300–900) throughout, including prose, metadata and numbers. Align dates, counts and times with tabular figures. Keep navigation in sentence case. Use weight and size for hierarchy, not a switch to serif or monospace.

The compact note title uses display type. Its lead is 19px/1.45 at weight 550; body text is 17px/1.52. The Tasking title is 46px and drops to 38px at narrower desktop widths. Metadata runs 12–14px.

## Layout

A 46px header and 30px status bar frame the workspace. The left rail is 15% of viewport width, bounded by 190–224px. The Folio inspector is 21%, bounded by 276–320px. Centre the note in the remaining space with a default 700px measure. Keep reading width adjustable and rails collapsible. The desktop references do not prescribe a mobile layout.

### Approved desktop references

| Surface | Light | Dark | Keep visible |
| --- | --- | --- | --- |
| Atrium | [Light](docs/design-notes/2026-12-17-compact-desktop/atrium-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/atrium-dark.png) | Journal actions and daylight; Recent beside Agenda; Activity beside Moon. |
| Folio | [Light](docs/design-notes/2026-12-17-compact-desktop/folio-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/folio-dark.png) | Vertical grouped pages, central editor and a tabbed Page / Links / Files inspector. |
| Board | [Light](docs/design-notes/2026-12-17-compact-desktop/board-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/board-dark.png) | Four ruled lanes; Inbox separate from Ready, In Progress, Review and Done. |
| List | [Light](docs/design-notes/2026-12-17-compact-desktop/list-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/list-dark.png) | Compact rows with aligned status, project, due date and points. |
| Cycles | [Light](docs/design-notes/2026-12-17-compact-desktop/cycles-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/cycles-dark.png) | Named cycle, dates, segmented progress and tasks grouped by status. |
| Timeline | [Light](docs/design-notes/2026-12-17-compact-desktop/timeline-light.png) | [Dark](docs/design-notes/2026-12-17-compact-desktop/timeline-dark.png) | Project groups, cycle boundaries, inverted today marker and labelled bars. |

## Elevation & Depth

Flat at rest. Separate columns with a single rule, not shadows. Use a dim backdrop and distinct surface for an open task drawer or enlarged Moon. Keep sticky headings opaque.

## Shapes

Use straight rules and square corners for the workspace. Save curves for the Vessel mark, status glyphs and astronomical diagrams. Do not put a launcher tile behind the header mark.

## Components

- **Identity.** Use the [Vessel SVG](docs/design-notes/2026-12-17-compact-desktop/vessel.svg) for the favicon and header: upper reservoir, suspended drop and receiving bowl. At desktop size the 23px mark sits 6px before the wordmark. Reverse the ink on dark backgrounds.
- **Navigation.** Invert the selected rail row. Underline the current view or inspector tab with a 3px rule. Keep focus visibly distinct from selection with a 2px outline.
- **Actions and fields.** Use a solid primary action, a keyline for secondary actions and an underline for search. Keep labels visible when icons alone would be ambiguous.
- **Tasking.** Keep project and cycle selection on the left across all four views. Show state in words and shape. Use a summary, project and due date in ruled Board entries; underline overdue dates and name blocked tasks explicitly.
- **Moon.** Derive both states from the same high-resolution lunar projection for the displayed time. Dither at rest in both themes. On hover or keyboard focus, reveal [full colour](docs/design-notes/2026-12-17-compact-desktop/moon-colour.png) without moving the disc. Restore the dither on exit. Click, tap or press Enter to inspect the larger colour view. Source: [NASA’s Scientific Visualization Studio](ui/public/moon/CREDITS.md).

## Do's and Don'ts

- Do preserve keyboard access, page protection, save and sync feedback, and the user's place when changing views.
- Do use the same layout and content when switching themes.
- Don't reintroduce warm paper, serif headings, coloured status pills or floating task cards.
- Don't treat sample text, dates, counts, location or truncated previews as product requirements.

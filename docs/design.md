# Fieldline design

## Product and users

Fieldline is a private, local-first canvas for engineers who think in diagrams: sketch a system, tidy it into a precise architecture diagram, keep it as a file they own. Secondary users are designers, students and process designers. The board is the product; every piece of chrome competes with it for space.

Journeys that drive the layout (from the brief, section 1.1): blank board to architecture diagram; messy brainstorm to organized frames; screenshot to annotated review; long-term ownership of many boards; developer export; keyboard-only and small-screen use.

## Research notes (principles, not identity)

Studied public material from Excalidraw, tldraw, draw.io, FigJam, Whimsical and Eraser. Shared principles worth keeping:

- The canvas fills the window; chrome floats at the edges and collapses.
- One compact tool rail, single-key shortcuts shown in tooltips.
- A contextual property panel that only shows what applies to the selection.
- A command palette for everything that has no button.
- Status (saved, offline) shown quietly, never as a modal.

What Fieldline does differently: a technical, drafting-table look instead of a playful one; architecture components and graph tools as first-class tools; an outline panel that doubles as the accessible structure of the diagram; measurements in monospace.

## Directions considered

1. **Drafting table** (chosen). Warm paper surfaces, graphite ink text, one vermilion signal accent for selection and focus, hairline 1px borders instead of shadows, 6px radii, monospace numerals for sizes and coordinates. Reads like an engineer's notebook and a precise instrument at once, and is distinct from the purple, blue and yellow signatures of the products above.
2. **Blueprint night.** Deep blue slate with cyan lines. Rejected: the blueprint cliché, and dark-only reads poorly for printed or exported diagrams.
3. **Instrument panel.** Cool grey with a chartreuse accent and heavy borders. Rejected: louder than the content it frames; chartreuse fails contrast on light surfaces.

## Tokens

Defined in `styles/tokens.css` as CSS custom properties with light and dark values (`[data-theme]`, defaulting to the OS preference). Accent: `oklch(0.64 0.19 42)` (vermilion, `#e8590c` fallback for canvas overlays). Text on paper meets 4.5:1; muted text meets 4.5:1 on both surfaces; the accent is used for strokes, focus rings and small fills, never as body text on paper.

Board colours are separate from the UI theme: a board stores its own background, and switching the UI theme never recolours drawings. New boards take a background that matches the current theme.

Type: the system UI stack for chrome (no webfont download), `ui-monospace` for numbers, the same stacks offered on the board as Sans, Serif and Mono.

Spacing: 4px base (4, 8, 12, 16, 24, 32). Control height 32px desktop, 44px touch targets on coarse pointers. Motion: 120 to 160ms ease-out for panels and menus, none during direct manipulation, all disabled under `prefers-reduced-motion`.

## Layout

```
Desktop (1366×768)
+--------------------------------------------------------------------+
| [mark] Board title  ● Saved   [Boards]          [↶][↷] [⌘K] [Export][Present][⚙] |
|                                                                    |
| [rail]                                                [Inspector]  |
|  ▢ select                                             | Fill       |
|  ✋ hand                                               | Stroke     |
|  ▭ shapes ▸                                           | Text       |
|  ↗ connector            (canvas)                      | Arrange    |
|  ╱ line                                               | Diagram    |
|  ✎ pen / highlighter                                  |            |
|  ⌫ eraser                                             +------------+
|  T text  ▤ sticky  ⬚ frame  🖼 image  ◈ components     |
|                                                                    |
| [minimap]                                                          |
| [− 100% + ⤢] [outline]                                             |
+--------------------------------------------------------------------+

Mobile (360×800)
+------------------------------+
| ☰  Board title ●     ↶ ↷  ⋯ |
|                              |
|          (canvas)            |
|                              |
| [− 100% + ⤢]                 |
|[▢][✋][▭][↗][✎][T][▤][◈] ▸  |  <- scrollable tool tray
+------------------------------+
Inspector and outline open as bottom sheets.
```

## States

Every surface has loading, empty and error states: board library (loading, no boards, no search results, storage unavailable), inspector (no selection shows board settings), outline (empty board), save status (saving, saved, failed with retry and download, temporary mode when storage is unavailable), import (progress, validation error that keeps the current board), export (size estimate, too-large rejection).

## Screenshot evidence

Screenshots are stored in `docs/evidence/` with the viewport in the file name. See `docs/STATUS.md` for which were reviewed and when.

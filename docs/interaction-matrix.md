# Interaction matrix

How each gesture behaves, and how it was checked. "Auto" means an automated test, "Manual" a hands-on check, "Untested" not yet verified.

## Pointer and touch

| Interaction | Behaviour | Checked |
|---|---|---|
| Click element | Selects the top-most visible, unlocked element; inside a group, selects the outermost group not entered. Hollow shapes are hit on their outline (or anywhere when they carry text or are selected). | Auto (journey A) |
| Shift-click | Adds or removes from the selection | Auto (unit, select tool paths) |
| Click empty | Clears the selection | Auto |
| Drag empty | Marquee. Dragging right selects fully contained elements (solid border); dragging left selects anything touched (dashed border). Shift adds to the selection. | Manual |
| Drag element | Moves after a 3 px threshold (8 px on touch). Shift locks to one axis. Snaps to grid and to edges and centers of nearby objects; Ctrl/Cmd disables snapping. Alt duplicates (one undo step). Dropping over a frame moves the element into it; dragging out moves it back to the board. | Auto (journey A), Manual |
| Resize handles | Eight handles plus edge zones on a single element, in its rotated frame; opposite handle stays fixed. Shift keeps aspect (images keep it by default; Shift frees them). Alt resizes from the center. Dragging past the anchor flips. Multi-selection scales about the selection box; rotated children scale uniformly. | Auto (unit transforms) |
| Rotate handle | Rotates about the element (or selection) center; Shift snaps to 15°. Frames do not rotate. | Auto (unit) |
| Connector ends | Drag to reconnect; ends attach to the shape under the pointer, pinning to a side port within 12 px, floating otherwise. Alt keeps the end free. | Manual |
| Connector bends | Drag a bend; drag a midpoint dot to add one. Inspector "Reset bends" removes them. | Manual |
| Line points | Drag points to move; drag midpoint dots to add; Alt-click a point removes it (minimum two points). | Manual |
| Double-click | Text and shapes: edit text (inside hollow shapes too). Empty canvas: new text. Group: enter the group. Line: toggle smooth curve. Frame: rename. Fires on the second release only if the pointer did not move. | Auto (journey A) |
| Right-click / long-press | Context menu for the target or the canvas; long press 550 ms on touch without movement | Manual |
| Space + drag, middle drag, hand tool | Pan; Space release restores the tool even if focus moved | Manual |
| Wheel | Pans by default; Ctrl/Cmd + wheel and trackpad pinch zoom at the cursor; Shift + wheel pans horizontally. Setting "Mouse wheel zooms" swaps the default. | Manual |
| Two fingers | A second finger cancels the current tool gesture and starts pinch-pan with the midpoint fixed; lifting one finger does not jump or resume drawing; the gesture ends when all fingers lift. | Auto (simulated touch events), real devices Untested |
| Pen tool | Coalesced pointer samples, pressure from styluses when available (0.5 otherwise), simplified on release; overlay preview with no input lag | Manual; real stylus Untested |
| Eraser | Removes whole elements it touches; cuts pen strokes at the touched samples into separate strokes; one undo step | Manual |
| Cancellation | pointercancel, lost capture, window blur, tab hidden, Escape, tool switch, board switch and dispose all end the gesture, clear previews and guides, and leave the document and history unchanged | Auto (lifecycle and touch tests) |

## Keyboard

The full list is generated from the command registry in the app (Help → Keyboard shortcuts) and lives in `src/engine/builtin-commands.js` and `src/app/app-commands.js`. Highlights:

| Keys | Action |
|---|---|
| V H R O D C A L P M E T S F | Tools: select, hand, rectangle, ellipse, diamond, connector, arrow, line, pen, highlighter, eraser, text, sticky, frame |
| Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y | Undo, redo |
| Delete / Backspace | Delete |
| Ctrl/Cmd+D, Ctrl/Cmd+C/X/V | Duplicate, copy, cut, paste (system clipboard when allowed, internal otherwise) |
| Arrows, Shift+Arrows | Nudge 1 or 10 (consecutive nudges are one undo step) |
| Alt+Arrows | Resize by 10 |
| Ctrl/Cmd+G, Ctrl/Cmd+Shift+G | Group, ungroup |
| Ctrl/Cmd+] [ and with Shift | Forward, backward, front, back |
| Alt+A/H/D/W/V/S, Alt+Shift+H/V | Align left, centers, right, top, middles, bottom; distribute |
| Alt+C | Connect selected shapes in order (keyboard-only connections) |
| N, Shift+N | Select next or previous element (scrolls it into view) |
| Enter | Edit text of the selection, or enter a selected group |
| Escape | Cancel gesture, leave text, leave group, return to select, then clear selection |
| Ctrl/Cmd+K | Command palette (every command, plus board search) |
| Ctrl/Cmd+Shift+O | Outline panel (tree navigation with arrows, F2 rename, Delete) |
| Shift+1, Shift+2, Ctrl/Cmd+0, Ctrl/Cmd +/- | Fit all, fit selection, 100%, zoom |
| Ctrl/Cmd+Alt+P | Present frames |
| ? | Shortcut reference |

Shortcuts never fire while typing in a text field. Shortcuts with a modifier also work while focus is in a panel; plain keys stay with the focused control.

## Text editing

Native textarea over the element: caret, selection, IME composition, spellcheck and the browser's own undo inside the draft. Escape or Ctrl/Cmd+Enter (or clicking away) ends editing and commits one undo step; undo reverts the whole edit. A new text element left empty is removed without leaving history.

## Accessibility alternatives

- The outline panel is a tree of every element (role `tree`), with selection, rename, reorder, hide and lock.
- Keyboard-only creation (palette "Insert ..."), connection (Alt+C), movement (arrows), resize (Alt+arrows) and all inspector properties.
- Live region announcements for selection and undo/redo; no per-pointer-move announcements.
- Direct visual exploration of the canvas is not available to screen readers; the outline and graph insights are the alternatives.

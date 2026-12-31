# Gotchas

Traps found while building Fieldline. One line each, the rule first.

- **Reload on `controllerchange` only after the user accepted an update.** The first service-worker install also fires it (because of `clients.claim()`), so an unconditional reload throws away a fresh visitor's first edits. Found 2027-01-01: new boards lost their first shapes.
- **Detect double-click on the second release, not the second press.** Treating the second press as a double-click makes "click to select, then quickly drag" do nothing.
- **Clamp polyline corner radii to half of each adjacent segment.** `arcTo` with a radius larger than a short jog draws a visible loop on orthogonal connectors.
- **Never show an element's label while its text editor is open.** The painter skips `editingId`; forgetting that draws the text twice, offset by sub-pixel rounding.

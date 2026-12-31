# 0002 Coordinates and transforms

Status: accepted, 2027-01-01

## Decision
- World units are doubles. The camera is `{x, y, zoom}` with `screen = world * zoom + (x, y)` in CSS pixels; the backing store multiplies by the device pixel ratio (capped at 3 and at 16.7 million pixels).
- Elements store a decomposed transform: an unrotated box `x, y, w, h` in world space, `rotation` (radians, normalized to [0, 2π)) and `flipX/flipY`. The world matrix is `T(center) R(rotation) S(flip) T(-w/2, -h/2)`, so rotation and flips pivot on the box center.
- Groups and frames do not transform their children: all geometry is world space. Moving a container moves its descendants explicitly in the same transaction.
- Gestures derive the result from the gesture-start state and the current pointer every sample (no accumulated deltas).

## Why
One source of truth per element, cheap reparenting (only `parentId` changes, positions are already world), and no floating-point drift from repeated incremental transforms.

## Consequences
Rotating a group rotates each child about the group center. Multi-selection resize of rotated children scales them uniformly to avoid shear (documented in docs/interaction-matrix.md).

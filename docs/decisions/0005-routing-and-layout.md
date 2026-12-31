# 0005 Connector routing and automatic layout

Status: accepted, 2027-01-01

## Routing
- Endpoints bind to a target with either a floating attachment (the outline point facing the other end) or a fixed normalized anchor. In orthogonal mode, floating ends snap to the side midpoint that faces the other end, and facing sides with overlapping extents slide to the overlap middle so the connector is straight.
- Orthogonal routes first try four simple elbow candidates against padded obstacles. Only if all are blocked does an A* search run over a sparse grid built from obstacle edges and endpoint coordinates (cost = length + bend penalty). The grid contains every obstacle edge, so blocked edges are precomputed by testing segment midpoints. The search is bounded (48 coordinates per axis, 6,000 expansions) and falls back to a plain elbow route.
- After a change, connectors attached to changed shapes reroute synchronously. Connectors whose segments merely pass through the changed area reroute synchronously when there are at most 8, otherwise in idle-time chunks. Boards with more than 1,500 connectors get a fast first pass without obstacle avoidance and refine in idle chunks.

## Layout
Layered layout (cycle breaking by DFS back edges, longest-path ranking, virtual nodes, barycenter sweeps with crossing counts, median coordinate assignment), tidy tree and mind map, and grid. Pure functions over plain data; boards above 1,200 nodes compute in a module worker. Every layout is previewed and applied as one undo step; it never runs automatically.

## Complexity
Layered: crossing counting is O(E^2) per layer pair in the worst case; sweeps are bounded (12). Measured times are in docs/performance.md.

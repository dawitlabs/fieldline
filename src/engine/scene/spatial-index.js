/**
 * Uniform grid hash over world AABBs. Each id is stored in every cell its bounds touch; bounds
 * spanning more than `maxCells` cells go to an overflow list instead of flooding the grid.
 * Queries are conservative (may return extra candidates, never miss one).
 */
export class SpatialIndex {
  constructor(cellSize = 512, maxCells = 64) {
    this.cellSize = cellSize;
    this.maxCells = maxCells;
    /** @type {Map<string, Set<string>>} */
    this.cells = new Map();
    /** @type {Map<string, {minX:number,minY:number,maxX:number,maxY:number}>} */
    this.bounds = new Map();
    this.overflow = new Set();
    this.lastVisited = 0;
  }

  #range(b) {
    const s = this.cellSize;
    return [Math.floor(b.minX / s), Math.floor(b.minY / s), Math.floor(b.maxX / s), Math.floor(b.maxY / s)];
  }

  insert(id, b) {
    if (this.bounds.has(id)) this.remove(id);
    if (!(b.maxX >= b.minX && b.maxY >= b.minY) || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return;
    this.bounds.set(id, b);
    const [x0, y0, x1, y1] = this.#range(b);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.maxCells) {
      this.overflow.add(id);
      return;
    }
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        let cell = this.cells.get(k);
        if (!cell) this.cells.set(k, (cell = new Set()));
        cell.add(id);
      }
    }
  }

  remove(id) {
    const b = this.bounds.get(id);
    if (!b) return;
    this.bounds.delete(id);
    if (this.overflow.delete(id)) return;
    const [x0, y0, x1, y1] = this.#range(b);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        const cell = this.cells.get(k);
        if (cell) {
          cell.delete(id);
          if (cell.size === 0) this.cells.delete(k);
        }
      }
    }
  }

  clear() {
    this.cells.clear();
    this.bounds.clear();
    this.overflow.clear();
  }

  /** Ids whose stored bounds intersect b. */
  query(b) {
    const out = new Set();
    let visited = 0;
    const [x0, y0, x1, y1] = this.#range(b);
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    const test = (id) => {
      visited++;
      const r = this.bounds.get(id);
      if (r && r.minX <= b.maxX && r.maxX >= b.minX && r.minY <= b.maxY && r.maxY >= b.minY) out.add(id);
    };
    if (area > this.cells.size) {
      // Zoomed far out: walking occupied cells is cheaper than walking the query rectangle.
      for (const [k, cell] of this.cells) {
        const comma = k.indexOf(",");
        const cx = Number(k.slice(0, comma));
        const cy = Number(k.slice(comma + 1));
        if (cx < x0 || cx > x1 || cy < y0 || cy > y1) continue;
        for (const id of cell) if (!out.has(id)) test(id);
      }
    } else {
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const cell = this.cells.get(`${x},${y}`);
          if (cell) for (const id of cell) if (!out.has(id)) test(id);
        }
      }
    }
    for (const id of this.overflow) test(id);
    this.lastVisited = visited;
    return out;
  }

  queryPoint(p, slop = 0) {
    return this.query({ minX: p.x - slop, minY: p.y - slop, maxX: p.x + slop, maxY: p.y + slop });
  }

  get size() {
    return this.bounds.size;
  }
}

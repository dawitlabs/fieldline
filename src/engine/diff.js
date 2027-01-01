/**
 * Diagram diff between two element lists (an older version and the current board). Pure and
 * synchronous. Elements are matched by id first; elements left over on both sides are then paired
 * by type and label when that pairing is unique, so two copies of a board still compare sensibly.
 */

export const DIFF_KINDS = ["added", "removed", "moved", "restyled", "relabelled", "reconnected", "changed"];

const GEOMETRY = ["x", "y", "w", "h", "rotation", "flipX", "flipY", "parentId"];
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const labelKey = (el) => `${el.type}\u0000${String(el.text || el.name || "").replace(/\s+/g, " ").trim().toLowerCase()}`;

function pairByLabel(restBefore, restAfter) {
  const count = (list) => {
    const m = new Map();
    for (const el of list) m.set(labelKey(el), (m.get(labelKey(el)) ?? 0) + 1);
    return m;
  };
  const cb = count(restBefore);
  const ca = count(restAfter);
  const before = new Map(restBefore.map((el) => [labelKey(el), el]));
  const pairs = [];
  for (const el of restAfter) {
    const k = labelKey(el);
    if (!k.endsWith("\u0000") && cb.get(k) === 1 && ca.get(k) === 1) pairs.push([before.get(k), el]);
  }
  return pairs;
}

/**
 * @param {object[]} before  elements of the older version
 * @param {object[]} after   elements of the current board
 * @returns {{entries: {id: string, kinds: string[], before: object|null, after: object|null}[], counts: Record<string, number>}}
 *   entries are ordered as the current board paints them, removed elements last; id is the
 *   current id, or the old id for removed elements
 */
export function diffDocuments(before, after) {
  const oldById = new Map(before.map((e) => [e.id, e]));
  const newById = new Map(after.map((e) => [e.id, e]));
  const pairs = [];
  for (const el of after) if (oldById.has(el.id)) pairs.push([oldById.get(el.id), el]);
  const restBefore = before.filter((e) => !newById.has(e.id));
  const restAfter = after.filter((e) => !oldById.has(e.id));
  pairs.push(...pairByLabel(restBefore, restAfter));
  const newOf = new Map(pairs.map(([b, a]) => [b.id, a.id]));
  const matchedNew = new Set(pairs.map(([, a]) => a.id));

  const kindsOf = (b, a) => {
    const kinds = [];
    if (GEOMETRY.some((k) => (k === "parentId" ? (newOf.get(b.parentId) ?? b.parentId) !== a.parentId : !same(b[k], a[k])))) kinds.push("moved");
    // A bound connector follows its shapes; it only moved itself when its bends, anchors or free ends did.
    const endPos = (x) => (x.targetId ? JSON.stringify(x.anchor) : `${x.x},${x.y}`);
    if (a.type === "connector" && !kinds.includes("moved") && (!same(b.data.waypoints, a.data.waypoints) || endPos(b.data.start) !== endPos(a.data.start) || endPos(b.data.end) !== endPos(a.data.end))) kinds.push("moved");
    if (!same(b.style, a.style)) kinds.push("restyled");
    if (b.text !== a.text || b.name !== a.name) kinds.push("relabelled");
    if (a.type === "connector") {
      const end = (x) => (x.targetId ? (newOf.get(x.targetId) ?? `old:${x.targetId}`) : null);
      if (end(b.data.start) !== a.data.start.targetId || end(b.data.end) !== a.data.end.targetId) kinds.push("reconnected");
    }
    const otherData = a.type === "connector" ? { ...a.data, start: null, end: null, waypoints: null } : a.data;
    const otherDataBefore = b.type === "connector" ? { ...b.data, start: null, end: null, waypoints: null } : b.data;
    if (a.type !== b.type || !same(b.meta, a.meta) || b.hidden !== a.hidden || b.locked !== a.locked || !same(otherDataBefore, otherData)) kinds.push("changed");
    return kinds;
  };

  const pairOfNew = new Map(pairs.map(([b, a]) => [a.id, b]));
  const entries = [];
  for (const a of after) {
    if (!matchedNew.has(a.id)) {
      entries.push({ id: a.id, kinds: ["added"], before: null, after: a });
      continue;
    }
    const b = pairOfNew.get(a.id);
    const kinds = kindsOf(b, a);
    if (kinds.length) entries.push({ id: a.id, kinds, before: b, after: a });
  }
  for (const b of before) if (!newOf.has(b.id)) entries.push({ id: b.id, kinds: ["removed"], before: b, after: null });
  const counts = Object.fromEntries(DIFF_KINDS.map((k) => [k, entries.filter((e) => e.kinds.includes(k)).length]));
  return { entries, counts };
}

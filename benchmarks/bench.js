import { createEditor } from "../src/engine/editor.js";
import { normalizeElement } from "../src/engine/state/schema.js";
import { moveElements } from "../src/engine/state/operations.js";
import { buildFixture, SCENARIOS } from "./fixtures.js";

const raf = () => new Promise((r) => requestAnimationFrame(r));
const stats = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2) };
};

/** Runs frames, calling step(i) before each, and records rAF intervals and scene render CPU time. */
async function frames(editor, count, step) {
  const intervals = [];
  const render = [];
  let last = await raf();
  for (let i = 0; i < count; i++) {
    step(i);
    const t = await raf();
    intervals.push(t - last);
    render.push(editor.renderer.stats.lastSceneMs + editor.renderer.stats.lastOverlayMs);
    last = t;
  }
  const missed = intervals.filter((x) => x > 1000 / 60 * 1.5).length;
  return { frameInterval: stats(intervals), renderMs: stats(render), missedFrames: missed, visible: editor.renderer.stats.visible };
}

let longTasks = [];
try {
  new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration))).observe({ type: "longtask", buffered: false });
} catch {
  longTasks = null;
}

export async function runScenario(key) {
  const spec = SCENARIOS[key];
  const host = document.getElementById("host");
  host.replaceChildren();
  const t0 = performance.now();
  const doc = buildFixture(spec);
  const buildMs = performance.now() - t0;
  const editor = createEditor(host, { prefs: { grid: "dots" } });
  const registry = editor.registry;
  const t1 = performance.now();
  const elements = doc.elements.map((e) => normalizeElement(e, registry));
  editor.load({ meta: doc.meta, elements, assets: [] }, { fit: false });
  const loadMs = performance.now() - t1;
  const result = { scenario: key, name: spec.name, elements: elements.length, buildMs: +buildMs.toFixed(1), loadMs: +loadMs.toFixed(1) };

  // Sparse view: zoom 1 centered on content (part of the board visible).
  editor.setCamera({ x: editor.renderer.width / 2, y: editor.renderer.height / 2, zoom: 1 });
  await raf();
  await raf();
  if (longTasks) longTasks = [];
  const cam0 = editor.getCamera();
  result.panSparse = await frames(editor, 90, (i) => editor.setCamera({ ...cam0, x: cam0.x + Math.sin(i / 10) * 300, y: cam0.y + Math.cos(i / 13) * 200 }));
  result.zoomSparse = await frames(editor, 60, (i) => editor.setCamera({ ...cam0, zoom: 0.6 + Math.abs(Math.sin(i / 12)) * 1.4 }));
  editor.setCamera(cam0);

  // Dense view: zoom to fit everything.
  editor.fit("all", { animate: false, maxZoom: 1 });
  await raf();
  const cam1 = editor.getCamera();
  result.fitZoom = +cam1.zoom.toFixed(4);
  result.panDense = await frames(editor, 60, (i) => editor.setCamera({ ...cam1, x: cam1.x + Math.sin(i / 10) * 100 }));
  editor.setCamera(cam0);
  await raf();

  // Drag a connected node: preview each frame, then commit once (the real gesture path).
  const nodes = elements.filter((e) => e.type !== "connector" && e.type !== "frame" && e.type !== "freehand");
  const target = nodes.reduce((best, e) => (editor.store.bindingsOf(e.id).size > (best ? editor.store.bindingsOf(best.id).size : -1) ? e : best), null);
  if (target) {
    editor.centerOn({ x: target.x, y: target.y }, { animate: false });
    await raf();
    const start = editor.store.get(target.id);
    result.dragNode = { connectors: editor.store.bindingsOf(target.id).size };
    const drag = await frames(editor, 60, (i) => editor.setPreview(new Map([[target.id, { ...start, x: start.x + i * 3, y: start.y + i * 2 }]])));
    Object.assign(result.dragNode, drag);
    editor.clearPreview();
    const tc = performance.now();
    editor.transaction("Move", (tx) => moveElements(tx, [target.id], 180, 120));
    result.dragNode.commitMs = +(performance.now() - tc).toFixed(2);
    const tu = performance.now();
    editor.undo();
    result.undoMs = +(performance.now() - tu).toFixed(2);
    const tr = performance.now();
    editor.redo();
    result.redoMs = +(performance.now() - tr).toFixed(2);
  }

  // Hit testing and marquee.
  const vb = editor.viewportWorldBounds();
  const hits = [];
  for (let i = 0; i < 500; i++) {
    const p = { x: vb.minX + ((i * 7919) % 1000) / 1000 * (vb.maxX - vb.minX), y: vb.minY + ((i * 104729) % 1000) / 1000 * (vb.maxY - vb.minY) };
    const th = performance.now();
    editor.hitTest(p);
    hits.push(performance.now() - th);
  }
  result.hitTestMs = stats(hits);
  const tm = performance.now();
  const marquee = editor.elementsInRect(vb, { contain: false });
  result.marquee = { ms: +(performance.now() - tm).toFixed(2), selected: marquee.length };

  // Snapshot and serialization (autosave cost without IndexedDB).
  const ts = performance.now();
  const snap = editor.getSnapshot();
  const json = JSON.stringify(snap);
  result.snapshot = { ms: +(performance.now() - ts).toFixed(1), bytes: json.length };

  // Deferred obstacle-aware routing on very large boards finishes in idle chunks; time it, then
  // measure true idle (no frames should be scheduled once nothing changes).
  const tRefine = performance.now();
  while (editor.scene.pendingRefine.size) await new Promise((r) => setTimeout(r, 20));
  result.routeRefineMs = +(performance.now() - tRefine).toFixed(0);
  await raf();
  const f0 = editor.renderer.stats.frames;
  await new Promise((r) => setTimeout(r, 1000));
  result.idleFramesPerSecond = editor.renderer.stats.frames - f0;
  result.longTasks = longTasks ? { count: longTasks.length, maxMs: longTasks.length ? +Math.max(...longTasks).toFixed(1) : 0 } : "unsupported";
  result.heapMB = performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
  editor.dispose();
  return result;
}

let live = null;

/** Loads a scenario into a live editor and waits until deferred routing is done (steady state). */
export async function prepareInteractive(key) {
  live?.editor.dispose();
  const host = document.getElementById("host");
  host.replaceChildren();
  const editor = createEditor(host, { prefs: { grid: "dots" } });
  const doc = buildFixture(SCENARIOS[key]);
  editor.load({ meta: doc.meta, elements: doc.elements.map((e) => normalizeElement(e, editor.registry)), assets: [] }, { fit: false });
  while (editor.scene.pendingRefine.size) await new Promise((r) => setTimeout(r, 20));
  const nodes = [...editor.store.elements.values()].filter((e) => e.type !== "connector" && e.type !== "frame" && e.type !== "freehand" && !e.parentId);
  nodes.sort((a, b) => editor.store.bindingsOf(b.id).size - editor.store.bindingsOf(a.id).size);
  // The pointer must land on the node itself: connectors paint above shapes and often cross the
  // node's center, and pressing there drags the connector instead (the old benchmark moved 0 px).
  for (const target of nodes.slice(0, 50)) {
    editor.setCamera({ x: 0, y: 0, zoom: 1 });
    editor.centerOn({ x: target.x + target.w / 2, y: target.y + target.h / 2 }, { animate: false });
    await raf();
    await raf();
    let grab = null;
    for (let fy = 0.5; fy > 0.05 && !grab; fy -= 0.1) {
      for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
        for (const y of fy === 0.5 ? [0.5] : [fy, 1 - fy]) {
          const w = { x: target.x + target.w * fx, y: target.y + target.h * y };
          if (editor.hitTest(w)?.el.id === target.id) grab = w;
          if (grab) break;
        }
        if (grab) break;
      }
    }
    if (!grab) continue;
    const p = editor.worldToScreen(grab);
    const r = editor.root.getBoundingClientRect();
    live = { editor, target: target.id, start: { x: target.x, y: target.y }, latencies: [] };
    return { x: r.left + p.x, y: r.top + p.y, target: target.id, connectors: editor.store.bindingsOf(target.id).size, elements: editor.store.elements.size };
  }
  throw new Error(`No node in ${key} can be grabbed directly`);
}

/**
 * Input-to-paint latency: from the pointer event's timestamp to the end of the animation frame
 * that drew it. The listener runs after the editor's own handler (bubbling on window), so its
 * requestAnimationFrame callback runs after the editor's render in the same frame. This measures
 * main-thread work, not display scan-out.
 */
export function startLatency() {
  live.latencies = [];
  live.onMove = (e) => {
    const t = e.timeStamp;
    requestAnimationFrame(() => live.latencies.push(performance.now() - t));
  };
  window.addEventListener("pointermove", live.onMove);
}

export function stopLatency() {
  window.removeEventListener("pointermove", live.onMove);
  const el = live.editor.store.get(live.target);
  return { latencyMs: stats(live.latencies), movedBy: Math.round(Math.hypot(el.x - live.start.x, el.y - live.start.y)) };
}

/** Pans a steady-state board (routing finished) to separate drawing cost from background work. */
export async function panSteady() {
  const editor = live.editor;
  editor.fit("all", { animate: false, maxZoom: 1 });
  await raf();
  const cam = editor.getCamera();
  editor.setCamera({ ...cam, zoom: Math.max(cam.zoom, 1) });
  await raf();
  const c0 = editor.getCamera();
  if (longTasks) longTasks = [];
  const sparse = await frames(editor, 120, (i) => editor.setCamera({ ...c0, x: c0.x + Math.sin(i / 10) * 300, y: c0.y + Math.cos(i / 13) * 200 }));
  return { ...sparse, longTasks: longTasks ? longTasks.length : null };
}

/**
 * Repeated editing on one board: create, move, restyle, delete, undo, redo. Reports heap after a
 * forced collection at checkpoints; a leak shows as steady growth between checkpoints.
 */
export async function runMemory(key, rounds = 4, perRound = 150) {
  await prepareInteractive(key);
  const editor = live.editor;
  const heap = () => {
    window.gc?.();
    return +(performance.memory.usedJSHeapSize / 1048576).toFixed(2);
  };
  const samples = [heap()];
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < perRound; i++) {
      const el = editor.createElement("service", { x: (i % 20) * 40, y: 4000 + r * 40, text: `Temp ${i}` }).value;
      editor.setSelection([el.id]);
      editor.transaction("Move", (tx) => moveElements(tx, [el.id], 30, 10));
      editor.transaction("Style", (tx) => tx.update(el.id, { style: { stroke: i % 2 ? "#e03131" : "#1971c2" } }));
      editor.dispatch("edit.delete");
      editor.undo();
      editor.redo();
      if (i % 10 === 0) await raf();
    }
    await new Promise((res) => setTimeout(res, 50));
    samples.push(heap());
  }
  return { heapMB: samples, history: editor.history.undoStack?.length ?? null, elements: editor.store.elements.size };
}

window.fieldlineBench = { runScenario, SCENARIOS, prepareInteractive, startLatency, stopLatency, panSteady, runMemory, liveEditor: () => live?.editor };
document.title = "Fieldline benchmark ready";

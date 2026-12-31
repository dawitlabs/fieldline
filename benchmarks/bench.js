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

window.fieldlineBench = { runScenario, SCENARIOS };
document.title = "Fieldline benchmark ready";

import { createId } from "../engine/state/ids.js";

/**
 * Coordinates tabs editing boards on the same origin.
 *
 * - Web Locks (when available) give one tab the editing lock per board. A second tab opening the
 *   same board gets read-only access and can ask to take over.
 * - BroadcastChannel announces saves so read-only tabs can refresh, and carries take-over requests.
 * - Neither is trusted for correctness: the repository's saveSeq check refuses stale writes even if
 *   messages are lost or locks are unsupported.
 *
 * This is conflict safety between tabs of one browser profile, not collaboration.
 */
export class TabCoordinator {
  constructor() {
    this.tabId = createId("t_");
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("fieldline") : null;
    this.listeners = new Set();
    this.held = new Map();
    this.channel?.addEventListener("message", (e) => this.#onMessage(e.data));
  }

  get locksSupported() {
    return typeof navigator !== "undefined" && Boolean(navigator.locks?.request);
  }

  #onMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.tabId === this.tabId || typeof msg.type !== "string") return;
    for (const fn of this.listeners) fn(msg);
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  post(msg) {
    this.channel?.postMessage({ ...msg, tabId: this.tabId });
  }

  /**
   * Tries to take the editing lock for a board without waiting.
   * @returns {Promise<boolean>} true when this tab now edits the board
   */
  async acquire(boardId) {
    if (this.held.has(boardId)) return true;
    if (!this.locksSupported) return true;
    return new Promise((resolve) => {
      navigator.locks
        .request(`fieldline:board:${boardId}`, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return undefined;
          }
          return new Promise((release) => {
            this.held.set(boardId, release);
            resolve(true);
          });
        })
        .catch(() => resolve(true));
    });
  }

  /** Waits for the lock (used after asking the owner to release it). */
  async acquireWait(boardId, timeoutMs = 4000) {
    if (!this.locksSupported) return true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await new Promise((resolve, reject) => {
        navigator.locks
          .request(`fieldline:board:${boardId}`, { signal: controller.signal }, () => {
            return new Promise((release) => {
              this.held.set(boardId, release);
              resolve();
            });
          })
          .catch(reject);
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  release(boardId) {
    const release = this.held.get(boardId);
    if (release) {
      this.held.delete(boardId);
      release();
    }
  }

  dispose() {
    for (const id of [...this.held.keys()]) this.release(id);
    this.channel?.close();
    this.listeners.clear();
  }
}

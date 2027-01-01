import { ConflictError, QuotaError } from "./repository.js";

/**
 * Coalesces document changes into sequential saves.
 *
 * - Debounce `delay` after the last edit, but never longer than `maxWait` after the first unsaved one.
 * - One save in flight at a time; edits during a save schedule another, so an older snapshot can
 *   never land after a newer one.
 * - "saved" is reported only for the revision whose transaction completed.
 * - Conflicts and quota errors stop autosave (no retry loop) and keep the in-memory document;
 *   the UI offers retry, download or resolution. Any other failed save is tried again on the
 *   next edit, since it may have been transient.
 *
 * States: saved | pending | saving | error | conflict | temporary
 */
export class SaveQueue {
  constructor({ save, getRevision, onState = () => {}, delay = 400, maxWait = 2000 }) {
    this.saveFn = save;
    this.getRevision = getRevision;
    this.onState = onState;
    this.delay = delay;
    this.maxWait = maxWait;
    this.savedRevision = getRevision();
    this.state = "saved";
    this.error = null;
    this.timer = 0;
    this.firstDirtyAt = 0;
    this.inFlight = null;
    this.stopped = false;
  }

  #set(state, error = null) {
    this.state = state;
    this.error = error;
    this.onState(state, error);
  }

  get dirty() {
    return this.getRevision() !== this.savedRevision;
  }

  /** Called after each committed document change. */
  notify() {
    if (this.stopped) return;
    if (this.state === "conflict" || this.state === "temporary") return;
    // Storage stays full until the user frees space, so each edit would only fail again and re-alert.
    if (this.state === "error" && this.error instanceof QuotaError) return;
    if (!this.dirty) return;
    if (this.state !== "saving") this.#set("pending");
    const now = performance.now();
    if (!this.firstDirtyAt) this.firstDirtyAt = now;
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.delay, this.maxWait - (now - this.firstDirtyAt)));
    this.timer = setTimeout(() => this.flush(), wait);
  }

  /** Saves now if dirty. Resolves when everything up to the current revision is persisted or failed. */
  async flush() {
    clearTimeout(this.timer);
    if (this.stopped) return;
    if (this.inFlight) {
      await this.inFlight;
      if (this.dirty && this.state !== "conflict" && this.state !== "error") return this.flush();
      return;
    }
    if (!this.dirty) {
      if (this.state === "pending") this.#set("saved");
      return;
    }
    const revision = this.getRevision();
    this.firstDirtyAt = 0;
    this.#set("saving");
    this.inFlight = (async () => {
      try {
        await this.saveFn();
        this.savedRevision = revision;
        if (this.dirty) {
          this.#set("pending");
          this.timer = setTimeout(() => this.flush(), this.delay);
        } else this.#set("saved");
      } catch (error) {
        if (error instanceof ConflictError) this.#set("conflict", error);
        else this.#set("error", error instanceof QuotaError ? error : new Error(`Could not save: ${error?.message ?? error}`));
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  /** Clears an error and tries again (user-initiated). */
  retry() {
    if (this.state === "error") {
      this.#set("pending");
      return this.flush();
    }
    return Promise.resolve();
  }

  /** Marks the current revision as persisted (after load, or after a conflict was resolved by reloading). */
  reset() {
    clearTimeout(this.timer);
    this.savedRevision = this.getRevision();
    this.firstDirtyAt = 0;
    this.#set("saved");
  }

  setTemporary(error) {
    clearTimeout(this.timer);
    this.#set("temporary", error);
  }

  stop() {
    clearTimeout(this.timer);
    this.stopped = true;
  }
}

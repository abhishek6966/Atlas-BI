// Back navigation for the hash router. No React or DOM imports here so it can be unit-tested.

/** The logical parent of an in-app hash path: dashboard → project overview → All projects (null on the home page). */
export function parentPath(path: string): string | null {
  const p = ("/" + path.replace(/^#/, "").split(/[?#]/)[0]).replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  if (p === "/") return null;
  let m = p.match(/^\/p\/([^/]+)\/dashboards\/[^/]+$/);
  if (m) return `/p/${m[1]}`;
  m = p.match(/^\/p\/([^/]+)\/(sources|pipelines)\/[^/]+$/);
  if (m) return `/p/${m[1]}/${m[2]}`;
  m = p.match(/^\/p\/([^/]+)\/.+/);
  if (m) return `/p/${m[1]}`;
  m = p.match(/^\/report\/([^/]+)/);
  if (m) return `/p/${m[1]}`;
  return "/";
}

/**
 * Tracks the depth of in-app history. Every entry the app creates is stamped with its index in
 * history.state, so "can I go back?" is index > 0 and stays right across back/forward and reloads.
 */
export class NavTracker {
  idx = 0;
  /** Called after every location change with the current history.state (null for a brand new entry). */
  observe(state: { atlasIdx?: number } | null): { idx: number; stamp: boolean } {
    if (state && typeof state.atlasIdx === "number") {
      this.idx = state.atlasIdx;
      return { idx: this.idx, stamp: false };
    }
    // a new entry made by following a link (or the first load)
    this.idx = this.first ? 0 : this.idx + 1;
    this.first = false;
    return { idx: this.idx, stamp: true };
  }
  private first = true;
  get canGoBack() {
    return this.idx > 0;
  }
}

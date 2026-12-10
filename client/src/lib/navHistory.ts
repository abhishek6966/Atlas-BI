import { useSyncExternalStore } from "react";
import { NavTracker, parentPath } from "./backNav";

const tracker = new NavTracker();
const listeners = new Set<() => void>();
let started = false;
let version = 0;

function sync() {
  const r = tracker.observe(window.history.state);
  if (r.stamp) window.history.replaceState({ ...(window.history.state || {}), atlasIdx: r.idx }, "");
  version++;
  listeners.forEach((l) => l());
}

export function currentPath() {
  return window.location.hash.replace(/^#/, "") || "/";
}

/** Step back in app history, or go to the logical parent when this is the first page of the session. */
export function goBack() {
  if (tracker.canGoBack) {
    window.history.back();
    return;
  }
  const parent = parentPath(currentPath());
  if (parent) window.location.hash = parent;
}

export function canGoBack() {
  return tracker.canGoBack || parentPath(currentPath()) !== null;
}

/** Install once: tracks history depth, Alt+Left, and a hook for the desktop app's mouse back button. */
export function startNavHistory() {
  if (started || typeof window === "undefined") return;
  started = true;
  sync();
  window.addEventListener("hashchange", sync);
  window.addEventListener("popstate", sync);
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft") {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (!canGoBack()) return;
      e.preventDefault();
      goBack();
    }
  });
  // The Electron main process calls this for the mouse back button (Windows "browser-backward").
  (window as unknown as { __atlasBack?: () => void }).__atlasBack = goBack;
}

export function useCanGoBack() {
  startNavHistory();
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return canGoBack();
}

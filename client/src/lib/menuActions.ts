// Where each desktop menu action goes, given the current hash path. Pure, so it is unit-tested.
export type MenuAction =
  | "new-project" | "new-analysis" | "home" | "export-pdf" | "export-html" | "project-folder" | "settings"
  | "ask" | "toggle-sidebar" | "back" | "forward" | "ai-key";

export type MenuPlan =
  | { kind: "nav"; to: string; then?: "focus-ask" }
  | { kind: "event"; name: string }
  | { kind: "export"; format: "pdf" | "html"; pid: string; dashboardId?: string }
  | { kind: "history"; dir: "back" | "forward" }
  | { kind: "none"; reason: string };

export function projectOf(path: string): { pid: string; rest: string } | null {
  const m = path.replace(/^#/, "").split("?")[0].match(/^\/(?:p|report)\/([^/]+)(\/.*)?$/);
  return m ? { pid: decodeURIComponent(m[1]), rest: m[2] || "/" } : null;
}

export function planMenuAction(action: string, path: string): MenuPlan {
  const p = projectOf(path);
  const inProject = (f: (pid: string, rest: string) => MenuPlan): MenuPlan => (p ? f(p.pid, p.rest) : { kind: "none", reason: "Open a project first." });
  switch (action) {
    case "new-project": return { kind: "nav", to: "/new" };
    case "new-analysis": return { kind: "nav", to: p ? `/new/${p.pid}` : "/new" };
    case "home": return { kind: "nav", to: "/" };
    case "ai-key": return { kind: "nav", to: p ? `/p/${p.pid}/ai` : "/ai" };
    case "settings": return { kind: "nav", to: p ? `/p/${p.pid}/settings` : "/ai" };
    case "project-folder": return inProject((pid) => ({ kind: "nav", to: `/p/${pid}/files` }));
    case "ask": return inProject((pid, rest) => (rest.startsWith("/ask") ? { kind: "event", name: "atlas:focus-ask" } : { kind: "nav", to: `/p/${pid}/ask`, then: "focus-ask" }));
    case "toggle-sidebar": return { kind: "event", name: "atlas:toggle-sidebar" };
    case "back": return { kind: "history", dir: "back" };
    case "forward": return { kind: "history", dir: "forward" };
    case "export-pdf":
    case "export-html":
      return inProject((pid, rest) => {
        const d = rest.match(/^\/dashboards\/([^/]+)/);
        return { kind: "export", format: action === "export-pdf" ? "pdf" : "html", pid, dashboardId: d ? decodeURIComponent(d[1]) : undefined };
      });
    default: return { kind: "none", reason: "" };
  }
}

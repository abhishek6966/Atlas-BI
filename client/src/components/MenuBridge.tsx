import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { toast } from "@/hooks/use-toast";
import { goBack } from "@/lib/navHistory";
import { downloadReport } from "@/lib/report";
import { api, apiUrl } from "@/lib/api";
import { planMenuAction } from "@/lib/menuActions";

declare global {
  interface Window {
    atlasDesktop?: {
      saveReportPdf?: (opts: { hash: string; fileName: string; size: "a4" | "letter" }) => Promise<{ ok: boolean; path?: string; error?: string }>;
      saveHtmlPdf?: (opts: { html: string; fileName: string; size?: "a4" | "letter" }) => Promise<{ ok: boolean; path?: string; error?: string }>;
      onMenu?: (cb: (msg: { action: string }) => void) => () => void;
    };
  }
}

/** The page that handles an export itself (Ask) calls preventDefault on this event. */
export const EXPORT_EVENT = "atlas:menu-export";

/** Wires the desktop menu (File, Edit, View, Help) and the matching browser shortcuts to the app. */
export function MenuBridge() {
  const [loc, nav] = useLocation();
  const locRef = useRef(loc);
  locRef.current = loc;
  useEffect(() => {
    const run = async (action: string) => {
      const plan = planMenuAction(action, locRef.current);
      try {
        if (plan.kind === "nav") {
          nav(plan.to);
          if (plan.then === "focus-ask") setTimeout(() => window.dispatchEvent(new Event("atlas:focus-ask")), 150);
        } else if (plan.kind === "event") window.dispatchEvent(new Event(plan.name));
        else if (plan.kind === "history") (plan.dir === "back" ? goBack() : window.history.forward());
        else if (plan.kind === "export") {
          const ev = new CustomEvent(EXPORT_EVENT, { detail: { format: plan.format }, cancelable: true });
          if (!window.dispatchEvent(ev)) return; // the page exported its own view
          let dashId = plan.dashboardId;
          if (plan.format === "html") {
            if (!dashId) {
              const ds: any[] = await api("GET", `/api/ws/${plan.pid}/dashboards`);
              dashId = [...ds].sort((a, b) => (a.order ?? 99) - (b.order ?? 99))[0]?.id;
            }
            if (!dashId) return void toast({ title: "Nothing to export yet", description: "This project has no dashboards." });
            window.open(apiUrl(`/api/ws/${plan.pid}/dashboards/${dashId}/export`), "_blank", "noopener");
          } else {
            const saved = await downloadReport(plan.pid, document.title || "Atlas BI report", dashId);
            if (saved) toast({ title: "PDF report saved", description: saved });
          }
        } else if (plan.reason) toast({ title: plan.reason });
      } catch (e: any) {
        toast({ title: "That did not work", description: String(e?.message || e), variant: "destructive" });
      }
    };
    const off = window.atlasDesktop?.onMenu?.((m) => run(String(m?.action || "")));
    // In a browser there is no menu: Ctrl+K opens Ask (Ctrl+B is handled by the sidebar).
    const key = (e: KeyboardEvent) => {
      if (window.atlasDesktop?.onMenu) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); run("ask"); }
    };
    window.addEventListener("keydown", key);
    return () => { off?.(); window.removeEventListener("keydown", key); };
  }, [nav]);
  return null;
}

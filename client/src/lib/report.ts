// Downloading the PDF report.
//  - Desktop app: the Electron preload exposes atlasDesktop.saveReportPdf, which
//    renders the report off-screen and writes a real PDF via printToPDF.
//  - Browser: open the print-optimised report in a new tab; it opens the print
//    dialog by itself once every chart has rendered ("Save as PDF").

export type PaperSize = "a4" | "letter";

declare global {
  const __APP_VERSION__: string;
  interface Window {
    atlasDesktop?: { saveReportPdf?: (opts: { hash: string; fileName: string; size: PaperSize }) => Promise<{ ok: boolean; path?: string; error?: string }> };
    __atlasReportReady?: boolean;
  }
}

/** Default paper: Letter in the US and Canada, A4 everywhere else. */
export function defaultPaper(): PaperSize {
  const loc = (typeof navigator !== "undefined" && (navigator.language || "")) || "";
  return /-(US|CA|PH|MX)$/i.test(loc) ? "letter" : "a4";
}

/** "?size=a4&print=1#/report/<ws>/<dashboard>": options in the query, route in the hash. */
export const reportHash = (wsId: string, dashboardId?: string, size: PaperSize = defaultPaper(), mode: "print" | "pdf" = "print") =>
  `?size=${size}&${mode}=1#/report/${encodeURIComponent(wsId)}${dashboardId ? `/${encodeURIComponent(dashboardId)}` : ""}`;

export const reportFileName = (title: string) =>
  `${(title || "Atlas BI report").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)}.pdf`;

export async function downloadReport(wsId: string, title: string, dashboardId?: string): Promise<string | null> {
  const size = defaultPaper();
  const desk = window.atlasDesktop?.saveReportPdf;
  if (desk) {
    const r = await desk({ hash: reportHash(wsId, dashboardId, size, "pdf"), fileName: reportFileName(title), size });
    if (!r.ok && r.error) throw new Error(r.error);
    return r.ok ? r.path || null : null;
  }
  window.open(`${window.location.pathname}${reportHash(wsId, dashboardId, size, "print")}`, "_blank", "noopener");
  return null;
}

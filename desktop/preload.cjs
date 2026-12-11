// Exposes the few desktop-only actions to the web app. Nothing else from
// Node or Electron is reachable from the page (contextIsolation stays on).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atlasDesktop", {
  /** Render the print report off-screen and save it as a PDF (asks where). */
  saveReportPdf: (opts) => ipcRenderer.invoke("atlas:save-report-pdf", opts),
  /** Print a self-contained HTML page (an Ask answer) to a PDF file (asks where). */
  saveHtmlPdf: (opts) => ipcRenderer.invoke("atlas:save-html-pdf", opts),
  /** Application menu clicks (File, Edit, View, Help) → callback({ action }). Returns an unsubscribe function. */
  onMenu: (cb) => {
    const fn = (_e, msg) => cb(msg);
    ipcRenderer.on("atlas:menu", fn);
    return () => ipcRenderer.removeListener("atlas:menu", fn);
  },
});

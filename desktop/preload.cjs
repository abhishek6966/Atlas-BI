// Exposes the few desktop-only actions to the web app. Nothing else from
// Node or Electron is reachable from the page (contextIsolation stays on).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atlasDesktop", {
  /** Render the print report off-screen and save it as a PDF (asks where). */
  saveReportPdf: (opts) => ipcRenderer.invoke("atlas:save-report-pdf", opts),
});

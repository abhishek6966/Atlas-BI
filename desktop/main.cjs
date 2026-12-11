// Desktop shell. One local user, data under the OS app-data folder,
// resource limits lifted. Express runs as a child so the window and the
// server shut down together. Packaging leaves the app unpacked: this child
// is plain Node (ELECTRON_RUN_AS_NODE) and cannot read an asar archive.
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { setupAutoUpdate } = require("./updater.cjs");
const { buildMenu } = require("./menu.cjs");

if (process.env.ATLAS_ELECTRON_SHOT || process.env.ATLAS_ELECTRON_PDF) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
}

const port = process.env.PORT || "5000";

function appRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, "app");
  return path.resolve(__dirname, "..");
}

function tesseractDir() {
  const bundled = path.join(process.resourcesPath || "", "tesseract");
  const dev = path.join(__dirname, "vendor", "tesseract");
  for (const dir of [bundled, dev]) {
    if (
      fs.existsSync(path.join(dir, "tesseract.exe")) ||
      fs.existsSync(path.join(dir, "tesseract"))
    )
      return dir;
  }
  return "";
}

function popplerBinDir() {
  const bundled = path.join(
    process.resourcesPath || "",
    "poppler",
    "Library",
    "bin",
  );
  const dev = path.join(__dirname, "vendor", "poppler", "Library", "bin");
  for (const dir of [bundled, dev]) {
    if (
      fs.existsSync(path.join(dir, "pdftotext.exe")) ||
      fs.existsSync(path.join(dir, "pdftotext"))
    )
      return dir;
  }
  return "";
}

function startServer() {
  const root = appRoot();
  const server = path.join(root, "dist", "index.cjs");
  const tess = tesseractDir();
  const poppler = popplerBinDir();
  const tessdata =
    tess && fs.existsSync(path.join(tess, "tessdata"))
      ? path.join(tess, "tessdata")
      : "";
  // Windows calls the variable "Path". Reuse the real key so there is only one.
  const pathKey =
    Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "PATH";
  const child = spawn(process.execPath, [server], {
    env: {
      ...process.env,
      [pathKey]: [tess, poppler, process.env[pathKey]]
        .filter(Boolean)
        .join(path.delimiter),
      ...(tessdata ? { TESSDATA_PREFIX: tessdata + path.sep } : {}),
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      PORT: String(port),
      ATLAS_DESKTOP: "1",
      ATLAS_SINGLE_USER: "1",
      ATLAS_PUBLIC: "0",
      ATLAS_SEED_DEMO: process.env.ATLAS_SEED_DEMO || "0",
      ATLAS_ALLOW_PRIVATE_AI: "1",
      ATLAS_DATA_DIR: path.join(app.getPath("userData"), "atlas-data"),
      ATLAS_MAX_UPLOAD_MB: process.env.ATLAS_MAX_UPLOAD_MB || "1024",
      ATLAS_OCR_MAX_PAGES: process.env.ATLAS_OCR_MAX_PAGES || "80",
      ATLAS_MAX_MODEL_ROWS: process.env.ATLAS_MAX_MODEL_ROWS || "100000",
    },
    cwd: root,
    stdio: "inherit",
  });
  child.on("exit", (code) => {
    if (code) app.quit();
  });
  return child;
}

function waitForServer() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const req = http.get(`http://127.0.0.1:${port}/`, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - started > 45000)
          reject(new Error("Atlas did not start."));
        else setTimeout(tick, 300);
      });
    };
    tick();
  });
}

// "Download PDF report": load the print view in a hidden window, wait until
// every chart has rendered, then printToPDF straight to the file the user picks.
const REPORT_HASH = /^\?size=(a4|letter)&pdf=1#\/report\/[\w%-]+(\/[\w%-]+)?$/;

async function renderReportPdf(hash, size, filePath) {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 1400,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    await win.loadURL(`http://127.0.0.1:${port}/${hash}`);
    const started = Date.now();
    // The report sets window.__atlasReportReady once data, fonts, maps and charts are done.
    while (
      !(await win.webContents.executeJavaScript(
        "window.__atlasReportReady === true",
      ))
    ) {
      if (Date.now() - started > 120000)
        throw new Error("The report took too long to render.");
      await new Promise((r) => setTimeout(r, 250));
    }
    const header = await win.webContents.executeJavaScript("document.title");
    const esc = (t) =>
      String(t).replace(
        /[&<>"]/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
      );
    const font =
      "font-family:system-ui,sans-serif;font-size:7.5px;color:#6b7280;width:100%;padding:0 12mm;display:flex;justify-content:space-between";
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: size === "letter" ? "Letter" : "A4",
      displayHeaderFooter: true,
      headerTemplate: `<div style="${font}"><span>${esc(header)}</span><span>Atlas BI report</span></div>`,
      footerTemplate: `<div style="${font}"><span>Generated ${esc(new Date().toLocaleString())}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    });
    fs.writeFileSync(filePath, pdf);
    return filePath;
  } finally {
    win.destroy();
  }
}

function registerPdfExport(parent) {
  ipcMain.handle("atlas:save-report-pdf", async (_e, opts) => {
    const hash = String(opts?.hash || "");
    // Only the app's own report route, on the local server.
    if (!REPORT_HASH.test(hash))
      return { ok: false, error: "Not a report address." };
    const size = opts?.size === "letter" ? "letter" : "a4";
    const safeName = String(opts?.fileName || "Atlas BI report.pdf")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .slice(0, 140);
    const pick = await dialog.showSaveDialog(parent, {
      title: "Save PDF report",
      defaultPath: path.join(
        app.getPath("downloads"),
        safeName.endsWith(".pdf") ? safeName : `${safeName}.pdf`,
      ),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false };
    try {
      return {
        ok: true,
        path: await renderReportPdf(hash, size, pick.filePath),
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
}

// "Download PDF" for an Ask answer (or any self-contained HTML the page builds): print it off-screen.
function registerHtmlPdf(parent) {
  ipcMain.handle("atlas:save-html-pdf", async (_e, opts) => {
    const html = String(opts?.html || "");
    if (!html || html.length > 40 * 1024 * 1024) return { ok: false, error: "Nothing to save." };
    const safeName = String(opts?.fileName || "Atlas BI answer.pdf").replace(/[\\/:*?"<>|]+/g, " ").slice(0, 140);
    const pick = await dialog.showSaveDialog(parent, {
      title: "Save PDF",
      defaultPath: path.join(app.getPath("downloads"), safeName.endsWith(".pdf") ? safeName : `${safeName}.pdf`),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false };
    const tmp = path.join(app.getPath("temp"), `atlas-print-${Date.now()}.html`);
    const win = new BrowserWindow({ show: false, width: 1000, height: 1400, webPreferences: { contextIsolation: true, nodeIntegration: false, javascript: false } });
    try {
      fs.writeFileSync(tmp, html);
      await win.loadFile(tmp);
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: opts?.size === "letter" ? "Letter" : "A4", margins: { marginType: "default" } });
      fs.writeFileSync(pick.filePath, pdf);
      return { ok: true, path: pick.filePath };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    } finally {
      win.destroy();
      fs.rm(tmp, { force: true }, () => {});
    }
  });
}

app.whenReady().then(async () => {
  const child = startServer();
  app.on("before-quit", () => child.kill());
  await waitForServer();
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    show: true,
    title: "Atlas BI",
    // Shipped in the app folder (electron-builder `files`: desktop/icons/**).
    icon: path.join(
      __dirname,
      "icons",
      process.platform === "win32" ? "icon.ico" : "icon.png",
    ),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  // Mouse back button (Windows "browser-backward"): same as the in-app Back button.
  win.on("app-command", (_e, cmd) => {
    if (cmd === "browser-backward") win.webContents.executeJavaScript("window.__atlasBack && window.__atlasBack()").catch(() => {});
  });
  registerPdfExport(win);
  registerHtmlPdf(win);
  // File / Edit / View / Window / Help with Atlas actions (sent to the page over "atlas:menu").
  let updater = null;
  buildMenu(() => win, {
    dataDir: path.join(app.getPath("userData"), "atlas-data"),
    checkUpdates: () => (updater ? (updater.check(true), true) : false),
  });
  // Installed Windows build only; a no-op for the portable exe and for development.
  updater = setupAutoUpdate(() => win);
  await win.loadURL(`http://127.0.0.1:${port}/`);
  // Smoke test for packaging: ATLAS_ELECTRON_PDF=<file> saves the first project's report and quits.
  if (process.env.ATLAS_ELECTRON_PDF) {
    let list = [];
    for (let i = 0; i < 240 && !list.length; i++) {
      list = await (
        await fetch(`http://127.0.0.1:${port}/api/workspaces`)
      )
        .json()
        .catch(() => []);
      if (!list.length) await new Promise((r) => setTimeout(r, 500));
    }
    if (list[0])
      await renderReportPdf(
        `?size=a4&pdf=1#/report/${list[0].id}`,
        "a4",
        process.env.ATLAS_ELECTRON_PDF,
      );
    app.quit();
    return;
  }
  if (process.env.ATLAS_ELECTRON_SHOT) {
    await new Promise((r) => setTimeout(r, 1200));
    const image = await win.capturePage();
    fs.writeFileSync(process.env.ATLAS_ELECTRON_SHOT, image.toPNG());
    app.quit();
  }
});

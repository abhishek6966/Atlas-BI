// Desktop shell. One local user, data under the OS app-data folder,
// resource limits lifted. Express runs as a child so the window and the
// server shut down together. Packaging leaves the app unpacked: this child
// is plain Node (ELECTRON_RUN_AS_NODE) and cannot read an asar archive.
const { app, BrowserWindow } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const http = require("http");

if (process.env.ATLAS_ELECTRON_SHOT) {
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
    if (fs.existsSync(path.join(dir, "tesseract.exe")) || fs.existsSync(path.join(dir, "tesseract"))) return dir;
  }
  return "";
}

function popplerBinDir() {
  const bundled = path.join(process.resourcesPath || "", "poppler", "Library", "bin");
  const dev = path.join(__dirname, "vendor", "poppler", "Library", "bin");
  for (const dir of [bundled, dev]) {
    if (fs.existsSync(path.join(dir, "pdftotext.exe")) || fs.existsSync(path.join(dir, "pdftotext"))) return dir;
  }
  return "";
}

function startServer() {
  const root = appRoot();
  const server = path.join(root, "dist", "index.cjs");
  const tess = tesseractDir();
  const poppler = popplerBinDir();
  const tessdata = tess && fs.existsSync(path.join(tess, "tessdata")) ? path.join(tess, "tessdata") : "";
  // Windows calls the variable "Path". Reuse the real key so there is only one.
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "PATH";
  const child = spawn(process.execPath, [server], {
    env: {
      ...process.env,
      [pathKey]: [tess, poppler, process.env[pathKey]].filter(Boolean).join(path.delimiter),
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
        if (Date.now() - started > 45000) reject(new Error("Atlas did not start."));
        else setTimeout(tick, 300);
      });
    };
    tick();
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
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  await win.loadURL(`http://127.0.0.1:${port}/`);
  if (process.env.ATLAS_ELECTRON_SHOT) {
    await new Promise((r) => setTimeout(r, 1200));
    const image = await win.capturePage();
    fs.writeFileSync(process.env.ATLAS_ELECTRON_SHOT, image.toPNG());
    app.quit();
  }
});

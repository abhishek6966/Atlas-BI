// Fetches the 64-bit Windows OCR and PDF tools and copies only what Atlas BI needs:
//   Tesseract (Apache-2.0, UB Mannheim build) -> desktop/vendor/tesseract
//   Poppler   (GPL-2.0-or-later, runs as separate .exe programs; the licence text
//              and source link are shipped next to it) -> desktop/vendor/poppler
// It needs no Chocolatey and no winget.
//
// Run:  node desktop/bundle-tesseract.cjs
// Needs 7-Zip (7z, 7zz) on the machine. GitHub's Windows runners already have it.
// If 7-Zip is missing on Windows, the installer itself is run silently instead.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const VERSION = "5.4.0.20240606";
const URL = `https://github.com/UB-Mannheim/tesseract/releases/download/v${VERSION}/tesseract-ocr-w64-setup-${VERSION}.exe`;
const SHA256 = "c885fff6998e0608ba4bb8ab51436e1c6775c2bafc2559a19b423e18678b60c9";

const POPPLER_VERSION = "26.02.0-0";
const POPPLER_URL = `https://github.com/oschwartz10612/poppler-windows/releases/download/v${POPPLER_VERSION}/Release-${POPPLER_VERSION}.zip`;
const POPPLER_SHA256 = "993e4a94376ed712fafc7058d724ea0b943d118bbd2305cd9ed55174eb85cda5";

const root = path.resolve(__dirname, "..");
const dest = path.join(root, "desktop", "vendor", "tesseract");
const popplerDest = path.join(root, "desktop", "vendor", "poppler");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-tess-"));
const installer = path.join(work, "tesseract-setup.exe");
const unpacked = path.join(work, "unpacked");

function find7z() {
  const names = process.platform === "win32" ? ["7z.exe", "7zz.exe"] : ["7z", "7zz", "7za"];
  const fixed = [
    process.env.SEVENZIP,
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
  ].filter(Boolean);
  for (const f of fixed) if (fs.existsSync(f)) return f;
  for (const n of names) {
    const r = spawnSync(n, ["i"], { stdio: "ignore" });
    if (!r.error) return n;
  }
  return null;
}

async function download(url, sha256, file) {
  console.log(`Downloading ${url}`);
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const sum = crypto.createHash("sha256").update(buf).digest("hex");
      if (sum !== sha256) throw new Error(`checksum mismatch (got ${sum})`);
      fs.writeFileSync(file, buf);
      return;
    } catch (e) {
      lastErr = e;
      console.log(`Download attempt ${attempt} failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  throw lastErr;
}

function unpack() {
  fs.mkdirSync(unpacked, { recursive: true });
  const z = find7z();
  if (z) {
    console.log(`Extracting with ${z}`);
    const r = spawnSync(z, ["x", "-y", `-o${unpacked}`, installer], { stdio: "inherit" });
    // 7-Zip exits with 1 for harmless warnings, which this installer always raises.
    if ((r.status === 0 || r.status === 1) && fs.existsSync(path.join(unpacked, "tesseract.exe"))) return;
    console.log("7-Zip could not unpack the installer.");
  }
  if (process.platform !== "win32") throw new Error("Install 7-Zip (7z) and run again.");
  console.log("Running the installer silently instead.");
  // /D must be the last argument and must not be quoted.
  const r = spawnSync(installer, ["/S", `/D=${unpacked}`], { stdio: "inherit", windowsVerbatimArguments: true });
  if (r.status !== 0) throw new Error(`Installer exited with ${r.status}`);
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

async function bundleTesseract() {
  await download(URL, SHA256, installer);
  unpack();
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(unpacked)) {
    if (f === "tesseract.exe" || /\.dll$/i.test(f)) copy(path.join(unpacked, f), path.join(dest, f));
  }
  for (const f of ["configs", "tessconfigs", "eng.traineddata", "osd.traineddata", "pdf.ttf"]) {
    const from = path.join(unpacked, "tessdata", f);
    if (fs.existsSync(from)) copy(from, path.join(dest, "tessdata", f));
  }
  const lic = path.join(unpacked, "doc", "LICENSE");
  if (fs.existsSync(lic)) copy(lic, path.join(dest, "LICENSE-tesseract.txt"));
  for (const need of ["tesseract.exe", path.join("tessdata", "eng.traineddata")]) {
    if (!fs.existsSync(path.join(dest, need))) throw new Error(`${need} is missing from the bundle`);
  }
  console.log(`Bundled Tesseract ${VERSION} into ${dest}`);
}

async function bundlePoppler() {
  const zip = path.join(work, "poppler.zip");
  const out = path.join(work, "poppler");
  await download(POPPLER_URL, POPPLER_SHA256, zip);
  const z = find7z();
  if (!z) throw new Error("Install 7-Zip (7z) and run again.");
  fs.mkdirSync(out, { recursive: true });
  const r = spawnSync(z, ["x", "-y", `-o${out}`, zip], { stdio: "inherit" });
  if (r.status !== 0 && r.status !== 1) throw new Error(`7-Zip exited with ${r.status}`);
  const top = fs.readdirSync(out).find((d) => fs.existsSync(path.join(out, d, "Library", "bin", "pdftotext.exe")));
  if (!top) throw new Error("pdftotext.exe was not found in the Poppler download");
  const src = path.join(out, top);
  fs.rmSync(popplerDest, { recursive: true, force: true });
  const bin = path.join(popplerDest, "Library", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const tools = new Set(["pdftotext.exe", "pdfinfo.exe", "pdftoppm.exe", "pdfimages.exe", "pdffonts.exe"]);
  for (const f of fs.readdirSync(path.join(src, "Library", "bin"))) {
    if (/\.dll$/i.test(f) || tools.has(f.toLowerCase())) copy(path.join(src, "Library", "bin", f), path.join(bin, f));
  }
  if (fs.existsSync(path.join(src, "share", "poppler"))) copy(path.join(src, "share", "poppler"), path.join(popplerDest, "share", "poppler"));
  fs.writeFileSync(
    path.join(popplerDest, "README-POPPLER.txt"),
    [
      `Poppler ${POPPLER_VERSION} for Windows (pdftotext, pdfinfo, pdftoppm).`,
      "Poppler is free software under the GNU GPL (version 2 or later). The licence text is in share/poppler/COPYING.gpl2.",
      "Atlas BI runs these programs as separate processes and does not link to them.",
      "Source code: https://poppler.freedesktop.org/  and  https://github.com/oschwartz10612/poppler-windows",
      "",
    ].join("\n"),
  );
  for (const need of ["pdftotext.exe", "pdfinfo.exe", "pdftoppm.exe"]) {
    if (!fs.existsSync(path.join(bin, need))) throw new Error(`${need} is missing from the bundle`);
  }
  console.log(`Bundled Poppler ${POPPLER_VERSION} into ${popplerDest}`);
}

(async () => {
  const failures = [];
  for (const [name, fn] of [["Tesseract", bundleTesseract], ["Poppler", bundlePoppler]]) {
    try {
      await fn();
    } catch (e) {
      failures.push(name);
      console.error(`${name} was not bundled: ${e.message}`);
    }
  }
  fs.rmSync(work, { recursive: true, force: true });
  if (failures.length) {
    console.error(`The app will be built without: ${failures.join(", ")}`);
    process.exit(1);
  }
})();

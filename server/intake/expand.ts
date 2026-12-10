// Unpack a zip in memory, skipping entries that try to leave the folder.
// yauzl aborts the whole archive when it sees one unsafe name, so a single
// bad member would hide the rest. The compressed file is already size-capped
// at upload, and uncompressed bytes are capped again here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { limits } from "../config";

function safePart(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ()]+/g, "_");
  return base.slice(0, 140) || "file";
}

function unsafe(name: string): boolean {
  const norm = name.replace(/\\/g, "/");
  return (
    norm.startsWith("/") ||
    norm.includes("../") ||
    norm.split("/").includes("..")
  );
}

export async function unzipSafe(
  zipPath: string,
): Promise<{ path: string; name: string }[]> {
  const lim = limits();
  const stat = fs.statSync(zipPath);
  if (stat.size > lim.archiveBytes)
    throw new Error(
      `This archive is larger than ${Math.round(lim.archiveBytes / (1024 * 1024))} MB, so it was not opened.`,
    );
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
  } catch {
    throw new Error(
      "This zip archive could not be opened. It may be corrupt or incomplete.",
    );
  }
  const destRoot = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-zip-"));
  const out: { path: string; name: string }[] = [];
  let bytes = 0;
  const names = Object.keys(zip.files);
  for (const name of names) {
    const entry = zip.files[name];
    if (!entry || entry.dir || unsafe(name)) continue;
    if (/(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(name.replace(/\\/g, "/")))
      continue;
    if (out.length >= lim.archiveFiles) break;
    const buf = await entry.async("nodebuffer");
    bytes += buf.length;
    if (bytes > lim.archiveBytes) break;
    const dest = path.join(destRoot, `${out.length}_${safePart(name)}`);
    fs.writeFileSync(dest, buf);
    out.push({ path: dest, name: path.basename(name) });
  }
  if (!out.length)
    throw new Error(
      "The archive was empty or contained no files Atlas could unpack.",
    );
  return out;
}

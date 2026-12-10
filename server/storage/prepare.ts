// Optional restore/sync of the SQLite file. Must run before server/db.ts opens
// the database, which is why index.ts imports this first.
import fs from "node:fs";
import path from "node:path";
import { s3Configured, s3GetFile, s3PutFile } from "./s3";

function dataDir() {
  return process.env.ATLAS_DATA_DIR || path.resolve("atlas-data");
}

export async function prepareStorage() {
  const dir = dataDir();
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  const db = path.join(dir, "atlas.db");
  if (s3Configured() && !fs.existsSync(db)) {
    try {
      const ok = await s3GetFile("db/atlas.db", db);
      if (ok) console.log("[atlas] restored database from object storage");
    } catch (e) {
      console.warn("[atlas] could not restore database:", (e as Error).message);
    }
  }
}

export async function syncDatabase() {
  if (!s3Configured()) return;
  const { backupDatabase, DATA_DIR } = await import("../db");
  const dest = path.join(DATA_DIR, "atlas.db.bak");
  await backupDatabase(dest);
  await s3PutFile("db/atlas.db", dest);
}

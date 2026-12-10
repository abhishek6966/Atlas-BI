// Time and peak RSS for reading a 1,000,000-row CSV. Does not store every row.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-bench-"));
process.env.ATLAS_SEED_DEMO = "0";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-million-"));
const file = path.join(dir, "million.csv");
const out = fs.createWriteStream(file);
out.write("date,customer,amount\n");
const names = ["Acme", "Beta", "Cara", "Dune", "East", "Fern"];
await new Promise<void>((resolve, reject) => {
  let i = 0;
  const write = () => {
    let ok = true;
    while (i < 1_000_000 && ok) {
      const month = String((i % 12) + 1).padStart(2, "0");
      const year = 2020 + Math.floor(i / 12) % 6;
      ok = out.write(`${year}-${month}-15,${names[i % names.length]},${(i % 500) + 1}\n`);
      i++;
    }
    if (i < 1_000_000) out.once("drain", write);
    else out.end(resolve);
  };
  out.on("error", reject);
  write();
});

const { parseFile } = await import("../server/parsers/index.ts");
let peak = process.memoryUsage().rss;
const timer = setInterval(() => {
  const rss = process.memoryUsage().rss;
  if (rss > peak) peak = rss;
}, 50);
const t0 = Date.now();
const result = await parseFile(file, "million.csv");
clearInterval(timer);
const ms = Date.now() - t0;
const rss = process.memoryUsage().rss;
if (rss > peak) peak = rss;
const rows = result.stats?.sourceRows || result.tables[0]?.rows.length || 0;
const sum = result.stats?.sums?.amount;
console.log(JSON.stringify({ ms, peakMb: Math.round(peak / (1024 * 1024)), rssMb: Math.round(rss / (1024 * 1024)), sourceRows: rows, summarized: result.stats?.summarized, sum, buckets: result.tables[0]?.rows.length, warnings: result.warnings }, null, 2));
if (rows !== 1_000_000) process.exit(1);
if (peak > 512 * 1024 * 1024) process.exit(2);

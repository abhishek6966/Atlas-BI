import crypto from "node:crypto";
import fs from "node:fs";

export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(filePath);
    s.on("data", (d) => h.update(d));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}

export function sniffEncoding(filePath: string): BufferEncoding {
  const size = fs.statSync(filePath).size;
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(Math.min(65_536, size));
  fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return "utf16le";
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return "utf16le";
  const utf = buf.toString("utf8");
  if (utf.includes("\uFFFD")) return "latin1";
  return "utf8";
}

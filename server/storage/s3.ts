// Optional S3-compatible blob store (AWS S3, Cloudflare R2, MinIO).
// Used to keep the SQLite database and originals across an ephemeral disk.
// No-op unless S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are set.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

export function s3Configured(): boolean {
  return !!(
    process.env.S3_BUCKET &&
    process.env.S3_ENDPOINT &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY
  );
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function signingKey(
  secret: string,
  dateStamp: string,
  region: string,
): Buffer {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

async function signedRequest(
  method: string,
  key: string,
  body?: Buffer,
): Promise<{ status: number; body: Buffer }> {
  const endpoint = new URL(process.env.S3_ENDPOINT || "");
  const bucket = process.env.S3_BUCKET || "";
  const region = process.env.S3_REGION || "auto";
  const host = endpoint.host;
  const path = `/${bucket}/${encodeKey(key)}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256(body || "");
  const headers: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (body) headers["content-length"] = String(body.length);
  const signedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = signedHeaderNames
    .map((h) => `${h}:${headers[h].trim()}\n`)
    .join("");
  const canonical = [
    method,
    path,
    "",
    canonicalHeaders,
    signedHeaderNames.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256(canonical),
  ].join("\n");
  const sig = crypto
    .createHmac(
      "sha256",
      signingKey(process.env.S3_SECRET_ACCESS_KEY || "", dateStamp, region),
    )
    .update(stringToSign)
    .digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${process.env.S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaderNames.join(";")}, Signature=${sig}`;
  const lib = endpoint.protocol === "http:" ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: endpoint.protocol,
        hostname: endpoint.hostname,
        port: endpoint.port || undefined,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

export async function s3PutFile(key: string, filePath: string): Promise<void> {
  if (!s3Configured()) return;
  const body = fs.readFileSync(filePath);
  const res = await signedRequest("PUT", key, body);
  if (res.status >= 300)
    throw new Error(`Object storage upload failed (${res.status}).`);
}

export async function s3GetFile(key: string, dest: string): Promise<boolean> {
  if (!s3Configured()) return false;
  const res = await signedRequest("GET", key);
  if (res.status === 404) return false;
  if (res.status >= 300)
    throw new Error(`Object storage download failed (${res.status}).`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, res.body);
  return true;
}

// Envelope encryption for customer API keys. Each secret gets its own random
// data key (DEK); the DEK is wrapped by a master key (KEK). In production the
// KEK lives in a KMS/HSM (AWS KMS, GCP KMS, Azure Key Vault, OpenBao); here it
// comes from ATLAS_MASTER_KEY or a 0600 key file. Plaintext keys are never
// logged, never returned by the API and only exist in memory during a call.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";

function loadKek(): Buffer {
  if (process.env.ATLAS_MASTER_KEY) return crypto.createHash("sha256").update(process.env.ATLAS_MASTER_KEY).digest();
  const file = path.join(DATA_DIR, "master.key");
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
}
const KEK = loadKek();

function seal(key: Buffer, plaintext: Buffer, aad: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: iv.toString("base64"), ct: ct.toString("base64"), tag: c.getAuthTag().toString("base64") };
}
function open(key: Buffer, box: { iv: string; ct: string; tag: string }, aad: string) {
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(box.ct, "base64")), d.final()]);
}

/** aad binds the ciphertext to its workspace + connection so it cannot be swapped between tenants. */
export function encryptSecret(plaintext: string, aad: string): string {
  const dek = crypto.randomBytes(32);
  const data = seal(dek, Buffer.from(plaintext, "utf8"), aad);
  const wrapped = seal(KEK, dek, aad);
  return JSON.stringify({ v: 1, data, wrapped });
}

export function decryptSecret(blob: string, aad: string): string {
  const { data, wrapped } = JSON.parse(blob);
  const dek = open(KEK, wrapped, aad);
  return open(dek, data, aad).toString("utf8");
}

export function keyHint(key: string) {
  const k = key.trim();
  if (!k) return "(no key)";
  const prefix = k.match(/^[A-Za-z]+[-_](?:[a-z]+[-_])?/)?.[0] || k.slice(0, 3);
  return `${prefix.slice(0, 10)}…${k.slice(-4)}`;
}

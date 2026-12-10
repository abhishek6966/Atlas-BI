// Blocks custom AI base URLs that point at the cloud metadata service, localhost,
// or other private networks. DNS answers are checked too, so a public name that
// resolves to an internal address is rejected. Redirects are not followed here;
// the caller re-checks every hop.
import dns from "node:dns/promises";
import net from "node:net";

const BLOCK_HOST =
  /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i;
const cache = new Map<string, { at: number; ok: boolean; reason?: string }>();

export function ipBlocked(ip: string): boolean {
  const raw = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (raw.startsWith("::ffff:")) return ipBlocked(raw.slice(7));
  if (net.isIP(raw) === 4) {
    const [a, b] = raw.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIP(raw) === 6) {
    if (raw === "::" || raw === "::1") return true;
    if (raw.startsWith("fe80:")) return true;
    if (raw.startsWith("fc") || raw.startsWith("fd")) return true;
    return false;
  }
  return false;
}

export async function assertPublicHttpUrl(
  raw: string,
  opts?: { allowPrivate?: boolean },
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The AI base URL is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("The AI base URL must start with http:// or https://.");
  if (url.username || url.password)
    throw new Error("The AI base URL cannot include a username or password.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (opts?.allowPrivate) return url;
  const cached = cache.get(host);
  if (cached && Date.now() - cached.at < 30_000) {
    if (!cached.ok)
      throw new Error(cached.reason || "The AI base URL is blocked.");
    return url;
  }
  const deny = (reason: string) => {
    cache.set(host, { at: Date.now(), ok: false, reason });
    throw new Error(reason);
  };
  if (BLOCK_HOST.test(host) || host.endsWith(".local"))
    deny(
      "The AI base URL points at a private or local address, which is blocked.",
    );
  if (net.isIP(host)) {
    if (ipBlocked(host))
      deny(
        "The AI base URL points at a private or local address, which is blocked.",
      );
    cache.set(host, { at: Date.now(), ok: true });
    return url;
  }
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    deny("Could not resolve the AI base URL.");
  }
  if (!addrs!.length || addrs!.some((a) => ipBlocked(a.address)))
    deny(
      "The AI base URL resolves to a private or local address, which is blocked.",
    );
  cache.set(host, { at: Date.now(), ok: true });
  return url;
}

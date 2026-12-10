const buckets = new Map<string, { reset: number; n: number }>();

export function rateLimit(key: string, limit: number, windowMs = 3_600_000) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) {
    b = { reset: now + windowMs, n: 0 };
    buckets.set(key, b);
  }
  b.n += 1;
  if (b.n > limit) {
    const err = new Error(
      "Too many requests. Please wait a while and try again.",
    ) as Error & { status: number };
    err.status = 429;
    throw err;
  }
}

export function resetRateLimits() {
  buckets.clear();
}

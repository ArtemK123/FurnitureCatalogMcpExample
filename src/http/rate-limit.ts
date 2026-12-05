export const REGISTER_LIMIT = 30;
export const REGISTER_WINDOW_MS = 10 * 60_000;
export const MCP_LIMIT = 300;
export const MCP_WINDOW_MS = 60_000;

type Bucket = { start: number; count: number };

export type RateLimiter = {
  allow(key: string, now?: number): boolean;
};

// Fixed window, kept in this process. A restart clears the counts.
export function createFixedWindowLimiter(limit: number, windowMs: number): RateLimiter {
  const buckets = new Map<string, Bucket>();
  return {
    allow(key, now = Date.now()) {
      if (buckets.size > 5_000) {
        for (const [id, bucket] of buckets) {
          if (now - bucket.start >= windowMs) buckets.delete(id);
        }
      }
      const bucket = buckets.get(key);
      if (!bucket || now - bucket.start >= windowMs) {
        buckets.set(key, { start: now, count: 1 });
        return true;
      }
      if (bucket.count >= limit) return false;
      bucket.count += 1;
      return true;
    },
  };
}

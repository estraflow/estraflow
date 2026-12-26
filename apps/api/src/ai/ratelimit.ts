/** In-memory fixed-window rate limits (per API process). Good enough for abuse limits on public endpoints. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private lastSweep = Date.now();
  constructor(private limit: number, private windowMs: number) {}

  /** Count a hit; false when the key is over its limit for this window. */
  hit(key: string, now = Date.now()): boolean {
    if (now - this.lastSweep > this.windowMs) this.sweep(now);
    const h = this.hits.get(key);
    if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return true; }
    h.n++;
    return h.n <= this.limit;
  }
  /** Seconds until the key may try again. */
  retryAfter(key: string, now = Date.now()): number {
    const h = this.hits.get(key); return h ? Math.max(1, Math.ceil((h.reset - now) / 1000)) : 0;
  }
  private sweep(now: number) {
    for (const [k, h] of this.hits) if (h.reset <= now) this.hits.delete(k);
    this.lastSweep = now;
  }
}

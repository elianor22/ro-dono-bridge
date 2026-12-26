import type { IdempotencyStats } from '../types.js';

export interface IdempotencyStoreOptions {
  ttlMs?: number;
  maxSize?: number;
}

/**
 * Bounded in-memory TTL store to prevent replay attacks and duplicate webhook processing
 * without risking unbounded memory growth (OOM).
 */
export class IdempotencyStore {
  readonly #entries = new Map<string, number>();
  readonly #ttlMs: number;
  readonly #maxSize: number;

  constructor({ ttlMs = 86_400_000, maxSize = 5000 }: IdempotencyStoreOptions = {}) {
    this.#ttlMs = ttlMs;
    this.#maxSize = maxSize;
  }

  #pruneExpired(now = Date.now()): void {
    for (const [key, expiresAt] of this.#entries) {
      if (expiresAt <= now) {
        this.#entries.delete(key);
      } else {
        // Map preserves insertion order; with uniform TTL, head entries expire first.
        break;
      }
    }
  }

  has(key: string, now = Date.now()): boolean {
    this.#pruneExpired(now);
    const expiresAt = this.#entries.get(key);
    if (expiresAt === undefined) {
      return false;
    }
    if (expiresAt <= now) {
      this.#entries.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Atomically checks and reserves a key without yielding to the event loop,
   * eliminating TOCTOU race conditions between concurrent duplicate webhooks.
   *
   * @returns true if acquired, false if already present and unexpired
   */
  tryAcquire(key: string, now = Date.now()): boolean {
    this.#pruneExpired(now);
    const existing = this.#entries.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    if (existing !== undefined) {
      this.#entries.delete(key);
    } else if (this.#entries.size >= this.#maxSize) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.#entries.delete(oldestKey);
      }
    }
    this.#entries.set(key, now + this.#ttlMs);
    return true;
  }

  mark(key: string, now = Date.now()): void {
    this.#pruneExpired(now);

    if (this.#entries.has(key)) {
      this.#entries.delete(key);
    } else if (this.#entries.size >= this.#maxSize) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.#entries.delete(oldestKey);
      }
    }

    this.#entries.set(key, now + this.#ttlMs);
  }

  remove(key: string): void {
    this.#entries.delete(key);
  }

  cleanupExpired(now = Date.now()): void {
    this.#pruneExpired(now);
  }

  stats(): IdempotencyStats {
    this.#pruneExpired();
    return {
      size: this.#entries.size,
      maxSize: this.#maxSize,
      ttlMs: this.#ttlMs,
    };
  }
}

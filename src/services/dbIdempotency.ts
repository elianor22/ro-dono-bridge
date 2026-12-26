import type { Knex } from 'knex';
import type { IdempotencyStats } from '../types.js';
import type { IdempotencyStoreOptions } from './idempotency.js';

/**
 * Database-backed anti-replay idempotency store compatible with PostgreSQL (Supabase) and MySQL.
 * Atomic webhook claim + enqueue is executed inside DbDonationQueue.enqueue() in a single transaction.
 */
export class DbIdempotencyStore {
  readonly #db: Knex;
  readonly #ttlMs: number;
  readonly #maxSize: number;

  constructor(db: Knex, { ttlMs = 86_400_000, maxSize = 5000 }: IdempotencyStoreOptions = {}) {
    this.#db = db;
    this.#ttlMs = ttlMs;
    this.#maxSize = maxSize;
  }

  async has(key: string, now = Date.now()): Promise<boolean> {
    const row = await this.#db('idempotency_keys')
      .select('expires_at')
      .where({ id: key })
      .first();

    if (!row) {
      return false;
    }

    if (Number(row.expires_at) <= now) {
      await this.#db('idempotency_keys').where({ id: key }).del();
      return false;
    }

    return true;
  }

  async mark(key: string, now = Date.now()): Promise<void> {
    const [provider = 'unknown'] = key.split(':');
    const expiresAt = now + this.#ttlMs;

    await this.#db('idempotency_keys')
      .insert({
        id: key,
        provider: provider.slice(0, 32),
        expires_at: expiresAt,
        created_at: now,
      })
      .onConflict('id')
      .merge({
        expires_at: expiresAt,
        created_at: now,
      });
  }

  async remove(key: string): Promise<void> {
    await this.#db('idempotency_keys').where({ id: key }).del();
  }

  /**
   * Removes expired idempotency rows and enforces the configured `maxSize` bound.
   */
  async cleanupExpired(now = Date.now()): Promise<void> {
    await this.#db('idempotency_keys').where('expires_at', '<=', now).del();

    const countRow = await this.#db('idempotency_keys').count('* as total').first();
    const total = Number(countRow?.total || 0);
    if (total > this.#maxSize) {
      const overflow = total - this.#maxSize;
      const oldest = await this.#db('idempotency_keys')
        .select('id')
        .orderBy('created_at', 'asc')
        .limit(overflow);

      if (oldest.length > 0) {
        await this.#db('idempotency_keys')
          .whereIn(
            'id',
            oldest.map((row) => row.id)
          )
          .del();
      }
    }
  }

  async stats(now = Date.now()): Promise<IdempotencyStats> {
    const result = await this.#db('idempotency_keys')
      .where('expires_at', '>', now)
      .count('* as total')
      .first();

    return {
      size: Number(result?.total || 0),
      maxSize: this.#maxSize,
      ttlMs: this.#ttlMs,
    };
  }
}

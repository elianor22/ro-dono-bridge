import crypto from 'node:crypto';
import type { Knex } from 'knex';
import type { NormalizedDonation } from '../providers/base.js';
import type {
  AckResult,
  DonationStatus,
  EnqueueOptions,
  LogEntry,
  QueueStatus,
  SecurityLogEntry,
  WaitingDonation,
} from '../types.js';
import { DuplicateDonationError, errorMessage, QueueFullError } from '../utils/errors.js';
import { playerPatterns } from './playerMatch.js';
import { TEST_PROVIDER } from './robloxPublisher.js';

/** `donations` row. BIGINT columns arrive as strings from pg, so always pass them through Number(). */
interface DonationRow {
  id: string;
  provider: string;
  transaction_id: string;
  donor_name: string;
  amount: number | string;
  currency: string;
  message: string;
  status: DonationStatus;
  leased_until: number | string;
  created_at: string;
  received_at: string;
  updated_at: string;
}

interface SecurityLogRow {
  id: string;
  kind: 'security';
  provider: string;
  status: string;
  detail: string;
  created_at: string;
  created_at_ms: number | string;
}

export interface DbDonationQueueOptions {
  maxQueueSize?: number;
  leaseMs?: number;
  retentionDays?: number;
  idempotencyTtlMs?: number;
  maxMemoryAlerts?: number;
}

function isUniqueConstraintError(err: unknown): boolean {
  const dbErr = err as { code?: unknown; errno?: unknown } | null | undefined;
  return dbErr?.code === '23505' || dbErr?.code === 'ER_DUP_ENTRY' || dbErr?.errno === 1062;
}

function securityLogRow(provider: string, status: string, detail: string) {
  const now = Date.now();
  return {
    id: `sec:${now}:${crypto.randomBytes(4).toString('hex')}`,
    kind: 'security',
    provider: String(provider || 'unknown').slice(0, 32),
    status: String(status).slice(0, 32),
    detail: String(detail).slice(0, 200),
    created_at: new Date(now).toISOString(),
    created_at_ms: now,
  };
}

/**
 * Database-backed donation queue supporting PostgreSQL (Supabase) and MySQL 8+ via Knex.
 *
 * Concurrency & Security Guarantees:
 * - Atomic idempotency claim + queue insert inside a single DB transaction (zero TOCTOU race).
 * - `FOR UPDATE SKIP LOCKED` on `poll()` so concurrent Roblox servers never block or double-deliver.
 * - Deterministic sorted `FOR UPDATE` locking on `ack()` to prevent deadlocks and poll/ack races.
 * - Unauthenticated/pre-auth rejections NEVER write to DB (bounded in-memory ring buffer only).
 */
export class DbDonationQueue {
  readonly #db: Knex;
  readonly #maxQueueSize: number;
  readonly #leaseMs: number;
  readonly #retentionMs: number;
  readonly #idempotencyTtlMs: number;
  readonly #maxMemoryAlerts: number;
  readonly #startedAt = Date.now();
  readonly #preAuthAlerts: SecurityLogEntry[] = [];
  #preAuthRejectedCount = 0;

  /**
   * Indicates enqueue() performs atomic idempotency claim + insert inside one transaction.
   */
  readonly handlesIdempotencyAtomically = true;

  constructor(
    db: Knex,
    {
      maxQueueSize = 2000,
      leaseMs = 30_000,
      retentionDays = 30,
      idempotencyTtlMs = 86_400_000,
      maxMemoryAlerts = 200,
    }: DbDonationQueueOptions = {}
  ) {
    this.#db = db;
    this.#maxQueueSize = maxQueueSize;
    this.#leaseMs = leaseMs;
    this.#retentionMs = retentionDays * 86_400_000;
    this.#idempotencyTtlMs = idempotencyTtlMs;
    this.#maxMemoryAlerts = maxMemoryAlerts;
  }

  #pushPreAuthAlert(provider: string, status: string, detail: string): void {
    const now = Date.now();
    this.#preAuthAlerts.unshift({
      kind: 'security',
      id: `memsec:${now}:${crypto.randomBytes(4).toString('hex')}`,
      provider: String(provider || 'unknown').slice(0, 32),
      status,
      detail: String(detail).slice(0, 200),
      timestamp: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    if (this.#preAuthAlerts.length > this.#maxMemoryAlerts) {
      this.#preAuthAlerts.length = this.#maxMemoryAlerts;
    }
  }

  async #insertAuthenticatedSecurityLog(
    provider: string,
    status: string,
    detail: string
  ): Promise<void> {
    try {
      await this.#db('security_logs').insert(securityLogRow(provider, status, detail));
    } catch (err) {
      console.error('[DB Security Log Error]', errorMessage(err));
    }
  }

  /**
   * Atomically claims the idempotency key and enqueues the donation in a single transaction.
   * Rolls back completely if the queue is full so transient 503s remain retryable.
   */
  async enqueue(
    donation: NormalizedDonation,
    { holdMs = 0 }: EnqueueOptions = {},
    now = Date.now()
  ): Promise<void> {
    try {
      await this.#db.transaction(async (trx) => {
        // 1. Atomic idempotency claim (prevents TOCTOU race across replicas)
        const existingKey = await trx('idempotency_keys')
          .select('expires_at')
          .where({ id: donation.id })
          .forUpdate()
          .first();

        if (existingKey && Number(existingKey.expires_at) > now) {
          throw new DuplicateDonationError(donation.id);
        }

        const expiresAt = now + this.#idempotencyTtlMs;
        if (existingKey) {
          await trx('idempotency_keys').where({ id: donation.id }).update({
            expires_at: expiresAt,
            created_at: now,
          });
        } else {
          await trx('idempotency_keys').insert({
            id: donation.id,
            provider: donation.provider,
            expires_at: expiresAt,
            created_at: now,
          });
        }

        // 2. Enforce queue capacity before inserting donation
        const countRow = await trx('donations')
          .whereIn('status', ['queued', 'in_flight'])
          .count('* as total')
          .first();

        if (Number(countRow?.total || 0) >= this.#maxQueueSize) {
          throw new QueueFullError();
        }

        // 3. Insert donation (also guarded by PK + UNIQUE (provider, transaction_id))
        await trx('donations').insert({
          id: donation.id,
          provider: donation.provider,
          transaction_id: donation.transactionId,
          donor_name: donation.donorName,
          amount: donation.amount,
          currency: donation.currency,
          message: donation.message,
          status: holdMs > 0 ? 'in_flight' : 'queued',
          leased_until: holdMs > 0 ? now + holdMs : 0,
          created_at: donation.createdAt,
          received_at: donation.receivedAt,
          updated_at: donation.receivedAt,
        });
      });
    } catch (err) {
      if (err instanceof QueueFullError) {
        await this.#insertAuthenticatedSecurityLog(
          donation.provider,
          'rejected_queue_full',
          'Antrean penuh, donasi tidak tersimpan'
        );
        throw err;
      }
      if (err instanceof DuplicateDonationError || isUniqueConstraintError(err)) {
        throw new DuplicateDonationError(donation.id);
      }
      throw err;
    }
  }

  /** Ends a lease early so the next poll can deliver the donation. No-op once acknowledged. */
  async release(id: string): Promise<void> {
    await this.#db('donations').where({ id, status: 'in_flight' }).update({
      status: 'queued',
      leased_until: 0,
      updated_at: new Date().toISOString(),
    });
  }

  /**
   * Atomically leases up to `limit` pending or lease-expired donations for Roblox, only those
   * belonging to `players` if given.
   * Uses `FOR UPDATE SKIP LOCKED` so concurrent game servers never block or double-deliver.
   */
  async poll(
    limit = 10,
    now = Date.now(),
    players?: string[]
  ): Promise<NormalizedDonation[]> {
    const leasedUntil = now + this.#leaseMs;
    const nowIso = new Date(now).toISOString();

    return this.#db.transaction(async (trx) => {
      const rows = await trx<DonationRow>('donations')
        .select(
          'id',
          'provider',
          'transaction_id',
          'donor_name',
          'amount',
          'currency',
          'message',
          'created_at',
          'received_at'
        )
        .whereIn('status', ['queued', 'in_flight'])
        .andWhere('leased_until', '<=', now)
        .andWhere((owned) => {
          if (players) {
            const operator = this.#db.client.config.client === 'pg' ? '~' : 'regexp';
            const patterns = playerPatterns(players);
            owned
              .whereRaw(`lower(donor_name) ${operator} ?`, [patterns.donorName])
              .orWhereRaw(`lower(message) ${operator} ?`, [patterns.message]);
          }
        })
        .orderBy('received_at', 'asc')
        .limit(limit)
        .forUpdate()
        .skipLocked();

      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map((row) => row.id);
      await trx('donations').whereIn('id', ids).update({
        status: 'in_flight',
        leased_until: leasedUntil,
        updated_at: nowIso,
      });

      return rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        transactionId: row.transaction_id,
        donorName: row.donor_name,
        amount: Number(row.amount),
        currency: row.currency,
        message: row.message,
        createdAt: row.created_at,
        receivedAt: row.received_at,
      }));
    });
  }

  /**
   * Acknowledges donations processed by Roblox with deterministic row lock ordering
   * to prevent deadlocks and poll/ack races.
   */
  async ack(ids: string[]): Promise<AckResult> {
    const uniqueSortedIds = Array.from(new Set(ids)).sort();
    const nowIso = new Date().toISOString();

    return this.#db.transaction(async (trx) => {
      const existing = await trx<DonationRow>('donations')
        .select('id')
        .whereIn('id', uniqueSortedIds)
        .andWhereNot('status', 'acknowledged')
        .orderBy('id', 'asc')
        .forUpdate();

      const foundSet = new Set(existing.map((row) => row.id));
      const foundIds = Array.from(foundSet);
      const notFound = uniqueSortedIds.filter((id) => !foundSet.has(id));

      if (foundIds.length > 0) {
        await trx('donations').whereIn('id', foundIds).update({
          status: 'acknowledged',
          leased_until: 0,
          updated_at: nowIso,
        });
      }

      return { acknowledged: foundIds.length, notFound };
    });
  }

  /**
   * Records a cryptographically verified duplicate/replay attempt.
   */
  async recordDuplicate(provider: string): Promise<void> {
    await this.#insertAuthenticatedSecurityLog(
      provider,
      'duplicate_blocked',
      'Donasi yang sama dikirim dua kali, hanya dihitung sekali'
    );
  }

  /** Donations the game has not shown yet, newest first. Test alerts are left out. */
  async getWaiting(limit = 200): Promise<WaitingDonation[]> {
    const rows = await this.#db<DonationRow>('donations')
      .select(
        'id',
        'provider',
        'donor_name',
        'amount',
        'currency',
        'message',
        'received_at'
      )
      .whereIn('status', ['queued', 'in_flight'])
      .whereNot({ provider: TEST_PROVIDER })
      .orderBy('received_at', 'desc')
      .limit(limit);
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      donorName: row.donor_name,
      amount: Number(row.amount),
      currency: row.currency,
      message: row.message,
      receivedAt: row.received_at,
    }));
  }

  /**
   * Gives a waiting donation to another Roblox player. The event log keeps the old name. Returns
   * false when the donation was already shown or removed.
   */
  async correctDonorName(id: string, donorName: string): Promise<boolean> {
    return this.#db.transaction(async (trx) => {
      const row = await trx<DonationRow>('donations')
        .select('provider', 'donor_name')
        .where({ id })
        .whereIn('status', ['queued', 'in_flight'])
        .forUpdate()
        .first();
      if (!row) {
        return false;
      }
      if (row.donor_name !== donorName) {
        await trx('donations')
          .where({ id })
          .update({ donor_name: donorName, updated_at: new Date().toISOString() });
        // In the same transaction, because this is the only place the old name remains.
        await trx('security_logs').insert(
          securityLogRow(row.provider, 'name_corrected', `${row.donor_name} → ${donorName}`)
        );
      }
      return true;
    });
  }

  /** Records an authenticated test notification so the dashboard can confirm the connection. */
  async recordTest(provider: string): Promise<void> {
    await this.#insertAuthenticatedSecurityLog(
      provider,
      'test_received',
      'Tes dari platform diterima'
    );
  }

  /**
   * Records pre-auth / unauthenticated webhook rejections strictly in memory
   * so spoofed floods can NEVER amplify writes or exhaust DB storage.
   */
  recordRejected(provider: string, detail = 'Webhook tidak sah'): void {
    this.#preAuthRejectedCount += 1;
    this.#pushPreAuthAlert(provider, 'rejected', detail);
  }

  async cleanupExpired(now = Date.now()): Promise<void> {
    const cutoffMs = now - this.#retentionMs;
    const cutoffIso = new Date(cutoffMs).toISOString();

    // Includes donations no player ever claimed, which would otherwise fill the queue for good.
    await this.#db('donations').where('received_at', '<', cutoffIso).del();

    await this.#db('security_logs').where('created_at_ms', '<', cutoffMs).del();
  }

  async getStatus(now = Date.now()): Promise<QueueStatus> {
    const [pendingRow, inFlightRow, ackRow, dupRow, rejRow] = await Promise.all([
      this.#db('donations')
        .whereIn('status', ['queued', 'in_flight'])
        .andWhere('leased_until', '<=', now)
        .count('* as total')
        .first(),
      this.#db('donations')
        .where({ status: 'in_flight' })
        .andWhere('leased_until', '>', now)
        .count('* as total')
        .first(),
      this.#db('donations').where({ status: 'acknowledged' }).count('* as total').first(),
      this.#db('security_logs').where({ status: 'duplicate_blocked' }).count('* as total').first(),
      this.#db('security_logs')
        .whereIn('status', ['rejected', 'rejected_queue_full'])
        .count('* as total')
        .first(),
    ]);

    const pending = Number(pendingRow?.total || 0);
    const inFlight = Number(inFlightRow?.total || 0);
    const totalAcknowledged = Number(ackRow?.total || 0);

    return {
      startedAt: new Date(this.#startedAt).toISOString(),
      uptimeSeconds: Math.floor((now - this.#startedAt) / 1000),
      queue: {
        total: pending + inFlight,
        pending,
        inFlight,
        maxQueueSize: this.#maxQueueSize,
        leaseMs: this.#leaseMs,
      },
      counters: {
        totalReceived: pending + inFlight + totalAcknowledged,
        totalAcknowledged,
        totalDuplicates: Number(dupRow?.total || 0),
        totalRejected: Number(rejRow?.total || 0) + this.#preAuthRejectedCount,
      },
    };
  }

  /** Newest events first, only those of `provider` if given. */
  async getLogs(limit = 50, provider?: string): Promise<LogEntry[]> {
    const source = provider ? { provider } : {};
    const [donations, securityEvents] = await Promise.all([
      this.#db<DonationRow>('donations')
        .select(
          'id',
          'provider',
          'donor_name',
          'amount',
          'currency',
          'message',
          'status',
          'received_at',
          'updated_at'
        )
        .where(source)
        .orderBy('updated_at', 'desc')
        .limit(limit),
      this.#db<SecurityLogRow>('security_logs')
        .select('id', 'kind', 'provider', 'status', 'detail', 'created_at')
        .where(source)
        .orderBy('created_at_ms', 'desc')
        .limit(limit),
    ]);

    const merged: LogEntry[] = [
      ...donations.map((row) => ({
        kind: 'donation' as const,
        id: row.id,
        provider: row.provider,
        donorName: row.donor_name,
        amount: Number(row.amount),
        currency: row.currency,
        message: row.message,
        status: row.status,
        timestamp: row.received_at,
        updatedAt: row.updated_at,
      })),
      ...securityEvents.map((row) => ({
        kind: 'security' as const,
        id: row.id,
        provider: row.provider,
        status: row.status,
        detail: row.detail,
        timestamp: row.created_at,
        updatedAt: row.created_at,
      })),
      ...this.#preAuthAlerts
        .filter((alert) => !provider || alert.provider === provider)
        .slice(0, limit),
    ];

    merged.sort(
      (a, b) => Date.parse(b.updatedAt || b.timestamp) - Date.parse(a.updatedAt || a.timestamp)
    );
    return merged.slice(0, limit);
  }
}

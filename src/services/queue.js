import { DuplicateDonationError, QueueFullError } from '../utils/errors.js';

/**
 * Memory-bounded donation queue with lease-based delivery for Roblox polling
 * and a capped sanitized audit log for the admin dashboard.
 */
export class DonationQueue {
  #items = new Map();
  #logs = [];
  #maxQueueSize;
  #leaseMs;
  #maxLogSize;
  #startedAt = Date.now();
  #metrics = {
    totalReceived: 0,
    totalAcknowledged: 0,
    totalDuplicates: 0,
    totalRejected: 0,
  };

  /**
   * Indicates idempotency is coordinated externally via IdempotencyStore.tryAcquire().
   */
  handlesIdempotencyAtomically = false;

  /**
   * @param {{ maxQueueSize?: number, leaseMs?: number, maxLogSize?: number }} [options]
   */
  constructor({ maxQueueSize = 2000, leaseMs = 30_000, maxLogSize = 200 } = {}) {
    this.#maxQueueSize = maxQueueSize;
    this.#leaseMs = leaseMs;
    this.#maxLogSize = maxLogSize;
  }

  #pushLog(entry) {
    this.#logs.unshift(entry);
    if (this.#logs.length > this.#maxLogSize) {
      this.#logs.length = this.#maxLogSize;
    }
  }

  #updateDonationLogStatus(id, status) {
    const existing = this.#logs.find((log) => log.id === id && log.kind === 'donation');
    if (existing) {
      existing.status = status;
      existing.updatedAt = new Date().toISOString();
    }
  }

  /**
   * @param {import('../providers/base.js').NormalizedDonation} donation
   */
  enqueue(donation) {
    if (this.#items.has(donation.id)) {
      throw new DuplicateDonationError(donation.id);
    }

    if (this.#items.size >= this.#maxQueueSize) {
      this.#metrics.totalRejected += 1;
      this.#pushLog({
        kind: 'security',
        id: `rejected:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        provider: donation.provider,
        status: 'rejected_queue_full',
        timestamp: new Date().toISOString(),
        detail: 'Queue capacity reached',
      });
      throw new QueueFullError();
    }

    this.#items.set(donation.id, {
      donation,
      leasedUntil: 0,
      enqueuedAt: Date.now(),
    });

    this.#metrics.totalReceived += 1;
    this.#pushLog({
      kind: 'donation',
      id: donation.id,
      provider: donation.provider,
      donorName: donation.donorName,
      amount: donation.amount,
      currency: donation.currency,
      message: donation.message,
      status: 'queued',
      timestamp: donation.receivedAt,
      updatedAt: donation.receivedAt,
    });
  }

  /**
   * Returns up to `limit` unleased (or lease-expired) donations and leases them.
   *
   * @param {number} [limit]
   * @param {number} [now]
   */
  poll(limit = 10, now = Date.now()) {
    const result = [];

    for (const entry of this.#items.values()) {
      if (result.length >= limit) {
        break;
      }
      if (entry.leasedUntil <= now) {
        entry.leasedUntil = now + this.#leaseMs;
        result.push(entry.donation);
        this.#updateDonationLogStatus(entry.donation.id, 'in_flight');
      }
    }

    return result;
  }

  /**
   * Acknowledges processed donations from Roblox and removes them from the queue.
   * Deduplicates IDs so behavior matches DbDonationQueue.
   *
   * @param {string[]} ids
   */
  ack(ids) {
    const uniqueIds = Array.from(new Set(ids));
    let acknowledged = 0;
    const notFound = [];

    for (const id of uniqueIds) {
      if (this.#items.delete(id)) {
        acknowledged += 1;
        this.#metrics.totalAcknowledged += 1;
        this.#updateDonationLogStatus(id, 'acknowledged');
      } else {
        notFound.push(id);
      }
    }

    return { acknowledged, notFound };
  }

  recordDuplicate(provider) {
    this.#metrics.totalDuplicates += 1;
    this.#pushLog({
      kind: 'security',
      id: `dup:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      provider,
      status: 'duplicate_blocked',
      timestamp: new Date().toISOString(),
      detail: 'Replay or duplicate transaction blocked',
    });
  }

  recordRejected(provider, detail = 'Rejected invalid webhook') {
    this.#metrics.totalRejected += 1;
    this.#pushLog({
      kind: 'security',
      id: `rej:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      provider,
      status: 'rejected',
      timestamp: new Date().toISOString(),
      detail,
    });
  }

  getStatus(now = Date.now()) {
    let inFlightCount = 0;
    let pendingCount = 0;

    for (const entry of this.#items.values()) {
      if (entry.leasedUntil > now) {
        inFlightCount += 1;
      } else {
        pendingCount += 1;
      }
    }

    return {
      startedAt: new Date(this.#startedAt).toISOString(),
      uptimeSeconds: Math.floor((now - this.#startedAt) / 1000),
      queue: {
        total: this.#items.size,
        pending: pendingCount,
        inFlight: inFlightCount,
        maxQueueSize: this.#maxQueueSize,
        leaseMs: this.#leaseMs,
      },
      counters: { ...this.#metrics },
    };
  }

  getLogs(limit = 50) {
    return this.#logs.slice(0, limit);
  }
}

import type { NormalizedDonation } from '../providers/base.js';
import type {
  AckResult,
  DonationStatus,
  EnqueueOptions,
  LogEntry,
  QueueStatus,
  WaitingDonation,
} from '../types.js';
import { DuplicateDonationError, QueueFullError } from '../utils/errors.js';
import { playerPatterns } from './playerMatch.js';
import { TEST_PROVIDER } from './robloxPublisher.js';

export interface DonationQueueOptions {
  maxQueueSize?: number;
  leaseMs?: number;
  maxLogSize?: number;
}

interface QueueItem {
  donation: NormalizedDonation;
  leasedUntil: number;
  enqueuedAt: number;
}

/**
 * Memory-bounded donation queue with lease-based delivery for Roblox polling
 * and a capped sanitized audit log for the admin dashboard.
 */
export class DonationQueue {
  readonly #items = new Map<string, QueueItem>();
  readonly #logs: LogEntry[] = [];
  readonly #maxQueueSize: number;
  readonly #leaseMs: number;
  readonly #maxLogSize: number;
  readonly #startedAt = Date.now();
  readonly #metrics = {
    totalReceived: 0,
    totalAcknowledged: 0,
    totalDuplicates: 0,
    totalRejected: 0,
  };

  /**
   * Indicates idempotency is coordinated externally via IdempotencyStore.tryAcquire().
   */
  readonly handlesIdempotencyAtomically = false;

  constructor({ maxQueueSize = 2000, leaseMs = 30_000, maxLogSize = 200 }: DonationQueueOptions = {}) {
    this.#maxQueueSize = maxQueueSize;
    this.#leaseMs = leaseMs;
    this.#maxLogSize = maxLogSize;
  }

  #pushLog(entry: LogEntry): void {
    this.#logs.unshift(entry);
    if (this.#logs.length > this.#maxLogSize) {
      this.#logs.length = this.#maxLogSize;
    }
  }

  #updateDonationLogStatus(id: string, status: DonationStatus): void {
    const existing = this.#logs.find((log) => log.id === id && log.kind === 'donation');
    if (existing) {
      existing.status = status;
      existing.updatedAt = new Date().toISOString();
    }
  }

  enqueue(donation: NormalizedDonation, { holdMs = 0 }: EnqueueOptions = {}): void {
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
        detail: 'Antrean penuh, donasi tidak tersimpan',
      });
      throw new QueueFullError();
    }

    this.#items.set(donation.id, {
      donation,
      leasedUntil: holdMs > 0 ? Date.now() + holdMs : 0,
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
      status: holdMs > 0 ? 'in_flight' : 'queued',
      timestamp: donation.receivedAt,
      updatedAt: donation.receivedAt,
    });
  }

  /** Ends a lease early so the next poll can deliver the donation. */
  release(id: string): void {
    const entry = this.#items.get(id);
    if (entry) {
      entry.leasedUntil = 0;
      this.#updateDonationLogStatus(id, 'queued');
    }
  }

  /**
   * Returns up to `limit` unleased (or lease-expired) donations and leases them, only those
   * belonging to `players` if given.
   */
  poll(limit = 10, now = Date.now(), players?: string[]): NormalizedDonation[] {
    const result: NormalizedDonation[] = [];
    const patterns = players && playerPatterns(players);
    const donorName = patterns && new RegExp(patterns.donorName);
    const message = patterns && new RegExp(patterns.message);
    const matches = (donation: NormalizedDonation) =>
      !donorName ||
      donorName.test(donation.donorName.toLowerCase()) ||
      message?.test(donation.message.toLowerCase());

    for (const entry of this.#items.values()) {
      if (result.length >= limit) {
        break;
      }
      if (entry.leasedUntil <= now && matches(entry.donation)) {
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
   */
  ack(ids: string[]): AckResult {
    const uniqueIds = Array.from(new Set(ids));
    let acknowledged = 0;
    const notFound: string[] = [];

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

  /** Donations the game has not shown yet, newest first. Test alerts are left out. */
  getWaiting(limit = 200): WaitingDonation[] {
    return Array.from(this.#items.values(), ({ donation }) => donation)
      .filter((donation) => donation.provider !== TEST_PROVIDER)
      .reverse()
      .slice(0, limit)
      .map(({ id, provider, donorName, amount, currency, message, receivedAt }) => ({
        id,
        provider,
        donorName,
        amount,
        currency,
        message,
        receivedAt,
      }));
  }

  /**
   * Gives a waiting donation to another Roblox player. The event log keeps the old name. Returns
   * false when the donation was already shown or removed.
   */
  correctDonorName(id: string, donorName: string): boolean {
    const entry = this.#items.get(id);
    if (!entry) {
      return false;
    }
    const previous = entry.donation.donorName;
    if (previous === donorName) {
      return true;
    }
    entry.donation = { ...entry.donation, donorName };
    const log = this.#logs.find((item) => item.id === id && item.kind === 'donation');
    if (log?.kind === 'donation') {
      log.donorName = donorName;
    }
    this.#pushLog({
      kind: 'security',
      id: `name:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      provider: entry.donation.provider,
      status: 'name_corrected',
      timestamp: new Date().toISOString(),
      detail: `${previous} → ${donorName}`,
    });
    return true;
  }

  recordDuplicate(provider: string): void {
    this.#metrics.totalDuplicates += 1;
    this.#pushLog({
      kind: 'security',
      id: `dup:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      provider,
      status: 'duplicate_blocked',
      timestamp: new Date().toISOString(),
      detail: 'Donasi yang sama dikirim dua kali, hanya dihitung sekali',
    });
  }

  /** Records an authenticated test notification so the dashboard can confirm the connection. */
  recordTest(provider: string): void {
    this.#pushLog({
      kind: 'security',
      id: `test:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      provider,
      status: 'test_received',
      timestamp: new Date().toISOString(),
      detail: 'Tes dari platform diterima',
    });
  }

  recordRejected(provider: string, detail = 'Webhook tidak sah'): void {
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

  getStatus(now = Date.now()): QueueStatus {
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

  /** Newest events first, only those of `provider` if given. */
  getLogs(limit = 50, provider?: string): LogEntry[] {
    return this.#logs.filter((log) => !provider || log.provider === provider).slice(0, limit);
  }
}

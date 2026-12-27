import type { DbIdempotencyStore } from './services/dbIdempotency.js';
import type { DbDonationQueue } from './services/dbQueue.js';
import type { IdempotencyStore } from './services/idempotency.js';
import type { DonationQueue } from './services/queue.js';

export type DbDialect = 'pg' | 'mysql2';

export interface StorageInfo {
  mode: 'database' | 'memory';
  dialect: DbDialect | null;
  /** Donations older than this are deleted; null when nothing is kept after a restart. */
  retentionDays: number | null;
}

export type AnyDonationQueue = DonationQueue | DbDonationQueue;
export type AnyIdempotencyStore = IdempotencyStore | DbIdempotencyStore;

export interface EnqueueOptions {
  /** Hide the donation from polling for this long while it is pushed to Roblox. */
  holdMs?: number;
}

export type DonationStatus = 'queued' | 'in_flight' | 'acknowledged';

interface DonationLogEntry {
  kind: 'donation';
  id: string;
  provider: string;
  donorName: string;
  amount: number;
  currency: string;
  message: string;
  status: DonationStatus;
  timestamp: string;
  updatedAt: string;
}

export interface SecurityLogEntry {
  kind: 'security';
  id: string;
  provider: string;
  status: string;
  detail: string;
  timestamp: string;
  updatedAt?: string;
}

export type LogEntry = DonationLogEntry | SecurityLogEntry;

/** A donation the game has not shown yet. */
export interface WaitingDonation {
  id: string;
  provider: string;
  donorName: string;
  amount: number;
  currency: string;
  message: string;
  receivedAt: string;
}

export interface AckResult {
  acknowledged: number;
  notFound: string[];
}

export interface QueueStatus {
  startedAt: string;
  uptimeSeconds: number;
  queue: {
    total: number;
    pending: number;
    inFlight: number;
    maxQueueSize: number;
    leaseMs: number;
  };
  counters: {
    totalReceived: number;
    totalAcknowledged: number;
    totalDuplicates: number;
    totalRejected: number;
  };
}

export interface IdempotencyStats {
  size: number;
  maxSize: number;
  ttlMs: number;
}

/** Output of `validateRequest`; narrow each part with `z.infer` of the schema that validated it. */
export interface ValidatedInput {
  params?: unknown;
  query?: unknown;
  body?: unknown;
}

declare global {
  namespace Express {
    interface Request {
      /** Exact request bytes, set only by the webhook JSON parser for HMAC verification. */
      rawBody?: Buffer;
      /** Set by `validateRequest`; handlers must be mounted after it. */
      validated: ValidatedInput;
    }
  }
}

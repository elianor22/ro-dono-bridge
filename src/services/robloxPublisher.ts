import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { NormalizedDonation } from '../providers/base.js';
import type { AnyDonationQueue } from '../types.js';
import { errorMessage } from '../utils/errors.js';
import { sanitizeMessage } from './sanitizer.js';

const ROBLOX_API_URL = 'https://apis.roblox.com';

// Roblox caps messages at 1 KiB; stay below it because the unit (bytes or characters) is unspecified.
const MAX_MESSAGE_BYTES = 1000;
const ATTEMPT_TIMEOUT_MS = 2000;
const RETRY_DELAYS_MS = [250, 750];

/**
 * How long a donation is hidden from polling while it is pushed. Covers every attempt (7 s at worst)
 * and leaves the game time to acknowledge; after that, polling treats the push as lost.
 */
export const PUSH_HOLD_MS = 10_000;

/** Sends one donation to the game servers and throws if Roblox does not accept it. */
export type SendToRoblox = (donation: NormalizedDonation) => Promise<void>;

export type PublishDonation = (donation: NormalizedDonation) => Promise<void>;

/** `retryable` is false when repeating the same request cannot help. */
export class PublishError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'PublishError';
    this.retryable = retryable;
  }
}

function publishErrorFor(status: number): PublishError {
  if (status === 401 || status === 403 || status === 404) {
    return new PublishError(
      `HTTP ${status}: cek Universe ID dan izin Open Cloud key`,
      false
    );
  }
  // Retrying while rate limited (429) would only prolong it; polling delivers instead.
  return new PublishError(`HTTP ${status}`, status >= 500);
}

/** Serializes only what the game displays, shortening the donor message if it would not fit. */
export function buildRobloxMessage(donation: NormalizedDonation): string {
  const { id, donorName: username, amount, currency } = donation;
  const chars = Array.from(donation.message);
  for (;;) {
    const json = JSON.stringify({ id, username, amount, currency, message: chars.join('') });
    if (chars.length === 0 || Buffer.byteLength(json) <= MAX_MESSAGE_BYTES) {
      return json;
    }
    chars.pop();
  }
}

/** Provider names of donations created in the dashboard instead of by a webhook. */
export const TEST_PROVIDER = 'test';
export const MANUAL_PROVIDER = 'manual';

function buildDashboardDonation(
  provider: string,
  { username, amount, message }: { username: string; amount: number; message: string }
): NormalizedDonation {
  const transactionId = crypto.randomUUID();
  const now = new Date().toISOString();
  return {
    id: `${provider}:${transactionId}`,
    provider,
    transactionId,
    donorName: username,
    amount,
    currency: 'IDR',
    message: sanitizeMessage(message),
    createdAt: now,
    receivedAt: now,
  };
}

/** A donation of 0 that the game shows in the server of `username` like a real one. */
export function buildTestDonation(username: string): NormalizedDonation {
  return buildDashboardDonation(TEST_PROVIDER, {
    username,
    amount: 0,
    message: 'Tes alert dari dashboard',
  });
}

/** A donation an admin typed in, for example one paid by bank transfer. */
export function buildManualDonation(donation: {
  username: string;
  amount: number;
  message: string;
}): NormalizedDonation {
  return buildDashboardDonation(MANUAL_PROVIDER, donation);
}

/**
 * Sends to every live game server through Open Cloud MessagingService. Success only means Roblox
 * accepted the message, not that a server received it.
 */
export function createRobloxSender({
  universeId,
  apiKey,
  topic,
  baseUrl = ROBLOX_API_URL,
}: {
  universeId: string;
  apiKey: string;
  topic: string;
  baseUrl?: string;
}): SendToRoblox {
  const url = `${baseUrl}/cloud/v2/universes/${universeId}:publishMessage`;

  async function attempt(body: string): Promise<void> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) {
      throw publishErrorFor(res.status);
    }
  }

  return async (donation) => {
    const body = JSON.stringify({ topic, message: buildRobloxMessage(donation) });
    for (const delayMs of RETRY_DELAYS_MS) {
      try {
        return await attempt(body);
      } catch (err) {
        // Anything else thrown is a network error or timeout, which is worth repeating.
        if (err instanceof PublishError && !err.retryable) {
          throw err;
        }
        await sleep(delayMs);
      }
    }
    return attempt(body);
  };
}

/**
 * Pushes queued donations. They stay in the queue until the game acknowledges them and must be
 * enqueued with `holdMs: PUSH_HOLD_MS`; polling then picks up whatever was not acknowledged in time,
 * or right away once sending has failed for good.
 */
export function createRobloxPublisher(
  send: SendToRoblox,
  queue: AnyDonationQueue
): PublishDonation {
  return async (donation) => {
    try {
      await send(donation);
    } catch (err) {
      console.error('[Roblox Publish] Failed, falling back to polling:', errorMessage(err));
      try {
        await queue.release(donation.id);
      } catch (releaseErr) {
        // Still recoverable: the donation becomes pollable once its lease expires.
        console.error('[Roblox Publish] Could not release donation:', errorMessage(releaseErr));
      }
    }
  };
}

import type { AnyDonationQueue, AnyIdempotencyStore } from '../types.js';
import { errorMessage } from '../utils/errors.js';

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Removes expired rows, at most once an hour however often it is called. Webhooks trigger it instead
 * of a timer, because serverless hosts such as Vercel do not keep the process running between requests.
 */
export function createCleanup(
  queue: AnyDonationQueue,
  idempotency: AnyIdempotencyStore
): (now?: number) => Promise<void> {
  let nextRunAt = 0;

  return async (now = Date.now()) => {
    if (now < nextRunAt) {
      return;
    }
    nextRunAt = now + CLEANUP_INTERVAL_MS;
    try {
      if ('cleanupExpired' in queue) {
        await queue.cleanupExpired(now);
      }
      await idempotency.cleanupExpired(now);
    } catch (err) {
      console.error('[Cleanup Error]', errorMessage(err));
    }
  };
}

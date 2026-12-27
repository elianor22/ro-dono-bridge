import { waitUntil } from '@vercel/functions';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { createWebhookJsonParser } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  guardJsonPayload,
  requireJsonContentType,
  validateRequest,
} from '../middlewares/validate.js';
import type { NormalizedDonation } from '../providers/base.js';
import type { ProviderRegistry } from '../providers/index.js';
import { PUSH_HOLD_MS, type PublishDonation } from '../services/robloxPublisher.js';
import type { IdempotencyStore } from '../services/idempotency.js';
import type { AnyDonationQueue, AnyIdempotencyStore } from '../types.js';
import { AppError, DuplicateDonationError } from '../utils/errors.js';

const webhookParamsSchema = z
  .object({
    provider: z.string().regex(/^[a-z0-9_-]{1,32}$/),
  })
  .strict();

export interface WebhookRouterDeps {
  providers: ProviderRegistry;
  idempotency: AnyIdempotencyStore;
  queue: AnyDonationQueue;
  /** Returns how to push donations to live game servers; null when only polling is configured. */
  getPublisher: () => Promise<PublishDonation | null>;
  /** Removes expired data; limits how often it really runs by itself. */
  cleanup: () => Promise<void>;
  rateLimiter: RequestHandler;
}

export function createWebhookRouter({
  providers,
  idempotency,
  queue,
  getPublisher,
  cleanup,
  rateLimiter,
}: WebhookRouterDeps): Router {
  const router = Router();
  const webhookJsonParser = createWebhookJsonParser();
  // Only the in-memory queue needs an external claim; createApp always pairs it with IdempotencyStore.
  const claimStore = queue.handlesIdempotencyAtomically ? null : (idempotency as IdempotencyStore);

  // Zero-trust pipeline:
  // 1. Rate limit  2. Params/query validation  3. Strict Content-Type
  // 4. Bounded JSON + rawBody  5. Prototype-pollution/depth guard  6. Signature + Zod schema
  router.post(
    '/:provider',
    rateLimiter,
    validateRequest({
      params: webhookParamsSchema,
      query: emptyQuerySchema,
      errorMessage: 'Invalid webhook request parameters',
    }),
    requireJsonContentType,
    webhookJsonParser,
    guardJsonPayload,
    async (req, res, next) => {
      try {
        const params = req.validated.params as z.infer<typeof webhookParamsSchema>;
        const provider = await providers.get(params.provider);
        if (!provider) {
          return next(new AppError(404, 'Unknown donation provider'));
        }

        try {
          provider.verifySignature(req);
        } catch (err) {
          await queue.recordRejected(provider.name, 'Key atau token tidak cocok dengan yang di platform');
          return next(err);
        }

        waitUntil(cleanup());

        if (provider.isTest(req.body)) {
          await queue.recordTest(provider.name);
          return res.status(200).json({ ok: true, status: 'test' });
        }

        let donation: NormalizedDonation;
        try {
          donation = provider.parseAndValidate(req.body);
        } catch (err) {
          await queue.recordRejected(provider.name, 'Isi data dari platform tidak dikenali');
          return next(err);
        }

        const publish = await getPublisher();
        const holdMs = publish ? PUSH_HOLD_MS : 0;

        if (!claimStore) {
          // Database mode: idempotency claim + queue insert happen in one atomic transaction.
          try {
            await queue.enqueue(donation, { holdMs });
          } catch (err) {
            if (err instanceof DuplicateDonationError) {
              await queue.recordDuplicate(provider.name);
              return res.status(200).json({
                ok: true,
                status: 'duplicate',
                id: donation.id,
              });
            }
            return next(err);
          }
        } else {
          // Memory mode: synchronous atomic claim prevents TOCTOU races across concurrent requests.
          if (!claimStore.tryAcquire(donation.id)) {
            await queue.recordDuplicate(provider.name);
            return res.status(200).json({
              ok: true,
              status: 'duplicate',
              id: donation.id,
            });
          }

          try {
            await queue.enqueue(donation, { holdMs });
          } catch (err) {
            if (err instanceof DuplicateDonationError) {
              await queue.recordDuplicate(provider.name);
              return res.status(200).json({
                ok: true,
                status: 'duplicate',
                id: donation.id,
              });
            }
            // Release reservation if enqueue failed (e.g. QueueFullError 503) so provider can retry.
            claimStore.remove(donation.id);
            return next(err);
          }
        }

        // Not awaited: the donation is stored, so the provider should not wait on Roblox.
        // On Vercel, waitUntil keeps the function running until it is sent; elsewhere it does nothing.
        if (publish) {
          waitUntil(publish(donation));
        }

        return res.status(202).json({
          ok: true,
          status: 'queued',
          id: donation.id,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

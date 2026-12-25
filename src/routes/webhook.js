import { Router } from 'express';
import { z } from 'zod';
import { createWebhookJsonParser } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  guardJsonPayload,
  requireJsonContentType,
  validateRequest,
} from '../middlewares/validate.js';
import { AppError, DuplicateDonationError } from '../utils/errors.js';

const webhookParamsSchema = z
  .object({
    provider: z.string().regex(/^[a-z0-9_-]{1,32}$/),
  })
  .strict();

/**
 * @param {{
 *   providers: ReturnType<import('../providers/index.js').createProviderRegistry>,
 *   idempotency: import('../services/idempotency.js').IdempotencyStore | import('../services/dbIdempotency.js').DbIdempotencyStore,
 *   queue: import('../services/queue.js').DonationQueue | import('../services/dbQueue.js').DbDonationQueue,
 *   rateLimiter: import('express').RequestHandler
 * }} deps
 */
export function createWebhookRouter({ providers, idempotency, queue, rateLimiter }) {
  const router = Router();
  const webhookJsonParser = createWebhookJsonParser();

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
        const provider = providers.get(req.validated.params.provider);
        if (!provider) {
          return next(new AppError(404, 'Unknown donation provider'));
        }

        try {
          provider.verifySignature(req);
        } catch (err) {
          await queue.recordRejected(provider.name, 'Invalid webhook signature');
          return next(err);
        }

        let donation;
        try {
          donation = provider.parseAndValidate(req.body);
        } catch (err) {
          await queue.recordRejected(provider.name, 'Invalid webhook payload');
          return next(err);
        }

        if (queue.handlesIdempotencyAtomically) {
          // Database mode: idempotency claim + queue insert happen in one atomic transaction.
          try {
            await queue.enqueue(donation);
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
          if (!idempotency.tryAcquire(donation.id)) {
            await queue.recordDuplicate(provider.name);
            return res.status(200).json({
              ok: true,
              status: 'duplicate',
              id: donation.id,
            });
          }

          try {
            await queue.enqueue(donation);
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
            idempotency.remove(donation.id);
            return next(err);
          }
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

import { Router } from 'express';
import { z } from 'zod';
import { createApiJsonParser, noStoreCache } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  guardJsonPayload,
  requireJsonContentType,
  strictIntQueryParam,
  validateRequest,
} from '../middlewares/validate.js';

const DONATION_ID_RE = /^[a-z0-9_-]{1,32}:[^\u0000-\u001F\u007F\s]{1,128}$/;

const pollQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 50, 10),
  })
  .strict();

const ackBodySchema = z
  .object({
    ids: z.array(z.string().regex(DONATION_ID_RE)).min(1).max(50),
  })
  .strict();

/**
 * @param {{
 *   queue: import('../services/queue.js').DonationQueue | import('../services/dbQueue.js').DbDonationQueue,
 *   rateLimiter: import('express').RequestHandler,
 *   requireAuth: import('express').RequestHandler
 * }} deps
 */
export function createRobloxRouter({ queue, rateLimiter, requireAuth }) {
  const router = Router();
  const apiJsonParser = createApiJsonParser('16kb');

  router.use(noStoreCache, rateLimiter, requireAuth);

  router.get(
    '/poll',
    validateRequest({
      query: pollQuerySchema,
      errorMessage: 'Invalid poll query parameters',
    }),
    async (req, res, next) => {
      try {
        const donations = await queue.poll(req.validated.query.limit);
        return res.json({
          ok: true,
          count: donations.length,
          donations,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    '/ack',
    validateRequest({
      query: emptyQuerySchema,
      errorMessage: 'Unexpected query parameters',
    }),
    requireJsonContentType,
    apiJsonParser,
    guardJsonPayload,
    validateRequest({
      body: ackBodySchema,
      errorMessage: 'Invalid acknowledgment payload',
    }),
    async (req, res, next) => {
      try {
        const result = await queue.ack(req.validated.body.ids);
        return res.json({
          ok: true,
          acknowledged: result.acknowledged,
          notFound: result.notFound,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

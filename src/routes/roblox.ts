import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { createApiJsonParser, noStoreCache } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  guardJsonPayload,
  requireJsonContentType,
  strictIntQueryParam,
  validateRequest,
} from '../middlewares/validate.js';
import type { AnyDonationQueue } from '../types.js';

export const DONATION_ID_RE = /^[a-z0-9_-]{1,32}:[^\u0000-\u001F\u007F\s]{1,128}$/;

const pollQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 50, 10),
    // Usernames in the polling server, comma-separated. Only their donations are returned.
    players: z
      .string()
      .regex(/^\w{1,20}(,\w{1,20}){0,99}$/)
      .transform((players) => players.toLowerCase().split(','))
      .optional(),
  })
  .strict();

const ackBodySchema = z
  .object({
    ids: z.array(z.string().regex(DONATION_ID_RE)).min(1).max(50),
  })
  .strict();

export interface RobloxRouterDeps {
  queue: AnyDonationQueue;
  rateLimiter: RequestHandler;
  requireAuth: RequestHandler;
}

export function createRobloxRouter({
  queue,
  rateLimiter,
  requireAuth,
}: RobloxRouterDeps): Router {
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
        const { limit, players } = req.validated.query as z.infer<typeof pollQuerySchema>;
        const donations = await queue.poll(limit, Date.now(), players);
        return res.json({
          ok: true,
          count: donations.length,
          // The game script reads the same field names here as in pushed messages.
          info: donations.map(({ donorName, ...rest }) => ({ ...rest, username: donorName })),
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
        const { ids } = req.validated.body as z.infer<typeof ackBodySchema>;
        const result = await queue.ack(ids);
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

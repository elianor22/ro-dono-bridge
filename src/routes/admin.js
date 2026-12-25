import { Router } from 'express';
import { z } from 'zod';
import { noStoreCache } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  strictIntQueryParam,
  validateRequest,
} from '../middlewares/validate.js';

const logsQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 200, 50),
  })
  .strict();

const overviewQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 200, 100),
  })
  .strict();

/**
 * @param {{
 *   queue: import('../services/queue.js').DonationQueue | import('../services/dbQueue.js').DbDonationQueue,
 *   idempotency: import('../services/idempotency.js').IdempotencyStore | import('../services/dbIdempotency.js').DbIdempotencyStore,
 *   providers: ReturnType<import('../providers/index.js').createProviderRegistry>,
 *   storageInfo: { mode: string, dialect: string | null },
 *   rateLimiter: import('express').RequestHandler,
 *   authFailureLimiter: import('express').RequestHandler,
 *   requireAuth: import('express').RequestHandler
 * }} deps
 */
export function createAdminRouter({
  queue,
  idempotency,
  providers,
  storageInfo,
  rateLimiter,
  authFailureLimiter,
  requireAuth,
}) {
  const router = Router();

  router.use(noStoreCache, rateLimiter, authFailureLimiter, requireAuth);

  /**
   * Combined dashboard endpoint: returns status + recent logs in a single request
   * to prevent torn state and halve polling request rate.
   */
  router.get(
    '/overview',
    validateRequest({
      query: overviewQuerySchema,
      errorMessage: 'Invalid overview query parameters',
    }),
    async (req, res, next) => {
      try {
        const [idempotencyStats, queueStatus, logs] = await Promise.all([
          idempotency.stats(),
          queue.getStatus(),
          queue.getLogs(req.validated.query.limit),
        ]);

        return res.json({
          ok: true,
          status: {
            storage: storageInfo,
            providers: providers.listNames(),
            idempotency: idempotencyStats,
            ...queueStatus,
          },
          logs,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/status',
    validateRequest({
      query: emptyQuerySchema,
      errorMessage: 'Unexpected query parameters',
    }),
    async (_req, res, next) => {
      try {
        const [idempotencyStats, queueStatus] = await Promise.all([
          idempotency.stats(),
          queue.getStatus(),
        ]);

        return res.json({
          ok: true,
          storage: storageInfo,
          providers: providers.listNames(),
          idempotency: idempotencyStats,
          ...queueStatus,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/logs',
    validateRequest({
      query: logsQuerySchema,
      errorMessage: 'Invalid logs query parameters',
    }),
    async (req, res, next) => {
      try {
        const logs = await queue.getLogs(req.validated.query.limit);
        return res.json({
          ok: true,
          logs,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

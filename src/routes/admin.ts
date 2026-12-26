import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { noStoreCache } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  strictIntQueryParam,
  validateRequest,
} from '../middlewares/validate.js';
import type { ProviderRegistry } from '../providers/index.js';
import type { AnyDonationQueue, AnyIdempotencyStore, StorageInfo } from '../types.js';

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

export interface AdminRouterDeps {
  queue: AnyDonationQueue;
  idempotency: AnyIdempotencyStore;
  providers: ProviderRegistry;
  storageInfo: StorageInfo;
  rateLimiter: RequestHandler;
  authFailureLimiter: RequestHandler;
  requireAuth: RequestHandler;
}

export function createAdminRouter({
  queue,
  idempotency,
  providers,
  storageInfo,
  rateLimiter,
  authFailureLimiter,
  requireAuth,
}: AdminRouterDeps): Router {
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
        const { limit } = req.validated.query as z.infer<typeof overviewQuerySchema>;
        const [idempotencyStats, queueStatus, logs] = await Promise.all([
          idempotency.stats(),
          queue.getStatus(),
          queue.getLogs(limit),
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
        const { limit } = req.validated.query as z.infer<typeof logsQuerySchema>;
        const logs = await queue.getLogs(limit);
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

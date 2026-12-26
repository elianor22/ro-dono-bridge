import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { isNonPlaceholderSecret } from '../config/env.js';
import { createApiJsonParser, noStoreCache } from '../middlewares/security.js';
import {
  emptyQuerySchema,
  guardJsonPayload,
  requireJsonContentType,
  strictIntQueryParam,
  validateRequest,
} from '../middlewares/validate.js';
import { PROVIDER_NAMES, type ProviderRegistry } from '../providers/index.js';
import {
  buildTestDonation,
  PublishError,
  type SendToRoblox,
} from '../services/robloxPublisher.js';
import type { AnyDonationQueue, AnyIdempotencyStore, StorageInfo } from '../types.js';
import { AppError } from '../utils/errors.js';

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

const providerParamsSchema = z.object({ name: z.enum(PROVIDER_NAMES) }).strict();

const providerBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    secret: z
      .string()
      .trim()
      .min(8)
      .max(512)
      .regex(/^[\x21-\x7E]+$/)
      .refine(isNonPlaceholderSecret)
      .optional(),
    // An empty username removes the platform from the /donate page.
    username: z
      .string()
      .trim()
      .regex(/^([A-Za-z0-9_][A-Za-z0-9_.-]{0,49})?$/)
      .transform((username) => username || null)
      .optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined));

const robloxTestBodySchema = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^\w{3,20}$/),
    // `push` sends through MessagingService only; `poll` queues the donation for polling only.
    via: z.enum(['push', 'poll']),
  })
  .strict();

export interface AdminRouterDeps {
  queue: AnyDonationQueue;
  idempotency: AnyIdempotencyStore;
  providers: ProviderRegistry;
  storageInfo: StorageInfo;
  sendToRoblox: SendToRoblox | null;
  rateLimiter: RequestHandler;
  authFailureLimiter: RequestHandler;
  requireAuth: RequestHandler;
}

export function createAdminRouter({
  queue,
  idempotency,
  providers,
  storageInfo,
  sendToRoblox,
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
        const [providerNames, idempotencyStats, queueStatus, logs] = await Promise.all([
          providers.listNames(),
          idempotency.stats(),
          queue.getStatus(),
          queue.getLogs(limit),
        ]);

        return res.json({
          ok: true,
          status: {
            storage: storageInfo,
            providers: providerNames,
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
        const [providerNames, idempotencyStats, queueStatus] = await Promise.all([
          providers.listNames(),
          idempotency.stats(),
          queue.getStatus(),
        ]);

        return res.json({
          ok: true,
          storage: storageInfo,
          providers: providerNames,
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

  router.get(
    '/providers',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    async (_req, res, next) => {
      try {
        return res.json({ ok: true, providers: await providers.list() });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    '/providers/:name',
    validateRequest({
      params: providerParamsSchema,
      query: emptyQuerySchema,
      errorMessage: 'Unknown donation provider',
    }),
    requireJsonContentType,
    createApiJsonParser('4kb'),
    guardJsonPayload,
    async (req, res, next) => {
      try {
        const { name } = req.validated.params as z.infer<typeof providerParamsSchema>;
        const body = providerBodySchema.safeParse(req.body);
        if (!body.success) {
          throw new AppError(
            400,
            body.error.issues[0]?.path[0] === 'username'
              ? 'Enter only the username, not a link'
              : 'Secret must be 8-512 characters without spaces'
          );
        }

        const current = (await providers.list()).find((provider) => provider.name === name);
        if (body.data.enabled && !body.data.secret && !current?.hasSecret) {
          throw new AppError(400, 'Set a webhook secret before enabling this provider');
        }

        await providers.update(name, body.data);
        return res.json({ ok: true, providers: await providers.list() });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    '/roblox/test',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    requireJsonContentType,
    createApiJsonParser('4kb'),
    guardJsonPayload,
    validateRequest({
      body: robloxTestBodySchema,
      errorMessage: 'Enter a Roblox username (3-20 letters, digits or underscores)',
    }),
    async (req, res, next) => {
      try {
        const { username, via } = req.validated.body as z.infer<typeof robloxTestBodySchema>;
        const donation = buildTestDonation(username);
        if (via === 'poll') {
          await queue.enqueue(donation);
          return res.json({ ok: true });
        }
        if (!sendToRoblox) {
          throw new AppError(
            409,
            'Set ROBLOX_UNIVERSE_ID and ROBLOX_OPEN_CLOUD_KEY in .env, then restart the app'
          );
        }
        try {
          await sendToRoblox(donation);
        } catch (err) {
          throw new AppError(
            503,
            err instanceof PublishError
              ? `Roblox rejected the message (${err.message})`
              : 'Could not reach Roblox'
          );
        }
        return res.json({ ok: true });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

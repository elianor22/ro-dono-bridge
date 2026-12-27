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
  buildManualDonation,
  buildTestDonation,
  MANUAL_PROVIDER,
  PublishError,
  type SendToRoblox,
  TEST_PROVIDER,
} from '../services/robloxPublisher.js';
import type { SettingsService } from '../services/settings.js';
import type { AnyDonationQueue, AnyIdempotencyStore, StorageInfo } from '../types.js';
import { AppError } from '../utils/errors.js';
import { DONATION_ID_RE } from './roblox.js';

const logsQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 200, 50),
  })
  .strict();

const overviewQuerySchema = z
  .object({
    limit: strictIntQueryParam(1, 200, 100),
    // Only events from this platform.
    provider: z.enum([...PROVIDER_NAMES, MANUAL_PROVIDER, TEST_PROVIDER]).optional(),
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

const manualDonationBodySchema = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^\w{3,20}$/, 'Isi username Roblox (3-20 huruf, angka, atau garis bawah)'),
    amount: z
      .number('Isi jumlah donasi')
      .int('Jumlah harus angka bulat')
      .min(1, 'Isi jumlah donasi')
      .max(1_000_000_000, 'Jumlah paling banyak Rp 1.000.000.000'),
    message: z.string().max(200, 'Pesan paling panjang 200 karakter').default(''),
  })
  .strict();

const donorNameBodySchema = z
  .object({
    id: z.string().regex(DONATION_ID_RE),
    username: z
      .string()
      .trim()
      .regex(/^\w{3,20}$/),
  })
  .strict();

const settingsBodySchema = z
  .object({
    // An empty value removes the setting.
    universeId: z
      .string()
      .trim()
      .regex(/^\d{0,20}$/, 'Universe ID hanya berisi angka')
      .transform((id) => id || null)
      .optional(),
    openCloudKey: z
      .string()
      .trim()
      .regex(/^[\x21-\x7E]{32,4096}$/, 'Open Cloud key itu tidak lengkap. Salin ulang seluruhnya')
      .optional(),
    testUsername: z
      .string()
      .trim()
      .regex(/^(\w{3,20})?$/, 'Isi username Roblox (3-20 huruf, angka, atau garis bawah)')
      .transform((username) => username || null)
      .optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Tidak ada yang disimpan');

export interface AdminRouterDeps {
  queue: AnyDonationQueue;
  idempotency: AnyIdempotencyStore;
  providers: ProviderRegistry;
  settings: SettingsService;
  storageInfo: StorageInfo;
  /** Returns null while push delivery is not set up. */
  getSender: () => Promise<SendToRoblox | null>;
  rateLimiter: RequestHandler;
  authFailureLimiter: RequestHandler;
  requireAuth: RequestHandler;
}

export function createAdminRouter({
  queue,
  idempotency,
  providers,
  settings,
  storageInfo,
  getSender,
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
        const { limit, provider } = req.validated.query as z.infer<typeof overviewQuerySchema>;
        const [providerNames, idempotencyStats, queueStatus, logs] = await Promise.all([
          providers.listNames(),
          idempotency.stats(),
          queue.getStatus(),
          queue.getLogs(limit, provider),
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
              ? 'Isi username saja, bukan link'
              : 'Key atau token harus 8-512 karakter tanpa spasi'
          );
        }

        const current = (await providers.list()).find((provider) => provider.name === name);
        if (body.data.enabled && !body.data.secret && !current?.hasSecret) {
          throw new AppError(400, 'Simpan key atau token dulu, baru nyalakan platform ini');
        }

        await providers.update(name, body.data);
        return res.json({ ok: true, providers: await providers.list() });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/donations/waiting',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    async (_req, res, next) => {
      try {
        return res.json({ ok: true, donations: await queue.getWaiting() });
      } catch (err) {
        return next(err);
      }
    }
  );

  // Delivered by polling, like any donation that was not pushed.
  router.post(
    '/donations',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    requireJsonContentType,
    createApiJsonParser('4kb'),
    guardJsonPayload,
    async (req, res, next) => {
      try {
        const body = manualDonationBodySchema.safeParse(req.body);
        if (!body.success) {
          throw new AppError(400, body.error.issues[0]?.message ?? 'Data donasi tidak valid');
        }
        await queue.enqueue(buildManualDonation(body.data));
        return res.json({ ok: true });
      } catch (err) {
        return next(err);
      }
    }
  );

  // For donors who typed their real name instead of their Roblox username.
  router.post(
    '/donations/name',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    requireJsonContentType,
    createApiJsonParser('4kb'),
    guardJsonPayload,
    validateRequest({
      body: donorNameBodySchema,
      errorMessage: 'Isi username Roblox (3-20 huruf, angka, atau garis bawah)',
    }),
    async (req, res, next) => {
      try {
        const { id, username } = req.validated.body as z.infer<typeof donorNameBodySchema>;
        if (!(await queue.correctDonorName(id, username))) {
          throw new AppError(409, 'Donasi ini sudah tampil di game atau sudah dihapus');
        }
        return res.json({ ok: true, donations: await queue.getWaiting() });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/settings',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    async (_req, res, next) => {
      try {
        return res.json({ ok: true, settings: await settings.summary() });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    '/settings',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    requireJsonContentType,
    createApiJsonParser('8kb'),
    guardJsonPayload,
    async (req, res, next) => {
      try {
        const body = settingsBodySchema.safeParse(req.body);
        if (!body.success) {
          throw new AppError(400, body.error.issues[0]?.message ?? 'Pengaturan tidak valid');
        }
        await settings.update(body.data);
        return res.json({ ok: true, settings: await settings.summary() });
      } catch (err) {
        return next(err);
      }
    }
  );

  // The only response that ever contains the key.
  router.post(
    '/settings/roblox-key',
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    async (_req, res, next) => {
      try {
        const key = await settings.generateRobloxKey();
        return res.json({ ok: true, key, settings: await settings.summary() });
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
      errorMessage: 'Isi username Roblox (3-20 huruf, angka, atau garis bawah)',
    }),
    async (req, res, next) => {
      try {
        const { username, via } = req.validated.body as z.infer<typeof robloxTestBodySchema>;
        const donation = buildTestDonation(username);
        if (via === 'poll') {
          await queue.enqueue(donation);
          return res.json({ ok: true });
        }
        const sendToRoblox = await getSender();
        if (!sendToRoblox) {
          throw new AppError(409, 'Isi Universe ID dan Open Cloud key di Pengaturan dulu');
        }
        try {
          await sendToRoblox(donation);
        } catch (err) {
          throw new AppError(
            503,
            err instanceof PublishError
              ? `Roblox menolak pesan (${err.message})`
              : 'Roblox tidak bisa dihubungi'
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

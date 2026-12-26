import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Knex } from 'knex';

import { type AppEnv, loadEnv } from './config/env.js';
import { createDbClient, verifyDbConnection } from './db/client.js';
import { ensureDatabaseSchema } from './db/schema.js';
import { createAdminAuthMiddleware } from './middlewares/adminAuth.js';
import { createAuthMiddleware } from './middlewares/auth.js';
import { createRateLimiters } from './middlewares/rateLimit.js';
import {
  apiNotFoundHandler,
  applySecurityMiddlewares,
  globalErrorHandler,
} from './middlewares/security.js';
import { emptyQuerySchema, validateRequest } from './middlewares/validate.js';
import { ProviderRegistry } from './providers/index.js';
import { createAdminRouter } from './routes/admin.js';
import { createRobloxRouter } from './routes/roblox.js';
import { createWebhookRouter } from './routes/webhook.js';
import { DbIdempotencyStore } from './services/dbIdempotency.js';
import { DbDonationQueue } from './services/dbQueue.js';
import { IdempotencyStore } from './services/idempotency.js';
import { createRoleLookup, type LookupRole } from './services/profiles.js';
import {
  DbProviderStore,
  MemoryProviderStore,
  type ProviderStore,
} from './services/providerStore.js';
import { DonationQueue } from './services/queue.js';
import { createRobloxPublisher, createRobloxSender } from './services/robloxPublisher.js';
import type { AnyDonationQueue, AnyIdempotencyStore, StorageInfo } from './types.js';
import { errorMessage } from './utils/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateAppOptions {
  webDistDir?: string;
  db?: Knex;
  lookupRole?: LookupRole;
  robloxApiUrl?: string;
  providerStore?: ProviderStore;
}

/**
 * Builds the configured Express application without binding a port.
 * Supports dependency injection (`options.db`, `options.lookupRole`, `options.robloxApiUrl`,
 * `options.providerStore`) for tests.
 */
export async function createApp(env: AppEnv, options: CreateAppOptions = {}) {
  const app = express();

  applySecurityMiddlewares(app, env);

  let db: Knex | null = options.db || null;
  let idempotency: AnyIdempotencyStore;
  let queue: AnyDonationQueue;

  const storageInfo: StorageInfo = {
    mode: env.STORAGE_MODE,
    dialect: env.DB_RESOLVED_CLIENT,
  };

  if (env.STORAGE_MODE === 'database') {
    if (!db) {
      db = createDbClient(env);
    }

    await verifyDbConnection(db);

    if (env.DB_AUTO_MIGRATE) {
      await ensureDatabaseSchema(db);
    }

    idempotency = new DbIdempotencyStore(db, {
      ttlMs: env.IDEMPOTENCY_TTL_MS,
      maxSize: env.IDEMPOTENCY_MAX_ITEMS,
    });

    queue = new DbDonationQueue(db, {
      maxQueueSize: env.QUEUE_MAX_ITEMS,
      leaseMs: env.QUEUE_LEASE_MS,
      retentionDays: env.DB_RETENTION_DAYS,
      idempotencyTtlMs: env.IDEMPOTENCY_TTL_MS,
      maxMemoryAlerts: env.ADMIN_LOG_MAX_ITEMS,
    });
  } else {
    idempotency = new IdempotencyStore({
      ttlMs: env.IDEMPOTENCY_TTL_MS,
      maxSize: env.IDEMPOTENCY_MAX_ITEMS,
    });

    queue = new DonationQueue({
      maxQueueSize: env.QUEUE_MAX_ITEMS,
      leaseMs: env.QUEUE_LEASE_MS,
      maxLogSize: env.ADMIN_LOG_MAX_ITEMS,
    });
  }

  // Provider secrets live in Supabase Vault, so like profiles they need Supabase Postgres.
  const providerStore =
    options.providerStore ??
    (db && env.DB_RESOLVED_CLIENT === 'pg' ? new DbProviderStore(db) : new MemoryProviderStore());
  const providers = new ProviderRegistry(providerStore, { maxAgeMs: env.WEBHOOK_MAX_AGE_MS });
  const rateLimiters = createRateLimiters();
  const requireRobloxAuth = createAuthMiddleware(env.ROBLOX_API_KEY);
  // Profiles only exist in Supabase Postgres; other storage modes have no admins.
  const lookupRole: LookupRole =
    options.lookupRole ??
    (db && env.DB_RESOLVED_CLIENT === 'pg' ? createRoleLookup(db) : async () => null);
  const requireAdminAuth = createAdminAuthMiddleware({
    supabaseUrl: env.SUPABASE_URL,
    lookupRole,
  });

  const sendToRoblox =
    env.ROBLOX_UNIVERSE_ID && env.ROBLOX_OPEN_CLOUD_KEY
      ? createRobloxSender({
          universeId: env.ROBLOX_UNIVERSE_ID,
          apiKey: env.ROBLOX_OPEN_CLOUD_KEY,
          topic: env.ROBLOX_MESSAGING_TOPIC,
          baseUrl: options.robloxApiUrl,
        })
      : null;
  const publish = sendToRoblox && createRobloxPublisher(sendToRoblox, queue);

  // Public liveness check (rate-limited, strict empty query, no sensitive metadata)
  app.get(
    '/api/health',
    rateLimiters.publicEndpoint,
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    (_req, res) => {
      res.json({ ok: true, status: 'healthy' });
    }
  );

  // Links for the public /donate page. Usernames are public; secrets are never part of this.
  app.get(
    '/api/donate-links',
    rateLimiters.publicEndpoint,
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    async (_req, res, next) => {
      try {
        res.json({ ok: true, links: await providers.listDonateLinks() });
      } catch (err) {
        next(err);
      }
    }
  );

  app.use(
    '/api/webhook',
    createWebhookRouter({
      providers,
      idempotency,
      queue,
      publish,
      rateLimiter: rateLimiters.webhook,
    })
  );

  app.use(
    '/api/roblox',
    createRobloxRouter({
      queue,
      rateLimiter: rateLimiters.roblox,
      requireAuth: requireRobloxAuth,
    })
  );

  app.use(
    '/api/admin',
    createAdminRouter({
      queue,
      idempotency,
      providers,
      storageInfo,
      sendToRoblox,
      rateLimiter: rateLimiters.admin,
      authFailureLimiter: rateLimiters.adminAuthFailure,
      requireAuth: requireAdminAuth,
    })
  );

  // Ensure unmatched /api/* routes never fall through to SPA index.html
  app.use('/api', apiNotFoundHandler);

  // Serve built Vite + React dashboard securely after all /api/* routes
  const distDir = path.resolve(options.webDistDir || path.resolve(__dirname, '..', 'web', 'dist'));
  const indexHtmlPath = path.resolve(distDir, 'index.html');

  if (fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(distDir, {
        index: false,
        dotfiles: 'ignore',
      })
    );

    app.get('*', rateLimiters.publicEndpoint, (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        return next();
      }
      return res.sendFile(indexHtmlPath);
    });
  }

  app.use(globalErrorHandler);

  return {
    app,
    services: {
      db,
      queue,
      idempotency,
      providers,
      storageInfo,
    },
  };
}

function isMainModule(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  return path.resolve(process.argv[1]) === __filename;
}

if (isMainModule()) {
  const env = loadEnv(process.env, { exitOnError: true });

  let appInstance: Awaited<ReturnType<typeof createApp>>;
  try {
    appInstance = await createApp(env);
  } catch (err) {
    console.error('[Startup Error] Failed to initialize application:', errorMessage(err));
    process.exit(1);
  }

  const { app, services } = appInstance;

  // Periodic cleanup of expired retention rows and idempotency keys
  let cleanupTimer: NodeJS.Timeout | null = null;
  if (env.STORAGE_MODE === 'database') {
    cleanupTimer = setInterval(async () => {
      try {
        if ('cleanupExpired' in services.queue) {
          await services.queue.cleanupExpired();
        }
        await services.idempotency.cleanupExpired();
      } catch (err) {
        console.error('[Cleanup Error]', errorMessage(err));
      }
    }, 60 * 60 * 1000);
    cleanupTimer.unref();
  }

  const server = app.listen(env.PORT, env.HOST, () => {
    const storageLabel =
      services.storageInfo.mode === 'database'
        ? `db:${services.storageInfo.dialect}`
        : 'memory';

    console.log(
      `[ro-dono-bridge] Listening on http://${env.HOST}:${env.PORT} (${env.NODE_ENV}) | Storage: ${storageLabel} | Roblox: ${env.ROBLOX_UNIVERSE_ID ? 'push + polling' : 'polling'}`
    );
  });

  const shutdown = (signal: NodeJS.Signals) => {
    console.log(`[ro-dono-bridge] Received ${signal}, shutting down gracefully...`);
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
    }
    server.close(async () => {
      if (services.db) {
        await services.db.destroy().catch(() => {});
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

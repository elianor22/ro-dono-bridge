import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { loadEnv } from './config/env.js';
import { createDbClient, verifyDbConnection } from './db/client.js';
import { ensureDatabaseSchema } from './db/schema.js';
import { createAuthMiddleware } from './middlewares/auth.js';
import { createRateLimiters } from './middlewares/rateLimit.js';
import {
  apiNotFoundHandler,
  applySecurityMiddlewares,
  globalErrorHandler,
} from './middlewares/security.js';
import { emptyQuerySchema, validateRequest } from './middlewares/validate.js';
import { createProviderRegistry } from './providers/index.js';
import { createAdminRouter } from './routes/admin.js';
import { createRobloxRouter } from './routes/roblox.js';
import { createWebhookRouter } from './routes/webhook.js';
import { DbIdempotencyStore } from './services/dbIdempotency.js';
import { DbDonationQueue } from './services/dbQueue.js';
import { IdempotencyStore } from './services/idempotency.js';
import { DonationQueue } from './services/queue.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Builds the configured Express application without binding a port.
 * Supports dependency injection (`options.db`) for tests.
 *
 * @param {ReturnType<typeof loadEnv>} env
 * @param {{ webDistDir?: string, db?: import('knex').Knex }} [options]
 */
export async function createApp(env, options = {}) {
  const app = express();

  applySecurityMiddlewares(app, env);

  let db = options.db || null;
  let idempotency;
  let queue;

  const storageInfo = {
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

  const providers = createProviderRegistry(env);
  const rateLimiters = createRateLimiters();
  const requireRobloxAuth = createAuthMiddleware(env.ROBLOX_API_KEY);
  const requireAdminAuth = createAuthMiddleware(env.ADMIN_API_KEY);

  // Public liveness check (rate-limited, strict empty query, no sensitive metadata)
  app.get(
    '/api/health',
    rateLimiters.publicEndpoint,
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    (_req, res) => {
      res.json({ ok: true, status: 'healthy' });
    }
  );

  app.use(
    '/api/webhook',
    createWebhookRouter({
      providers,
      idempotency,
      queue,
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

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  return path.resolve(process.argv[1]) === __filename;
}

if (isMainModule()) {
  const env = loadEnv(process.env, { exitOnError: true });

  let appInstance;
  try {
    appInstance = await createApp(env);
  } catch (err) {
    console.error('[Startup Error] Failed to initialize application:', err?.message || err);
    process.exit(1);
  }

  const { app, services } = appInstance;

  // Periodic cleanup of expired retention rows and idempotency keys
  let cleanupTimer = null;
  if (env.STORAGE_MODE === 'database') {
    cleanupTimer = setInterval(async () => {
      try {
        if (typeof services.queue.cleanupExpired === 'function') {
          await services.queue.cleanupExpired();
        }
        if (typeof services.idempotency.cleanupExpired === 'function') {
          await services.idempotency.cleanupExpired();
        }
      } catch (err) {
        console.error('[Cleanup Error]', err?.message || err);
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
      `[ro-dono-bridge] Listening on http://${env.HOST}:${env.PORT} (${env.NODE_ENV}) | Storage: ${storageLabel} | Providers: ${services.providers.listNames().join(', ')}`
    );
  });

  const shutdown = (signal) => {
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

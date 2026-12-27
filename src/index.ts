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
import { createCleanup } from './services/cleanup.js';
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
import {
  createRobloxPublisher,
  createRobloxSender,
  type SendToRoblox,
} from './services/robloxPublisher.js';
import {
  DbSettingsStore,
  hashKey,
  MemorySettingsStore,
  SettingsService,
  type SettingsStore,
} from './services/settings.js';
import type { AnyDonationQueue, AnyIdempotencyStore, StorageInfo } from './types.js';
import { errorMessage } from './utils/errors.js';
import { findProjectFile } from './utils/projectFile.js';

const __filename = fileURLToPath(import.meta.url);

export interface CreateAppOptions {
  webDistDir?: string;
  db?: Knex;
  lookupRole?: LookupRole;
  robloxApiUrl?: string;
  providerStore?: ProviderStore;
  settingsStore?: SettingsStore;
}

/**
 * Builds the configured Express application without binding a port.
 * Supports dependency injection (`options.db`, `options.lookupRole`, `options.robloxApiUrl`,
 * `options.providerStore`, `options.settingsStore`) for tests.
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
    retentionDays: env.STORAGE_MODE === 'database' ? env.DB_RETENTION_DAYS : null,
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

  // Settings and provider secrets use Supabase Vault, so like profiles they need Supabase Postgres.
  const providerStore =
    options.providerStore ??
    (db && env.DB_RESOLVED_CLIENT === 'pg' ? new DbProviderStore(db) : new MemoryProviderStore());
  const providers = new ProviderRegistry(providerStore, { maxAgeMs: env.WEBHOOK_MAX_AGE_MS });
  const settings = new SettingsService(
    options.settingsStore ??
      (db && env.DB_RESOLVED_CLIENT === 'pg' ? new DbSettingsStore(db) : new MemorySettingsStore()),
    {
      robloxKeyHash: env.ROBLOX_API_KEY ? hashKey(env.ROBLOX_API_KEY) : null,
      universeId: env.ROBLOX_UNIVERSE_ID ?? null,
      openCloudKey: env.ROBLOX_OPEN_CLOUD_KEY ?? null,
    }
  );
  const rateLimiters = createRateLimiters();
  const requireRobloxAuth = createAuthMiddleware(async () => (await settings.get()).robloxKeyHash);
  // Profiles only exist in Supabase Postgres; other storage modes have no admins.
  const lookupRole: LookupRole =
    options.lookupRole ??
    (db && env.DB_RESOLVED_CLIENT === 'pg' ? createRoleLookup(db) : async () => null);
  const requireAdminAuth = createAdminAuthMiddleware({
    supabaseUrl: env.SUPABASE_URL,
    lookupRole,
  });

  /** Null while the universe ID or Open Cloud key is missing. */
  const getSender = async (): Promise<SendToRoblox | null> => {
    const { universeId, openCloudKey } = await settings.get();
    return universeId && openCloudKey
      ? createRobloxSender({
          universeId,
          apiKey: openCloudKey,
          topic: env.ROBLOX_MESSAGING_TOPIC,
          baseUrl: options.robloxApiUrl,
        })
      : null;
  };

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

  // What the dashboard needs to sign in. Both values are public by design; serving them at runtime
  // means one build works for every Supabase project.
  app.get(
    '/api/config',
    rateLimiters.publicEndpoint,
    validateRequest({ query: emptyQuerySchema, errorMessage: 'Unexpected query parameters' }),
    (_req, res) => {
      res.json({
        supabaseUrl: env.SUPABASE_URL,
        supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      });
    }
  );

  app.use(
    '/api/webhook',
    createWebhookRouter({
      providers,
      idempotency,
      queue,
      getPublisher: async () => {
        const send = await getSender();
        return send && createRobloxPublisher(send, queue);
      },
      cleanup: createCleanup(queue, idempotency),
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
      settings,
      storageInfo,
      getSender,
      rateLimiter: rateLimiters.admin,
      authFailureLimiter: rateLimiters.adminAuthFailure,
      requireAuth: requireAdminAuth,
    })
  );

  // Ensure unmatched /api/* routes never fall through to SPA index.html
  app.use('/api', apiNotFoundHandler);

  // Serve built Vite + React dashboard securely after all /api/* routes
  const indexHtmlPath = options.webDistDir
    ? path.resolve(options.webDistDir, 'index.html')
    : findProjectFile('web/dist/index.html');

  const hasDashboard = indexHtmlPath !== null && fs.existsSync(indexHtmlPath);
  if (hasDashboard) {
    app.use(
      express.static(path.dirname(indexHtmlPath), {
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
    hasDashboard,
    services: {
      db,
      queue,
      idempotency,
      providers,
      storageInfo,
    },
  };
}

/** True when this file is the program itself, not imported by a test. Vercel loads it as a module. */
function isEntryPoint(): boolean {
  if (process.env.VERCEL) {
    return true;
  }
  if (!process.argv[1]) {
    return false;
  }
  return path.resolve(process.argv[1]) === __filename;
}

if (isEntryPoint()) {
  const env = loadEnv(process.env, { exitOnError: true });

  let appInstance: Awaited<ReturnType<typeof createApp>>;
  try {
    appInstance = await createApp(env);
  } catch (err) {
    console.error('[Startup Error] Failed to initialize application:', errorMessage(err));
    process.exit(1);
  }

  const { app, hasDashboard, services } = appInstance;

  const server = app.listen(env.PORT, env.HOST, () => {
    const storageLabel =
      services.storageInfo.mode === 'database'
        ? `db:${services.storageInfo.dialect}`
        : 'memory';

    // Browsers on Windows cannot open 0.0.0.0, which means every address of this computer.
    const host = env.HOST === '0.0.0.0' ? 'localhost' : env.HOST;
    console.log(
      `[ro-dono-bridge] Listening on http://${host}:${env.PORT} (${env.NODE_ENV}) | Storage: ${storageLabel}`
    );
    // One process serves both. In development the dashboard runs on Vite's own port instead.
    if (hasDashboard) {
      console.log('[ro-dono-bridge] Dashboard and API are both running on this address.');
    } else if (env.NODE_ENV === 'production') {
      console.error(
        '[ro-dono-bridge] The dashboard is missing, only the API is running. Run "npm run build", then start again.'
      );
    }
  });

  const shutdown = (signal: NodeJS.Signals) => {
    console.log(`[ro-dono-bridge] Received ${signal}, shutting down gracefully...`);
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

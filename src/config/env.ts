import 'dotenv/config';
import { z } from 'zod';
import type { DbDialect } from '../types.js';

type RawEnv = Record<string, string | undefined>;

const PLACEHOLDER_PREFIXES = ['replace_with_', 'changeme', 'example_', 'your_'];
const DB_PLACEHOLDER_MARKERS = ['your_project_ref', 'your_db_password', 'replace_with_'];

export function isNonPlaceholderSecret(value: string): boolean {
  const lower = value.toLowerCase();
  if (PLACEHOLDER_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  if (new Set(value).size < 8) {
    return false;
  }
  return true;
}

const secretSchema = (name: string, minLength = 32) =>
  z
    .string({
      error: (iss) => (iss.input === undefined ? `${name} is required` : `${name} must be a string`),
    })
    .trim()
    .min(minLength, `${name} must be at least ${minLength} characters`)
    .refine(isNonPlaceholderSecret, `${name} must not use a placeholder or low-entropy value`);

// Treats `NAME=` in .env the same as leaving the variable out.
const optionalEnv = <T extends z.ZodType>(schema: T) =>
  z.preprocess((val) => (val === '' ? undefined : val), schema.optional());

const booleanStringSchema = (defaultVal: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultVal ? 'true' : 'false')
    .transform((v) => v === 'true');

const corsOriginsSchema = z
  .string()
  .default('http://localhost:5173,http://localhost:3000')
  .transform((raw, ctx) => {
    const parts = raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    const origins: string[] = [];
    for (const part of parts) {
      if (part === '*') {
        ctx.addIssue({
          code: 'custom',
          message: 'CORS_ORIGINS must not contain wildcard "*"',
        });
        return z.NEVER;
      }
      try {
        const parsed = new URL(part);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('Unsupported protocol');
        }
        origins.push(parsed.origin);
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: `Invalid origin in CORS_ORIGINS: ${part}`,
        });
        return z.NEVER;
      }
    }
    return origins;
  });

// Tokens are trusted based on keys fetched from this origin, so plain http is only for local stacks.
const supabaseUrlSchema = z
  .string({ error: 'SUPABASE_URL is required' })
  .trim()
  .transform((raw, ctx) => {
    const url = URL.canParse(raw) ? new URL(raw) : null;
    const isLocal = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
    if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal))) {
      ctx.addIssue({ code: 'custom', message: 'SUPABASE_URL must be an https:// URL' });
      return z.NEVER;
    }
    return url.origin;
  });

/** True for databases hosted by Supabase, whether reached directly or through its pooler. */
export function isSupabaseDatabase(rawUrl: string): boolean {
  return URL.canParse(rawUrl) && /\.supabase\.(co|com)$/i.test(new URL(rawUrl).hostname);
}

/**
 * Vercel runs many short-lived instances. Supabase's transaction pooler (port 6543 on the same host)
 * is made for that, while they would use up the few connections of its session pooler.
 */
function useTransactionPooler(rawUrl: string): string {
  if (!URL.canParse(rawUrl)) {
    return rawUrl;
  }
  const url = new URL(rawUrl);
  if (url.hostname.endsWith('.pooler.supabase.com')) {
    url.port = '6543';
  }
  return url.href;
}

/** Hosts known to put exactly one trusted proxy in front of the app. */
function isBehindHostProxy(rawEnv: RawEnv): boolean {
  return Boolean(rawEnv.VERCEL || rawEnv.RENDER || rawEnv.RAILWAY_ENVIRONMENT_NAME);
}

function inferDbClientFromUrl(rawUrl: string): DbDialect | null {
  const parsed = new URL(rawUrl);
  if (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') {
    return 'pg';
  }
  if (parsed.protocol === 'mysql:') {
    return 'mysql2';
  }
  return null;
}

const dbFields = {
  STORAGE_MODE: z.enum(['database', 'memory']).optional(),
  DB_CLIENT: z.enum(['auto', 'pg', 'mysql2']).default('auto'),
  DATABASE_URL: z.string().trim().optional().default(''),
  DB_SSL: z.enum(['auto', 'true', 'false']).default('auto'),
  DB_SSL_REJECT_UNAUTHORIZED: booleanStringSchema(true),
  DB_SSL_CA: z.string().trim().optional().default(''),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  // Unset means on, except on Supabase: only supabase/migrations closes the tables to its Data API.
  DB_AUTO_MIGRATE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  DB_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
};

type DbFields = z.output<z.ZodObject<typeof dbFields>>;

function validateDbConfig(data: DbFields, ctx: z.RefinementCtx, forceDatabaseMode = false): void {
  const effectiveMode = forceDatabaseMode
    ? 'database'
    : data.STORAGE_MODE || (data.DATABASE_URL ? 'database' : 'memory');

  if (effectiveMode !== 'database') {
    return;
  }

  if (!data.DATABASE_URL) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'DATABASE_URL is required when STORAGE_MODE is "database"',
    });
    return;
  }

  const lowerUrl = data.DATABASE_URL.toLowerCase();
  if (DB_PLACEHOLDER_MARKERS.some((marker) => lowerUrl.includes(marker))) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'DATABASE_URL must not contain placeholder credentials',
    });
    return;
  }

  let inferredClient: DbDialect | null = null;
  try {
    inferredClient = inferDbClientFromUrl(data.DATABASE_URL);
  } catch {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'DATABASE_URL must be a valid URI',
    });
    return;
  }

  if (!inferredClient) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'DATABASE_URL must use postgres://, postgresql://, or mysql://',
    });
    return;
  }

  if (data.DB_CLIENT !== 'auto' && data.DB_CLIENT !== inferredClient) {
    ctx.addIssue({
      code: 'custom',
      path: ['DB_CLIENT'],
      message: `DB_CLIENT "${data.DB_CLIENT}" does not match DATABASE_URL protocol (${inferredClient})`,
    });
  }
}

const dbOnlyEnvSchema = z.object(dbFields).superRefine((data, ctx) => {
  validateDbConfig(data, ctx, true);
});

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().trim().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // Default 0 prevents X-Forwarded-For spoofing when exposed directly without a reverse proxy.
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    CORS_ORIGINS: corsOriginsSchema,

    SUPABASE_URL: supabaseUrlSchema,
    // Sent to every visitor's browser, so a secret key here would be a leak.
    SUPABASE_PUBLISHABLE_KEY: z
      .string({ error: 'SUPABASE_PUBLISHABLE_KEY is required' })
      .trim()
      .regex(/^(sb_publishable_|eyJ)\S+$/, 'must be the publishable key (sb_publishable_...)')
      .refine((key) => !key.endsWith('replace_me'), 'must not be a placeholder'),

    // Defaults for the Roblox settings, which are normally set in the dashboard. Push delivery needs
    // the last two; without them, Roblox servers only poll.
    ROBLOX_API_KEY: optionalEnv(secretSchema('ROBLOX_API_KEY', 32)),
    ROBLOX_UNIVERSE_ID: optionalEnv(z.string().regex(/^\d{1,20}$/, 'must be a numeric universe ID')),
    ROBLOX_OPEN_CLOUD_KEY: optionalEnv(secretSchema('ROBLOX_OPEN_CLOUD_KEY', 32)),
    ROBLOX_MESSAGING_TOPIC: z.string().regex(/^[\w-]{1,80}$/).default('Donation'),

    ...dbFields,

    WEBHOOK_MAX_AGE_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
    QUEUE_MAX_ITEMS: z.coerce.number().int().min(100).max(10000).default(2000),
    QUEUE_LEASE_MS: z.coerce.number().int().min(5000).max(300000).default(30000),
    IDEMPOTENCY_TTL_MS: z.coerce.number().int().min(60000).max(604800000).default(86400000),
    IDEMPOTENCY_MAX_ITEMS: z.coerce.number().int().min(500).max(20000).default(5000),
    ADMIN_LOG_MAX_ITEMS: z.coerce.number().int().min(20).max(1000).default(200),
  })
  .superRefine((data, ctx) => {
    if (Boolean(data.ROBLOX_UNIVERSE_ID) !== Boolean(data.ROBLOX_OPEN_CLOUD_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['ROBLOX_OPEN_CLOUD_KEY'],
        message: 'ROBLOX_UNIVERSE_ID and ROBLOX_OPEN_CLOUD_KEY must be set together',
      });
    }

    validateDbConfig(data, ctx, false);
  });

interface LoadEnvOptions {
  exitOnError?: boolean;
}

function formatAndHandleError(error: z.ZodError, exitOnError: boolean): never {
  const issues = error.issues.map(
    (issue) => ` - ${issue.path.join('.') || 'env'}: ${issue.message}`
  );
  console.error('[Startup Error] Invalid environment configuration:\n' + issues.join('\n'));
  if (exitOnError) {
    console.error('Run "npm run setup" to create .env, or see .env.example.');
    process.exit(1);
  }
  throw new Error('Invalid environment configuration');
}

/**
 * Validates database-only environment variables (least-privilege for Knex migrations/seeds).
 * Does not require API keys or webhook secrets.
 */
export function loadDbEnv(
  rawEnv: RawEnv = process.env,
  { exitOnError = false }: LoadEnvOptions = {}
) {
  const result = dbOnlyEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    formatAndHandleError(result.error, exitOnError);
  }

  const data = result.data;
  const resolvedDbClient =
    data.DB_CLIENT === 'auto' ? inferDbClientFromUrl(data.DATABASE_URL) : data.DB_CLIENT;

  return Object.freeze({
    ...data,
    STORAGE_MODE: 'database' as const,
    DB_AUTO_MIGRATE: data.DB_AUTO_MIGRATE ?? !isSupabaseDatabase(data.DATABASE_URL),
    DB_RESOLVED_CLIENT: resolvedDbClient,
  });
}

/**
 * Validates full application environment variables fail-closed.
 * Never logs secret values (including DATABASE_URL credentials) on failure.
 */
export function loadEnv(
  rawEnv: RawEnv = process.env,
  { exitOnError = false }: LoadEnvOptions = {}
) {
  const result = envSchema.safeParse({
    ...rawEnv,
    TRUST_PROXY: rawEnv.TRUST_PROXY || (isBehindHostProxy(rawEnv) ? '1' : undefined),
  });

  if (!result.success) {
    formatAndHandleError(result.error, exitOnError);
  }

  const data = result.data;
  const resolvedMode = data.STORAGE_MODE || (data.DATABASE_URL ? 'database' : 'memory');
  const resolvedDbClient =
    resolvedMode === 'database'
      ? data.DB_CLIENT === 'auto'
        ? inferDbClientFromUrl(data.DATABASE_URL)
        : data.DB_CLIENT
      : null;

  return Object.freeze({
    ...data,
    DATABASE_URL: rawEnv.VERCEL ? useTransactionPooler(data.DATABASE_URL) : data.DATABASE_URL,
    STORAGE_MODE: resolvedMode,
    DB_AUTO_MIGRATE: data.DB_AUTO_MIGRATE ?? !isSupabaseDatabase(data.DATABASE_URL),
    DB_RESOLVED_CLIENT: resolvedDbClient,
  });
}

export type DbEnv = ReturnType<typeof loadDbEnv>;
export type AppEnv = ReturnType<typeof loadEnv>;

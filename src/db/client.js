import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import knex from 'knex';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export const MIGRATIONS_DIR = path.resolve(__dirname, 'migrations');
export const SEEDS_DIR = path.resolve(__dirname, 'seeds');

function buildSslConfig(env, parsedUrl) {
  if (env.DB_SSL === 'false') {
    return undefined;
  }

  const sslMode = (parsedUrl.searchParams.get('sslmode') || '').toLowerCase();
  const isLocalHost = LOCAL_HOSTS.has(parsedUrl.hostname.toLowerCase());
  const shouldEnableSsl =
    env.DB_SSL === 'true' ||
    sslMode === 'require' ||
    sslMode === 'verify-ca' ||
    sslMode === 'verify-full' ||
    (!isLocalHost && env.DB_RESOLVED_CLIENT === 'pg');

  if (!shouldEnableSsl) {
    return undefined;
  }

  const sslConfig = {
    rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED,
  };

  if (env.DB_SSL_CA) {
    if (env.DB_SSL_CA.includes('-----BEGIN')) {
      sslConfig.ca = env.DB_SSL_CA;
    } else {
      const resolvedCaPath = path.resolve(env.DB_SSL_CA);
      sslConfig.ca = fs.readFileSync(resolvedCaPath, 'utf8');
    }
  }

  return sslConfig;
}

/**
 * Builds a dialect-aware Knex configuration for PostgreSQL (Supabase) or MySQL.
 * Shared between runtime startup and the Knex CLI (`knexfile.js`).
 *
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 */
export function buildKnexConfig(env) {
  if (env.STORAGE_MODE !== 'database' || !env.DATABASE_URL || !env.DB_RESOLVED_CLIENT) {
    throw new Error('Database configuration requires STORAGE_MODE=database and a valid DATABASE_URL');
  }

  const parsedUrl = new URL(env.DATABASE_URL);
  const client = env.DB_RESOLVED_CLIENT;
  const defaultPort = client === 'pg' ? 5432 : 3306;
  const ssl = buildSslConfig(env, parsedUrl);

  const connection = {
    host: parsedUrl.hostname,
    port: parsedUrl.port ? Number(parsedUrl.port) : defaultPort,
    user: decodeURIComponent(parsedUrl.username),
    password: decodeURIComponent(parsedUrl.password),
    database: parsedUrl.pathname.replace(/^\//, ''),
    ...(ssl ? { ssl } : {}),
  };

  return {
    client,
    connection,
    pool: {
      min: 0,
      max: env.DB_POOL_MAX,
      acquireTimeoutMillis: 10_000,
    },
    migrations: {
      directory: MIGRATIONS_DIR,
      tableName: 'knex_migrations',
    },
    seeds: {
      directory: SEEDS_DIR,
    },
  };
}

/**
 * Creates a Knex query builder instance supporting both PostgreSQL (Supabase) and MySQL.
 *
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 */
export function createDbClient(env) {
  return knex(buildKnexConfig(env));
}

/**
 * Verifies database connectivity at startup (fail-closed).
 *
 * @param {import('knex').Knex} db
 */
export async function verifyDbConnection(db) {
  await db.raw('SELECT 1');
}

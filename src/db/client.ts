import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ConnectionOptions } from 'node:tls';
import knex, { type Knex } from 'knex';
import { type AppEnv, type DbEnv, isSupabaseDatabase } from '../config/env.js';
import { findProjectFile } from '../utils/projectFile.js';
import { StableNameMigrationSource } from './migrationSource.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export const MIGRATIONS_DIR = path.resolve(__dirname, 'migrations');
export const SEEDS_DIR = path.resolve(__dirname, 'seeds');
/** Supabase signs its database certificates with its own CA, which Node does not know. */
const SUPABASE_CA_FILE = 'certs/supabase-ca.crt';

function buildSslConfig(
  env: AppEnv | DbEnv,
  parsedUrl: URL
): Pick<ConnectionOptions, 'rejectUnauthorized' | 'ca'> | undefined {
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

  const sslConfig: Pick<ConnectionOptions, 'rejectUnauthorized' | 'ca'> = {
    rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED,
  };

  if (env.DB_SSL_CA.includes('-----BEGIN')) {
    sslConfig.ca = env.DB_SSL_CA;
  } else if (env.DB_SSL_CA) {
    sslConfig.ca = fs.readFileSync(path.resolve(env.DB_SSL_CA), 'utf8');
  } else if (isSupabaseDatabase(env.DATABASE_URL)) {
    const caPath = findProjectFile(SUPABASE_CA_FILE);
    if (!caPath) {
      throw new Error(`Missing ${SUPABASE_CA_FILE}, needed for a secure database connection`);
    }
    sslConfig.ca = fs.readFileSync(caPath, 'utf8');
  }

  return sslConfig;
}

/**
 * Builds a dialect-aware Knex configuration for PostgreSQL (Supabase) or MySQL.
 * Shared between runtime startup and the Knex CLI (`knexfile.js`).
 */
export function buildKnexConfig(env: AppEnv | DbEnv) {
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
    // Keep bound values, such as webhook secrets, out of error messages and logs.
    compileSqlOnError: false,
    pool: {
      min: 0,
      max: env.DB_POOL_MAX,
      acquireTimeoutMillis: 10_000,
    },
    migrations: {
      migrationSource: new StableNameMigrationSource(MIGRATIONS_DIR),
      tableName: 'knex_migrations',
    },
    seeds: {
      directory: SEEDS_DIR,
    },
  } satisfies Knex.Config;
}

/**
 * Creates a Knex query builder instance supporting both PostgreSQL (Supabase) and MySQL.
 */
export function createDbClient(env: AppEnv | DbEnv): Knex {
  return knex(buildKnexConfig(env));
}

/**
 * Verifies database connectivity at startup (fail-closed).
 */
export async function verifyDbConnection(db: Knex): Promise<void> {
  await db.raw('SELECT 1');
}

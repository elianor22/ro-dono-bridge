import type { Knex } from 'knex';
import { MIGRATIONS_DIR } from './client.js';
import { StableNameMigrationSource } from './migrationSource.js';

/**
 * Runs all pending Knex migrations so runtime auto-migration and CLI migrations
 * share the exact same single source of truth (`src/db/migrations/`).
 */
export async function ensureDatabaseSchema(db: Knex): Promise<void> {
  await db.migrate.latest({
    migrationSource: new StableNameMigrationSource(MIGRATIONS_DIR),
    tableName: 'knex_migrations',
  });
}

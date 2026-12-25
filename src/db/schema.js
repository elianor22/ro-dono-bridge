import { MIGRATIONS_DIR } from './client.js';

/**
 * Runs all pending Knex migrations so runtime auto-migration and CLI migrations
 * share the exact same single source of truth (`src/db/migrations/`).
 *
 * @param {import('knex').Knex} db
 */
export async function ensureDatabaseSchema(db) {
  await db.migrate.latest({
    directory: MIGRATIONS_DIR,
    tableName: 'knex_migrations',
  });
}

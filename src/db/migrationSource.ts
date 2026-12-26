import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Knex } from 'knex';

const MIGRATION_FILE_RE = /^\d+_.+(?<!\.d)\.[jt]s$/;

/**
 * Loads migrations from `.ts` sources (tsx) or compiled `.js` files (dist) under one stable name.
 *
 * Knex records the file name, extension included, in `knex_migrations` and refuses to run when a
 * recorded file is missing. Always reporting `.js` keeps databases migrated before the TypeScript
 * port valid, and lets dev (`.ts`) and production (`.js`) share the same database.
 */
export class StableNameMigrationSource implements Knex.MigrationSource<string> {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async getMigrations(): Promise<string[]> {
    const files = await fs.readdir(this.#directory);
    return files.filter((file) => MIGRATION_FILE_RE.test(file)).sort();
  }

  getMigrationName(file: string): string {
    return file.replace(/\.ts$/, '.js');
  }

  async getMigration(file: string): Promise<Knex.Migration> {
    return import(pathToFileURL(path.join(this.#directory, file)).href);
  }
}

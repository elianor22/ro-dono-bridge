import crypto from 'node:crypto';
import type { Knex } from 'knex';
import { AppError } from '../utils/errors.js';

// Other bridge instances see a change after at most this long.
const CACHE_TTL_MS = 10_000;

const UNDEFINED_TABLE = '42P01';

export interface Settings {
  /** SHA-256 (hex) of the key the game sends. */
  robloxKeyHash: string | null;
  universeId: string | null;
  openCloudKey: string | null;
  /** Roblox username filled in on the test form. */
  testUsername: string | null;
}

export type SettingsChange = Partial<Settings>;

export interface SettingsStore {
  get(): Promise<Settings>;
  save(change: SettingsChange): Promise<void>;
}

export interface SettingsSummary {
  hasRobloxKey: boolean;
  universeId: string | null;
  hasOpenCloudKey: boolean;
  testUsername: string | null;
}

const EMPTY: Settings = {
  robloxKeyHash: null,
  universeId: null,
  openCloudKey: null,
  testUsername: null,
};

export function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

function isMissingTable(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === UNDEFINED_TABLE;
}

/** Keeps settings in process memory, for databases without Supabase Vault and for tests. */
export class MemorySettingsStore implements SettingsStore {
  #settings = EMPTY;

  async get(): Promise<Settings> {
    return this.#settings;
  }

  async save(change: SettingsChange): Promise<void> {
    this.#settings = { ...this.#settings, ...change };
  }
}

/** Stores settings in `app_settings`, with the Open Cloud key encrypted by Supabase Vault. */
export class DbSettingsStore implements SettingsStore {
  readonly #db: Knex;

  constructor(db: Knex) {
    this.#db = db;
  }

  async get(): Promise<Settings> {
    try {
      const row = await this.#db('app_settings as a')
        .leftJoin('vault.decrypted_secrets as s', 's.id', 'a.open_cloud_secret_id')
        .select({
          robloxKeyHash: 'a.roblox_key_hash',
          universeId: 'a.universe_id',
          openCloudKey: 's.decrypted_secret',
          testUsername: 'a.test_username',
        })
        .first();
      return row ?? EMPTY;
    } catch (err) {
      // After an update, .env keeps working until "npm run setup" has added the table.
      if (isMissingTable(err)) {
        return EMPTY;
      }
      throw err;
    }
  }

  async save(change: SettingsChange): Promise<void> {
    const { robloxKeyHash, universeId, openCloudKey, testUsername } = change;
    try {
      await this.#db.transaction(async (trx) => {
        await trx('app_settings').insert({ id: true }).onConflict('id').ignore();
        const row = await trx('app_settings').select('open_cloud_secret_id').forUpdate().first();

        let secretId: string | null = row.open_cloud_secret_id;
        if (openCloudKey) {
          if (secretId) {
            await trx.raw('select vault.update_secret(?::uuid, ?)', [secretId, openCloudKey]);
          } else {
            const created = await trx.raw('select vault.create_secret(?, ?) as id', [
              openCloudKey,
              'roblox_open_cloud_key',
            ]);
            secretId = created.rows[0].id;
          }
        }

        await trx('app_settings').update({
          open_cloud_secret_id: secretId,
          updated_at: trx.fn.now(),
          ...(robloxKeyHash === undefined ? {} : { roblox_key_hash: robloxKeyHash }),
          ...(universeId === undefined ? {} : { universe_id: universeId }),
          ...(testUsername === undefined ? {} : { test_username: testUsername }),
        });
      });
    } catch (err) {
      if (isMissingTable(err)) {
        throw new AppError(503, 'Jalankan "npm run setup" sekali untuk memperbarui database, lalu coba lagi');
      }
      throw err;
    }
  }
}

/**
 * Current settings: what the dashboard saved, or else what .env provides. Cached so that requests
 * with a wrong key do not reach the database.
 */
export class SettingsService {
  readonly #store: SettingsStore;
  readonly #defaults: Settings;
  #cache: { expiresAt: number; settings: Promise<Settings> } | null = null;

  constructor(store: SettingsStore, defaults: SettingsChange = {}) {
    this.#store = store;
    this.#defaults = { ...EMPTY, ...defaults };
  }

  async #load(): Promise<Settings> {
    const saved = await this.#store.get();
    return {
      robloxKeyHash: saved.robloxKeyHash ?? this.#defaults.robloxKeyHash,
      universeId: saved.universeId ?? this.#defaults.universeId,
      openCloudKey: saved.openCloudKey ?? this.#defaults.openCloudKey,
      testUsername: saved.testUsername ?? this.#defaults.testUsername,
    };
  }

  get(): Promise<Settings> {
    if (!this.#cache || this.#cache.expiresAt <= Date.now()) {
      const cache = { expiresAt: Date.now() + CACHE_TTL_MS, settings: this.#load() };
      this.#cache = cache;
      cache.settings.catch(() => {
        // Do not cache a failure.
        if (this.#cache === cache) {
          this.#cache = null;
        }
      });
    }
    return this.#cache.settings;
  }

  /** For the dashboard: read fresh and without revealing secrets. */
  async summary(): Promise<SettingsSummary> {
    const settings = await this.#load();
    return {
      hasRobloxKey: Boolean(settings.robloxKeyHash),
      universeId: settings.universeId,
      hasOpenCloudKey: Boolean(settings.openCloudKey),
      testUsername: settings.testUsername,
    };
  }

  async update(change: SettingsChange): Promise<void> {
    await this.#store.save(change);
    this.#cache = null;
  }

  /** Replaces the key the game sends; the old one stops working. The new key is only returned here. */
  async generateRobloxKey(): Promise<string> {
    const key = crypto.randomBytes(32).toString('hex');
    await this.update({ robloxKeyHash: hashKey(key) });
    return key;
  }
}

import type { Knex } from 'knex';

export interface ProviderConfig {
  name: string;
  enabled: boolean;
  secret: string | null;
  /** Public account name on the platform, for the /donate page. */
  username?: string | null;
}

export interface ProviderChange {
  enabled?: boolean;
  secret?: string;
  username?: string | null;
}

export interface ProviderStore {
  list(): Promise<ProviderConfig[]>;
  save(name: string, change: ProviderChange): Promise<void>;
}

/** Keeps settings in process memory, for STORAGE_MODE=memory and tests. */
export class MemoryProviderStore implements ProviderStore {
  readonly #configs = new Map<string, ProviderConfig>();

  constructor(initial: ProviderConfig[] = []) {
    for (const config of initial) {
      this.#configs.set(config.name, config);
    }
  }

  async list(): Promise<ProviderConfig[]> {
    return Array.from(this.#configs.values());
  }

  async save(name: string, change: ProviderChange): Promise<void> {
    const current = this.#configs.get(name) ?? { name, enabled: false, secret: null };
    this.#configs.set(name, { ...current, ...change });
  }
}

/** Stores settings in `webhook_providers`, with secrets encrypted by Supabase Vault. */
export class DbProviderStore implements ProviderStore {
  readonly #db: Knex;

  constructor(db: Knex) {
    this.#db = db;
  }

  async list(): Promise<ProviderConfig[]> {
    return this.#db('webhook_providers as p')
      .leftJoin('vault.decrypted_secrets as s', 's.id', 'p.secret_id')
      .select('p.*', 's.decrypted_secret as secret');
  }

  async save(name: string, { enabled, secret, username }: ProviderChange): Promise<void> {
    await this.#db.transaction(async (trx) => {
      await trx('webhook_providers').insert({ name }).onConflict('name').ignore();
      const row = await trx<{ name: string; secret_id: string | null }>('webhook_providers')
        .select('secret_id')
        .where({ name })
        .forUpdate()
        .first();

      let secretId = row?.secret_id ?? null;
      if (secret !== undefined) {
        if (secretId) {
          await trx.raw('select vault.update_secret(?::uuid, ?)', [secretId, secret]);
        } else {
          const created = await trx.raw('select vault.create_secret(?, ?) as id', [
            secret,
            `webhook_provider_${name}`,
          ]);
          secretId = created.rows[0].id;
        }
      }

      await trx('webhook_providers')
        .where({ name })
        .update({
          secret_id: secretId,
          updated_at: trx.fn.now(),
          ...(enabled === undefined ? {} : { enabled }),
          ...(username === undefined ? {} : { username }),
        });
    });
  }
}

import type { ProviderChange, ProviderStore } from '../services/providerStore.js';
import type { BaseProvider } from './base.js';
import { SaweriaProvider } from './saweria.js';
import { SociabuzzProvider } from './sociabuzz.js';
import { TrakteerProvider } from './trakteer.js';

// Other bridge instances see a settings change after at most this long.
const CACHE_TTL_MS = 30_000;

/**
 * Supported platforms. An explicit map prevents dynamic module lookup via `:provider`.
 * To add one: write an adapter extending BaseProvider and register it here.
 */
const ADAPTERS = {
  saweria: {
    create: (secret, options) => new SaweriaProvider(secret, options),
    donateUrl: (username) => `https://saweria.co/${username}`,
  },
  trakteer: {
    create: (secret) => new TrakteerProvider(secret),
    donateUrl: (username) => `https://trakteer.id/${username}/tip`,
    // The page behind Trakteer's own overlay button; the other platforms refuse to be framed.
    embedUrl: (username) => `https://trakteer.id/v1/${username}/tip/embed/modal`,
  },
  sociabuzz: {
    create: (secret) => new SociabuzzProvider(secret),
    donateUrl: (username) => `https://sociabuzz.com/${username}/tribe`,
  },
} satisfies Record<
  string,
  DonateUrls & { create: (secret: string, options: { maxAgeMs: number }) => BaseProvider }
>;

export type ProviderName = keyof typeof ADAPTERS;
export const PROVIDER_NAMES = Object.keys(ADAPTERS) as [ProviderName, ...ProviderName[]];

export interface ProviderSummary {
  name: ProviderName;
  enabled: boolean;
  hasSecret: boolean;
  username: string | null;
}

interface DonateUrls {
  donateUrl: (username: string) => string;
  embedUrl?: (username: string) => string;
}

export interface DonateLink {
  name: ProviderName;
  url: string;
  /** Donation form that may be shown inside our own page, where the platform offers one. */
  embedUrl?: string;
}

interface ActiveProviders {
  adapters: Map<string, BaseProvider>;
  donateLinks: DonateLink[];
}

/** Resolves enabled providers from stored settings, cached so webhook floods do not reach the DB. */
export class ProviderRegistry {
  readonly #store: ProviderStore;
  readonly #maxAgeMs: number;
  #cache: { expiresAt: number; active: Promise<ActiveProviders> } | null = null;

  constructor(store: ProviderStore, { maxAgeMs }: { maxAgeMs: number }) {
    this.#store = store;
    this.#maxAgeMs = maxAgeMs;
  }

  async #load(): Promise<ActiveProviders> {
    const configs = new Map((await this.#store.list()).map((config) => [config.name, config]));
    const adapters = new Map<string, BaseProvider>();
    const donateLinks: DonateLink[] = [];
    for (const name of PROVIDER_NAMES) {
      const config = configs.get(name);
      if (config?.enabled && config.secret) {
        adapters.set(name, ADAPTERS[name].create(config.secret, { maxAgeMs: this.#maxAgeMs }));
        if (config.username) {
          const adapter: DonateUrls = ADAPTERS[name];
          donateLinks.push({
            name,
            url: adapter.donateUrl(config.username),
            embedUrl: adapter.embedUrl?.(config.username),
          });
        }
      }
    }
    return { adapters, donateLinks };
  }

  #active(): Promise<ActiveProviders> {
    if (!this.#cache || this.#cache.expiresAt <= Date.now()) {
      const cache = { expiresAt: Date.now() + CACHE_TTL_MS, active: this.#load() };
      this.#cache = cache;
      cache.active.catch(() => {
        // Do not cache a failure.
        if (this.#cache === cache) {
          this.#cache = null;
        }
      });
    }
    return this.#cache.active;
  }

  /** Returns null when the provider is unknown, disabled or has no secret. */
  async get(name: string): Promise<BaseProvider | null> {
    return (await this.#active()).adapters.get(name) ?? null;
  }

  async listNames(): Promise<string[]> {
    return Array.from((await this.#active()).adapters.keys());
  }

  /** Public donation pages, only for providers whose webhook is on, so no donation goes unseen. */
  async listDonateLinks(): Promise<DonateLink[]> {
    return (await this.#active()).donateLinks;
  }

  /** Every supported provider, read fresh and without revealing secrets. */
  async list(): Promise<ProviderSummary[]> {
    const configs = new Map((await this.#store.list()).map((config) => [config.name, config]));
    return PROVIDER_NAMES.map((name) => ({
      name,
      enabled: configs.get(name)?.enabled ?? false,
      hasSecret: Boolean(configs.get(name)?.secret),
      username: configs.get(name)?.username ?? null,
    }));
  }

  async update(name: ProviderName, change: ProviderChange): Promise<void> {
    await this.#store.save(name, change);
    this.#cache = null;
  }
}

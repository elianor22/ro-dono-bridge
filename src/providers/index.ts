import type { AppEnv } from '../config/env.js';
import type { BaseProvider } from './base.js';
import { SaweriaProvider } from './saweria.js';

const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,32}$/;

/**
 * Creates an explicit registry of enabled donation providers.
 * Using an explicit Map prevents dynamic filesystem/module traversal via `:provider`.
 */
export function createProviderRegistry(env: AppEnv) {
  const providers = new Map<string, BaseProvider>([
    [
      'saweria',
      new SaweriaProvider(env.SAWERIA_WEBHOOK_SECRET, {
        maxAgeMs: env.WEBHOOK_MAX_AGE_MS,
      }),
    ],
  ]);

  return {
    get(name: string): BaseProvider | null {
      if (typeof name !== 'string' || !PROVIDER_NAME_RE.test(name)) {
        return null;
      }
      return providers.get(name) || null;
    },

    listNames(): string[] {
      return Array.from(providers.keys());
    },
  };
}

export type ProviderRegistry = ReturnType<typeof createProviderRegistry>;

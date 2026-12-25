import { SaweriaProvider } from './saweria.js';

const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,32}$/;

/**
 * Creates an explicit registry of enabled donation providers.
 * Using an explicit Map prevents dynamic filesystem/module traversal via `:provider`.
 *
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 */
export function createProviderRegistry(env) {
  const providers = new Map([
    [
      'saweria',
      new SaweriaProvider(env.SAWERIA_WEBHOOK_SECRET, {
        maxAgeMs: env.WEBHOOK_MAX_AGE_MS,
      }),
    ],
  ]);

  return {
    /**
     * @param {string} name
     */
    get(name) {
      if (typeof name !== 'string' || !PROVIDER_NAME_RE.test(name)) {
        return null;
      }
      return providers.get(name) || null;
    },

    listNames() {
      return Array.from(providers.keys());
    },
  };
}

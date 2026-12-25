import crypto from 'node:crypto';
import { z } from 'zod';

/**
 * Standard normalized donation payload sent to Roblox & admin logs.
 * PII (such as donor email) must NEVER appear in this schema.
 */
export const NormalizedDonationSchema = z
  .object({
    id: z.string().min(1).max(160),
    provider: z.string().regex(/^[a-z0-9_-]{1,32}$/),
    transactionId: z.string().min(1).max(128),
    donorName: z.string().min(1).max(50),
    amount: z.number().int().min(1).max(1_000_000_000),
    currency: z.string().regex(/^[A-Z]{3,10}$/),
    message: z.string().max(200),
    createdAt: z.iso.datetime(),
    receivedAt: z.iso.datetime(),
  })
  .strict();

/**
 * @typedef {z.infer<typeof NormalizedDonationSchema>} NormalizedDonation
 */

/**
 * Base adapter interface for donation webhook providers.
 * Every provider adapter must implement `verifySignature(req)` and `parseAndValidate(body)`.
 */
export class BaseProvider {
  /**
   * @param {string} name
   */
  constructor(name) {
    if (new.target === BaseProvider) {
      throw new Error('BaseProvider is abstract and cannot be instantiated directly');
    }
    this.name = name;
  }

  /**
   * Verifies the cryptographic signature/secret on the incoming webhook request.
   * Must throw WebhookAuthError on failure.
   *
   * @param {import('express').Request} _req
   */
  verifySignature(_req) {
    throw new Error(`${this.name}: verifySignature() is not implemented`);
  }

  /**
   * Validates the webhook body strictly with Zod, sanitizes user strings,
   * and returns a NormalizedDonation object.
   * Must throw WebhookValidationError on invalid payloads.
   *
   * @param {unknown} _body
   * @returns {NormalizedDonation}
   */
  parseAndValidate(_body) {
    throw new Error(`${this.name}: parseAndValidate() is not implemented`);
  }

  /**
   * Verifies an HMAC-SHA256 hex signature (optionally prefixed with "sha256=")
   * against a raw request Buffer using constant-time comparison.
   *
   * @param {Buffer | undefined} rawBody
   * @param {string} secret
   * @param {string | undefined} providedSignature
   * @returns {boolean}
   */
  static verifyHmacSha256Hex(rawBody, secret, providedSignature) {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      return false;
    }
    if (typeof secret !== 'string' || secret.length === 0) {
      return false;
    }
    if (
      typeof providedSignature !== 'string' ||
      providedSignature.length === 0 ||
      providedSignature.length > 80
    ) {
      return false;
    }

    const normalized = providedSignature.trim().replace(/^sha256=/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalized)) {
      return false;
    }

    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const providedBuf = Buffer.from(normalized, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');

    if (providedBuf.length !== expectedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  /**
   * Constant-time comparison for shared-secret webhook headers (e.g. X-Webhook-Token).
   *
   * @param {string | undefined} provided
   * @param {string} expected
   * @returns {boolean}
   */
  static timingSafeEqualToken(provided, expected) {
    if (typeof provided !== 'string' || typeof expected !== 'string') {
      return false;
    }
    if (
      provided.length === 0 ||
      provided.length > 512 ||
      expected.length === 0
    ) {
      return false;
    }
    const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
    const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(a, b);
  }
}

import crypto from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { sanitizeDonorName, sanitizeMessage } from '../services/sanitizer.js';
import { WebhookValidationError } from '../utils/errors.js';

/**
 * Standard normalized donation payload sent to Roblox & admin logs.
 * PII (such as donor email) must NEVER appear in this schema.
 */
const NormalizedDonationSchema = z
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

export type NormalizedDonation = z.infer<typeof NormalizedDonationSchema>;

/** Builds the standard payload from untrusted provider values, sanitizing all user text. */
export function normalizeDonation(
  provider: string,
  input: {
    transactionId: string;
    donorName: string | null | undefined;
    amount: number;
    currency: string;
    message: string | null | undefined;
    createdAt: string | null | undefined;
    now: number;
  }
): NormalizedDonation {
  const createdMs = Date.parse(input.createdAt ?? '');
  const result = NormalizedDonationSchema.safeParse({
    id: `${provider}:${input.transactionId}`,
    provider,
    transactionId: input.transactionId,
    donorName: sanitizeDonorName(input.donorName),
    amount: Math.max(1, Math.round(input.amount)),
    currency: input.currency,
    message: sanitizeMessage(input.message),
    createdAt: new Date(Number.isNaN(createdMs) ? input.now : createdMs).toISOString(),
    receivedAt: new Date(input.now).toISOString(),
  });
  if (!result.success) {
    throw new WebhookValidationError('Invalid normalized donation payload');
  }
  return result.data;
}


/**
 * Base adapter interface for donation webhook providers.
 * Every provider adapter must implement `verifySignature(req)` and `parseAndValidate(body)`.
 */
export abstract class BaseProvider {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  /**
   * Verifies the cryptographic signature/secret on the incoming webhook request.
   * Must throw WebhookAuthError on failure.
   */
  abstract verifySignature(req: Request): void;

  /**
   * Whether an authenticated body comes from the platform's "send test" button. Tests are logged
   * but never queued, so they do not show up in the game as donations.
   */
  isTest(_body: unknown): boolean {
    return false;
  }

  /**
   * Validates the webhook body strictly with Zod, sanitizes user strings,
   * and returns a NormalizedDonation object.
   * Must throw WebhookValidationError on invalid payloads.
   */
  abstract parseAndValidate(body: unknown): NormalizedDonation;

  /**
   * Verifies an HMAC-SHA256 hex signature (optionally prefixed with "sha256=")
   * against a raw request Buffer using constant-time comparison.
   */
  static verifyHmacSha256Hex(
    rawBody: Buffer | undefined,
    secret: string,
    providedSignature: string | undefined
  ): boolean {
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
   */
  static timingSafeEqualToken(provided: string | undefined, expected: string): boolean {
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

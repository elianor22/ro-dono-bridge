import crypto from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { WebhookAuthError, WebhookValidationError } from '../utils/errors.js';
import { BaseProvider, type NormalizedDonation, normalizeDonation } from './base.js';

const TEST_MESSAGE = 'ini hanya test notifikasi';

const amountSchema = z.coerce.number().positive().max(1_000_000_000);

// SociaBuzz publishes no payload reference; these fields come from working third-party
// integrations. Unknown fields, including the supporter's email, are dropped.
const payloadSchema = z.object({
  id: z.union([z.string().max(200), z.number()]).nullish(),
  created_at: z.string().max(64).nullish(),
  supporter: z.string().max(200).nullish(),
  message: z.string().max(5000).nullish(),
  amount: amountSchema,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('IDR'),
  amount_settled: amountSchema.nullish().catch(null),
  currency_settled: z.string().max(10).nullish(),
});

/** SociaBuzz authenticates with a static token header; the body is not signed. */
export class SociabuzzProvider extends BaseProvider {
  readonly #token: string;

  constructor(token: string) {
    super('sociabuzz');
    this.#token = token;
  }

  verifySignature(req: Request): void {
    if (!BaseProvider.timingSafeEqualToken(req.get('sb-webhook-token'), this.#token)) {
      throw new WebhookAuthError('Invalid SociaBuzz webhook token');
    }
  }

  override isTest(body: unknown): boolean {
    const message = (body as { message?: unknown } | null)?.message;
    return typeof message === 'string' && message.toLowerCase().includes(TEST_MESSAGE);
  }

  parseAndValidate(body: unknown, now = Date.now()): NormalizedDonation {
    const parsed = payloadSchema.safeParse(body);
    if (!parsed.success) {
      throw new WebhookValidationError('Invalid SociaBuzz webhook payload');
    }
    const data = parsed.data;
    const useSettled = data.currency !== 'IDR' && data.currency_settled?.toUpperCase() === 'IDR';

    return normalizeDonation(this.name, {
      // `id` is not documented as unique, so a retry is recognized by its whole content instead.
      transactionId: crypto
        .createHash('sha256')
        .update(
          JSON.stringify([
            data.id,
            data.created_at,
            data.supporter,
            data.amount,
            data.currency,
            data.message,
          ])
        )
        .digest('hex'),
      donorName: data.supporter,
      ...(useSettled && data.amount_settled
        ? { amount: data.amount_settled, currency: 'IDR' }
        : { amount: data.amount, currency: data.currency }),
      message: data.message,
      createdAt: data.created_at,
      now,
    });
  }
}

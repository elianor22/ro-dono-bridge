import type { Request } from 'express';
import { z } from 'zod';
import { WebhookAuthError, WebhookValidationError } from '../utils/errors.js';
import { BaseProvider, type NormalizedDonation, normalizeDonation } from './base.js';

// Unknown fields (avatar, media, unit, net_amount, ...) are dropped rather than rejected.
const payloadSchema = z.object({
  transaction_id: z.string().trim().min(1).max(128).regex(/^\S+$/),
  type: z.literal('tip'),
  created_at: z.string().max(64).nullish(),
  supporter_name: z.string().max(200).nullish(),
  supporter_message: z.string().max(5000).nullish(),
  // Total paid in IDR, not the price of one unit.
  price: z.coerce.number().min(1).max(1_000_000_000),
});

/** Trakteer authenticates with a static token header; the body is not signed. */
export class TrakteerProvider extends BaseProvider {
  readonly #token: string;

  constructor(token: string) {
    super('trakteer');
    this.#token = token;
  }

  verifySignature(req: Request): void {
    if (!BaseProvider.timingSafeEqualToken(req.get('x-webhook-token'), this.#token)) {
      throw new WebhookAuthError('Invalid Trakteer webhook token');
    }
  }

  override isTest(body: unknown): boolean {
    const id = (body as { transaction_id?: unknown } | null)?.transaction_id;
    return typeof id === 'string' && id.startsWith('test-');
  }

  parseAndValidate(body: unknown, now = Date.now()): NormalizedDonation {
    const parsed = payloadSchema.safeParse(body);
    if (!parsed.success) {
      throw new WebhookValidationError('Invalid Trakteer webhook payload');
    }
    const data = parsed.data;
    return normalizeDonation(this.name, {
      transactionId: data.transaction_id,
      donorName: data.supporter_name,
      amount: data.price,
      currency: 'IDR',
      message: data.supporter_message,
      createdAt: data.created_at,
      now,
    });
  }
}

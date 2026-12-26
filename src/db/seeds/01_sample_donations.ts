import type { Knex } from 'knex';

/**
 * Development & staging sample seed data for ro-dono-bridge.
 * Idempotent (safe to re-run) and blocked in NODE_ENV=production unless ALLOW_PROD_SEED=true.
 */
export async function seed(knex: Knex): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_SEED !== 'true') {
    throw new Error(
      'Refusing to run sample seed in production. Set ALLOW_PROD_SEED=true to override intentionally.'
    );
  }

  const now = Date.now();
  const ttlMs = Number(process.env.IDEMPOTENCY_TTL_MS) || 86_400_000;
  const leaseMs = Number(process.env.QUEUE_LEASE_MS) || 30_000;

  const isoAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

  const sampleDonations = [
    {
      id: 'saweria:seed-tx-001',
      provider: 'saweria',
      transaction_id: 'seed-tx-001',
      donor_name: 'RakaPratama',
      amount: 50000,
      currency: 'IDR',
      message: 'Semangat live-nya bang, lanjut stage berikutnya!',
      status: 'queued',
      leased_until: 0,
      created_at: isoAgo(1),
      received_at: isoAgo(1),
      updated_at: isoAgo(1),
    },
    {
      id: 'saweria:seed-tx-002',
      provider: 'saweria',
      transaction_id: 'seed-tx-002',
      donor_name: 'NadiaK',
      amount: 25000,
      currency: 'IDR',
      message: 'Nitip salam buat server lobby 2',
      status: 'in_flight',
      leased_until: now + leaseMs,
      created_at: isoAgo(3),
      received_at: isoAgo(3),
      updated_at: isoAgo(2),
    },
    {
      id: 'saweria:seed-tx-003',
      provider: 'saweria',
      transaction_id: 'seed-tx-003',
      donor_name: 'DimasW',
      amount: 100000,
      currency: 'IDR',
      message: 'GG bosku, mabar lagi besok!',
      status: 'acknowledged',
      leased_until: 0,
      created_at: isoAgo(12),
      received_at: isoAgo(12),
      updated_at: isoAgo(11),
    },
    {
      id: 'saweria:seed-tx-004',
      provider: 'saweria',
      transaction_id: 'seed-tx-004',
      donor_name: 'Anonymous',
      amount: 10000,
      currency: 'IDR',
      message: 'Beli kopi dulu biar fokus',
      status: 'acknowledged',
      leased_until: 0,
      created_at: isoAgo(28),
      received_at: isoAgo(28),
      updated_at: isoAgo(27),
    },
  ];

  const sampleIdempotency = sampleDonations.map((item) => ({
    id: item.id,
    provider: item.provider,
    expires_at: now + ttlMs,
    created_at: now,
  }));

  const sampleSecurityLogs = [
    {
      id: 'sec:seed-dup-001',
      kind: 'security',
      provider: 'saweria',
      status: 'duplicate_blocked',
      detail: 'Replay or duplicate transaction blocked',
      created_at: isoAgo(7),
      created_at_ms: now - 7 * 60_000,
    },
    {
      id: 'sec:seed-rej-001',
      kind: 'security',
      provider: 'saweria',
      status: 'rejected',
      detail: 'Invalid webhook signature',
      created_at: isoAgo(19),
      created_at_ms: now - 19 * 60_000,
    },
  ];

  await knex.transaction(async (trx) => {
    await trx('donations').insert(sampleDonations).onConflict('id').ignore();
    await trx('idempotency_keys').insert(sampleIdempotency).onConflict('id').ignore();
    await trx('security_logs').insert(sampleSecurityLogs).onConflict('id').ignore();
  });
}

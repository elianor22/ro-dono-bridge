/**
 * Initial schema for ro-dono-bridge.
 * Compatible with both PostgreSQL (including Supabase) and MySQL 8+.
 * All indexed VARCHAR columns stay within MySQL InnoDB utf8mb4 768-byte index limits.
 *
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  const hasDonations = await knex.schema.hasTable('donations');
  if (!hasDonations) {
    await knex.schema.createTable('donations', (table) => {
      table.string('id', 160).primary();
      table.string('provider', 32).notNullable();
      table.string('transaction_id', 128).notNullable();
      table.string('donor_name', 50).notNullable();
      table.bigInteger('amount').notNullable();
      table.string('currency', 10).notNullable();
      table.string('message', 200).notNullable();
      table.string('status', 24).notNullable();
      table.bigInteger('leased_until').notNullable().defaultTo(0);
      table.string('created_at', 40).notNullable();
      table.string('received_at', 40).notNullable();
      table.string('updated_at', 40).notNullable();

      table.unique(['provider', 'transaction_id'], {
        indexName: 'uq_donations_provider_tx',
      });
      table.index(['status', 'leased_until', 'received_at'], 'idx_donations_poll');
    });
  }

  const hasIdempotency = await knex.schema.hasTable('idempotency_keys');
  if (!hasIdempotency) {
    await knex.schema.createTable('idempotency_keys', (table) => {
      table.string('id', 160).primary();
      table.string('provider', 32).notNullable();
      table.bigInteger('expires_at').notNullable();
      table.bigInteger('created_at').notNullable();

      table.index(['expires_at'], 'idx_idempotency_expires');
    });
  }

  const hasSecurityLogs = await knex.schema.hasTable('security_logs');
  if (!hasSecurityLogs) {
    await knex.schema.createTable('security_logs', (table) => {
      table.string('id', 80).primary();
      table.string('kind', 16).notNullable();
      table.string('provider', 32).notNullable();
      table.string('status', 32).notNullable();
      table.string('detail', 200).notNullable();
      table.string('created_at', 40).notNullable();
      table.bigInteger('created_at_ms').notNullable();

      table.index(['created_at_ms'], 'idx_security_logs_time');
    });
  }
}

/**
 * @param {import('knex').Knex} knex
 */
export async function down(knex) {
  await knex.schema.dropTableIfExists('security_logs');
  await knex.schema.dropTableIfExists('idempotency_keys');
  await knex.schema.dropTableIfExists('donations');
}

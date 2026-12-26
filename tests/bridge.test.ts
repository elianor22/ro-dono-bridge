import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Server } from 'node:http';

import type { Knex } from 'knex';
import { z } from 'zod';

import { type AppEnv, loadDbEnv, loadEnv } from '../src/config/env.js';
import { StableNameMigrationSource } from '../src/db/migrationSource.js';
import { buildKnexConfig, createDbClient, SEEDS_DIR } from '../src/db/client.js';
import * as initMigration from '../src/db/migrations/202612230001_init_ro_dono_bridge.js';
import { seed as sampleSeed } from '../src/db/seeds/01_sample_donations.js';
import { type CreateAppOptions, createApp } from '../src/index.js';
import { strictIntQueryParam } from '../src/middlewares/validate.js';
import type { NormalizedDonation } from '../src/providers/base.js';
import { DbDonationQueue } from '../src/services/dbQueue.js';
import { IdempotencyStore } from '../src/services/idempotency.js';
import { sanitizeDonorName, sanitizeMessage } from '../src/services/sanitizer.js';
import type { AckResult, LogEntry, QueueStatus, StorageInfo } from '../src/types.js';

interface PollResponse {
  count: number;
  donations: NormalizedDonation[];
}

interface OverviewResponse {
  status: QueueStatus & { storage: StorageInfo };
  logs: LogEntry[];
}

function createTestEnv(overrides: Record<string, string> = {}): AppEnv {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    CORS_ORIGINS: 'http://localhost:5173',
    STORAGE_MODE: 'memory',
    ROBLOX_API_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    ADMIN_API_KEY: '09f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a',
    SAWERIA_WEBHOOK_SECRET: 'saweria_super_secret_test_key_123456',
    ...overrides,
  });
}

function signSaweria(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

function recentIso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function withServer(
  env: AppEnv,
  options: CreateAppOptions,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { app } = await createApp(env, options);
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('env validation fails closed on missing, placeholder, or identical secrets and defaults TRUST_PROXY=0', () => {
  const validEnv = createTestEnv();
  assert.equal(validEnv.TRUST_PROXY, 0);

  assert.throws(() => loadEnv({}), /Invalid environment configuration/);

  assert.throws(
    () =>
      loadEnv({
        ROBLOX_API_KEY: 'replace_with_64_char_hex_secret_for_roblox_server_polling_only',
        ADMIN_API_KEY: '09f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a',
        SAWERIA_WEBHOOK_SECRET: 'saweria_super_secret_test_key_123456',
      }),
    /Invalid environment configuration/
  );

  const sameKey = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.throws(
    () =>
      loadEnv({
        ROBLOX_API_KEY: sameKey,
        ADMIN_API_KEY: sameKey,
        SAWERIA_WEBHOOK_SECRET: 'saweria_super_secret_test_key_123456',
      }),
    /Invalid environment configuration/
  );
});

test('loadDbEnv enforces least privilege for migrations without requiring API/webhook secrets', () => {
  const dbEnv = loadDbEnv({
    DATABASE_URL:
      'postgresql://postgres.abcd1234:StrongPass99!@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require',
  });
  assert.equal(dbEnv.STORAGE_MODE, 'database');
  assert.equal(dbEnv.DB_RESOLVED_CLIENT, 'pg');
});

test('database env validation supports Supabase PostgreSQL and MySQL and fails closed on invalid configs', () => {
  const supabaseEnv = createTestEnv({
    STORAGE_MODE: 'database',
    DB_CLIENT: 'auto',
    DATABASE_URL:
      'postgresql://postgres.abcd1234:StrongPass99!@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require',
  });
  assert.equal(supabaseEnv.STORAGE_MODE, 'database');
  assert.equal(supabaseEnv.DB_RESOLVED_CLIENT, 'pg');

  const mysqlEnv = createTestEnv({
    STORAGE_MODE: 'database',
    DB_CLIENT: 'auto',
    DATABASE_URL: 'mysql://dono_user:StrongPass99!@127.0.0.1:3306/ro_dono_bridge',
  });
  assert.equal(mysqlEnv.DB_RESOLVED_CLIENT, 'mysql2');

  assert.throws(
    () =>
      createTestEnv({
        STORAGE_MODE: 'database',
        DATABASE_URL: '',
      }),
    /Invalid environment configuration/
  );

  assert.throws(
    () =>
      createTestEnv({
        STORAGE_MODE: 'database',
        DATABASE_URL:
          'postgresql://postgres.your_project_ref:your_db_password@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres',
      }),
    /Invalid environment configuration/
  );

  assert.throws(
    () =>
      createTestEnv({
        STORAGE_MODE: 'database',
        DB_CLIENT: 'mysql2',
        DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/ro_dono_bridge',
      }),
    /Invalid environment configuration/
  );
});

test('createDbClient configures Knex for both PostgreSQL (Supabase) and MySQL dialects', async () => {
  const pgEnv = createTestEnv({
    STORAGE_MODE: 'database',
    DATABASE_URL:
      'postgresql://postgres.abcd1234:StrongPass99!@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require',
  });
  const pgDb = createDbClient(pgEnv);
  assert.equal(pgDb.client.config.client, 'pg');
  assert.equal(pgDb.client.config.connection.port, 6543);
  assert.deepEqual(pgDb.client.config.connection.ssl, { rejectUnauthorized: true });
  await pgDb.destroy();

  const mysqlEnv = createTestEnv({
    STORAGE_MODE: 'database',
    DATABASE_URL: 'mysql://dono_user:StrongPass99!@127.0.0.1:3306/ro_dono_bridge',
  });
  const mysqlDb = createDbClient(mysqlEnv);
  assert.equal(mysqlDb.client.config.client, 'mysql2');
  assert.equal(mysqlDb.client.config.connection.port, 3306);
  assert.equal(mysqlDb.client.config.connection.ssl, undefined);
  await mysqlDb.destroy();
});

test('knex migrations and seeders are wired and block accidental production seeding', async () => {
  const pgEnv = createTestEnv({
    STORAGE_MODE: 'database',
    DATABASE_URL:
      'postgresql://postgres.abcd1234:StrongPass99!@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require',
  });
  const cfg = buildKnexConfig(pgEnv);
  assert.ok(cfg.migrations.migrationSource instanceof StableNameMigrationSource);
  const [firstMigration] = await cfg.migrations.migrationSource.getMigrations();
  assert.ok(firstMigration);
  // Existing databases recorded this exact name, so the .ts source must keep reporting .js.
  assert.equal(
    cfg.migrations.migrationSource.getMigrationName(firstMigration),
    '202612230001_init_ro_dono_bridge.js'
  );
  assert.equal(
    typeof (await cfg.migrations.migrationSource.getMigration(firstMigration)).up,
    'function'
  );
  assert.equal(cfg.seeds.directory, SEEDS_DIR);
  assert.equal(typeof initMigration.up, 'function');
  assert.equal(typeof initMigration.down, 'function');
  assert.equal(typeof sampleSeed, 'function');

  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllow = process.env.ALLOW_PROD_SEED;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_PROD_SEED;
    await assert.rejects(() => sampleSeed({} as Knex), /Refusing to run sample seed in production/);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAllow === undefined) delete process.env.ALLOW_PROD_SEED;
    else process.env.ALLOW_PROD_SEED = prevAllow;
  }
});

test('DbDonationQueue.recordRejected never touches the database (anti pre-auth DB write DoS)', () => {
  const forbiddenDb = (() => {
    throw new Error('DB must not be called for pre-auth rejected webhooks');
  }) as unknown as Knex;
  const dbQueue = new DbDonationQueue(forbiddenDb);
  // Should store strictly in bounded memory without invoking forbiddenDb
  dbQueue.recordRejected('saweria', 'Invalid webhook signature');
});

test('sanitizer strips XSS tags, control chars, invisible spoof chars, and caps length', () => {
  const dirtyName = '\u200B<script>alert(1)</script>Budi\u0007\u202E  Santoso';
  assert.equal(sanitizeDonorName(dirtyName), 'alert(1)Budi Santoso');
  assert.equal(sanitizeDonorName('<img src=x> \u00AD\u2800\u3164\uFE0F\u{E0041}  '), 'Anonymous');

  const dirtyMsg = `<b>Hi</b>\n\t${'x'.repeat(250)}`;
  const cleanedMsg = sanitizeMessage(dirtyMsg);
  assert.equal(cleanedMsg.length, 200);
  assert.ok(!cleanedMsg.includes('<'));
  assert.ok(!cleanedMsg.includes('>'));
});

test('idempotency store enforces atomic tryAcquire, TTL, and bounded maxSize', () => {
  const store = new IdempotencyStore({ ttlMs: 1000, maxSize: 2 });
  assert.equal(store.tryAcquire('saweria:1', 100), true);
  assert.equal(store.tryAcquire('saweria:1', 150), false);
  assert.equal(store.tryAcquire('saweria:2', 200), true);

  store.mark('saweria:3', 300);
  assert.equal(store.has('saweria:1', 500), false);
  assert.equal(store.has('saweria:2', 500), true);
  assert.equal(store.has('saweria:3', 500), true);

  assert.equal(store.has('saweria:2', 1300), false);
});

test('rejects fractional <1 amount_raw and stale/future timestamps with HTTP 400 (never 500)', async () => {
  const env = createTestEnv({ WEBHOOK_MAX_AGE_MS: '600000' });

  await withServer(env, {}, async (baseUrl) => {
    const cases = [
      {
        label: 'fractional amount < 1',
        body: {
          created_at: recentIso(),
          id: 'tx-small-float',
          amount_raw: 0.4,
          donator_name: 'Tester',
        },
      },
      {
        label: 'stale timestamp > max age',
        body: {
          created_at: recentIso(-3_600_000),
          id: 'tx-stale',
          amount_raw: 10000,
          donator_name: 'Tester',
        },
      },
      {
        label: 'far-future timestamp',
        body: {
          created_at: recentIso(3_600_000),
          id: 'tx-future',
          amount_raw: 10000,
          donator_name: 'Tester',
        },
      },
    ];

    for (const c of cases) {
      const raw = JSON.stringify(c.body);
      const res = await fetch(`${baseUrl}/api/webhook/saweria`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'saweria-callback-signature': signSaweria(raw, env.SAWERIA_WEBHOOK_SECRET),
        },
        body: raw,
      });
      assert.equal(res.status, 400, `Expected 400 for ${c.label}, got ${res.status}`);
    }
  });
});

test('concurrent duplicate webhooks and concurrent Roblox polls have zero race conditions', async () => {
  const env = createTestEnv();

  await withServer(env, {}, async (baseUrl) => {
    // 1. Fire 15 identical signed webhooks simultaneously
    const dupPayload = JSON.stringify({
      created_at: recentIso(),
      id: 'tx-race-1',
      type: 'donation',
      amount_raw: 15000,
      donator_name: 'RaceTester',
      message: 'Concurrent test',
    });
    const sig = signSaweria(dupPayload, env.SAWERIA_WEBHOOK_SECRET);

    const webhookResponses = await Promise.all(
      Array.from({ length: 15 }, () =>
        fetch(`${baseUrl}/api/webhook/saweria`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'saweria-callback-signature': sig,
          },
          body: dupPayload,
        })
      )
    );

    const statuses = webhookResponses.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 202).length, 1);
    assert.equal(statuses.filter((s) => s === 200).length, 14);

    // 2. Enqueue 3 more distinct donations, then fire 4 concurrent Roblox poll requests (limit=2)
    for (let i = 2; i <= 4; i++) {
      const payload = JSON.stringify({
        created_at: recentIso(),
        id: `tx-race-${i}`,
        type: 'donation',
        amount_raw: 10000 * i,
        donator_name: `Donor${i}`,
      });
      const res = await fetch(`${baseUrl}/api/webhook/saweria`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'saweria-callback-signature': signSaweria(payload, env.SAWERIA_WEBHOOK_SECRET),
        },
        body: payload,
      });
      assert.equal(res.status, 202);
    }

    const pollResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/api/roblox/poll?limit=2`, {
          headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
        }).then((r) => r.json() as Promise<PollResponse>)
      )
    );

    const deliveredIds = pollResponses.flatMap((p) => p.donations.map((d) => d.id));
    assert.equal(deliveredIds.length, 4);
    assert.equal(new Set(deliveredIds).size, 4);
  });
});

test('end-to-end webhook, deduplicated ack, cache-control, overview endpoint, and auth isolation', async () => {
  const env = createTestEnv();

  await withServer(env, {}, async (baseUrl) => {
    const validPayload = JSON.stringify({
      version: '2022.01',
      created_at: recentIso(),
      id: 'tx-1001',
      type: 'donation',
      amount_raw: 25000,
      donator_name: '<b>Siti</b>',
      donator_email: 'siti@private.example',
      message: 'Semangat <script>evil()</script>terus!',
    });

    const badSigRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': '0'.repeat(64),
      },
      body: validPayload,
    });
    assert.equal(badSigRes.status, 401);

    const extraPayload = JSON.stringify({
      created_at: recentIso(),
      id: 'tx-bad',
      amount_raw: 10000,
      __proto_attack: true,
    });
    const extraRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': signSaweria(extraPayload, env.SAWERIA_WEBHOOK_SECRET),
      },
      body: extraPayload,
    });
    assert.equal(extraRes.status, 400);

    const sig = signSaweria(validPayload, env.SAWERIA_WEBHOOK_SECRET);
    const okRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': sig,
      },
      body: validPayload,
    });
    assert.equal(okRes.status, 202);

    const dupRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': sig,
      },
      body: validPayload,
    });
    assert.equal(dupRes.status, 200);

    const adminOnRoblox = await fetch(`${baseUrl}/api/roblox/poll`, {
      headers: { Authorization: `Bearer ${env.ADMIN_API_KEY}` },
    });
    assert.equal(adminOnRoblox.status, 401);

    const robloxOnAdmin = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
    });
    assert.equal(robloxOnAdmin.status, 401);

    const pollRes = await fetch(`${baseUrl}/api/roblox/poll?limit=5`, {
      headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
    });
    assert.equal(pollRes.status, 200);
    assert.equal(pollRes.headers.get('cache-control'), 'no-store');
    const pollJson = (await pollRes.json()) as PollResponse;
    const [polled] = pollJson.donations;
    assert.ok(polled);
    assert.equal(pollJson.count, 1);
    assert.equal(polled.donorName, 'Siti');
    assert.equal(polled.message, 'Semangat evil()terus!');
    assert.equal('donator_email' in polled, false);

    // Duplicate IDs in ack payload should deduplicate cleanly
    const ackRes = await fetch(`${baseUrl}/api/roblox/ack`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${env.ROBLOX_API_KEY}`,
      },
      body: JSON.stringify({ ids: ['saweria:tx-1001', 'saweria:tx-1001'] }),
    });
    assert.equal(ackRes.status, 200);
    const ackJson = (await ackRes.json()) as AckResult;
    assert.equal(ackJson.acknowledged, 1);
    assert.deepEqual(ackJson.notFound, []);

    const overviewRes = await fetch(`${baseUrl}/api/admin/overview?limit=50`, {
      headers: { Authorization: `Bearer ${env.ADMIN_API_KEY}` },
    });
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.headers.get('cache-control'), 'no-store');
    const overviewJson = (await overviewRes.json()) as OverviewResponse;
    assert.equal(overviewJson.status.storage.mode, 'memory');
    assert.equal(overviewJson.status.queue.total, 0);
    assert.equal(overviewJson.status.counters.totalAcknowledged, 1);
    assert.equal(overviewJson.status.counters.totalDuplicates, 1);
    assert.equal(overviewJson.status.counters.totalRejected, 2);
    assert.ok(overviewJson.logs.length >= 3);
    assert.equal(JSON.stringify(overviewJson).includes('siti@private.example'), false);
  });
});

test('CORS blocks unknown origins and SPA fallback does not swallow /api/* 404s', async () => {
  const env = createTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-dono-dist-'));
  fs.writeFileSync(path.join(tempDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

  try {
    await withServer(env, { webDistDir: tempDir }, async (baseUrl) => {
      const evilOriginRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilOriginRes.status, 403);

      const allowedOriginRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      assert.equal(allowedOriginRes.status, 200);
      assert.equal(
        allowedOriginRes.headers.get('access-control-allow-origin'),
        'http://localhost:5173'
      );

      const missingApiRes = await fetch(`${baseUrl}/api/nonexistent`);
      assert.equal(missingApiRes.status, 404);
      const missingApiJson = (await missingApiRes.json()) as { error: string };
      assert.equal(missingApiJson.error, 'API endpoint not found');

      const spaRes = await fetch(`${baseUrl}/dashboard`);
      assert.equal(spaRes.status, 200);
      const html = await spaRes.text();
      assert.ok(html.includes('<body>OK</body>'));
    });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('zero-trust validation rejects bad methods, unexpected queries, HPP, bad Content-Type, prototype keys, and malformed IDs', async () => {
  const env = createTestEnv();

  await withServer(env, {}, async (baseUrl) => {
    // 1. Disallowed HTTP method on /api/* -> 405
    const delRes = await fetch(`${baseUrl}/api/health`, { method: 'DELETE' });
    assert.equal(delRes.status, 405);

    // 2. Unexpected query parameters -> 400
    assert.equal((await fetch(`${baseUrl}/api/health?debug=1`)).status, 400);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/admin/status?debug=1`, {
          headers: { Authorization: `Bearer ${env.ADMIN_API_KEY}` },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/webhook/saweria?debug=1`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
      400
    );

    // 3. Strict integer query validation rejects hex, scientific notation, empty, and HPP arrays -> 400
    for (const badQuery of ['limit=0x10', 'limit=1e1', 'limit=', 'limit=1&limit=2', 'limit=10.5']) {
      const res = await fetch(`${baseUrl}/api/roblox/poll?${badQuery}`, {
        headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
      });
      assert.equal(res.status, 400, `Expected 400 for query ${badQuery}, got ${res.status}`);
    }

    // 4. Non-JSON Content-Type on POST endpoints -> 415
    const badCtWebhook = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(badCtWebhook.status, 415);

    const badCtAck = await fetch(`${baseUrl}/api/roblox/ack`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        Authorization: `Bearer ${env.ROBLOX_API_KEY}`,
      },
      body: '{}',
    });
    assert.equal(badCtAck.status, 415);

    // 5. Prototype pollution keys and JSON arrays -> 400
    const protoPayload = '{"constructor":{"prototype":{"pwned":true}}}';
    const protoRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': signSaweria(protoPayload, env.SAWERIA_WEBHOOK_SECRET),
      },
      body: protoPayload,
    });
    assert.equal(protoRes.status, 400);

    const arrayRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': signSaweria('[]', env.SAWERIA_WEBHOOK_SECRET),
      },
      body: '[]',
    });
    assert.equal(arrayRes.status, 400);

    // 6. Malformed donation ID in ack -> 400
    const badAckIdRes = await fetch(`${baseUrl}/api/roblox/ack`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${env.ROBLOX_API_KEY}`,
      },
      body: JSON.stringify({ ids: ['invalid_id_without_provider_prefix'] }),
    });
    assert.equal(badAckIdRes.status, 400);

    // 7. Oversized / invalid auth header -> 401
    const hugeAuthRes = await fetch(`${baseUrl}/api/roblox/poll`, {
      headers: { Authorization: `Bearer ${'a'.repeat(1000)}` },
    });
    assert.equal(hugeAuthRes.status, 401);
  });
});

test('omitted limit falls back to the default on every endpoint that accepts it', async () => {
  const env = createTestEnv();

  await withServer(env, {}, async (baseUrl) => {
    // One more than the poll default, so the applied default is observable.
    for (let i = 1; i <= 11; i++) {
      const payload = JSON.stringify({
        created_at: recentIso(),
        id: `tx-default-${i}`,
        amount_raw: 10000,
      });
      const res = await fetch(`${baseUrl}/api/webhook/saweria`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'saweria-callback-signature': signSaweria(payload, env.SAWERIA_WEBHOOK_SECRET),
        },
        body: payload,
      });
      assert.equal(res.status, 202);
    }

    const results: Record<string, number> = {};
    for (const [route, key] of [
      ['/api/roblox/poll', env.ROBLOX_API_KEY],
      ['/api/admin/overview', env.ADMIN_API_KEY],
      ['/api/admin/logs', env.ADMIN_API_KEY],
    ] as const) {
      const res = await fetch(`${baseUrl}${route}`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      results[route] = res.status;
      if (route === '/api/roblox/poll' && res.status === 200) {
        assert.equal(((await res.json()) as PollResponse).count, 10);
      }
    }
    assert.deepEqual(results, {
      '/api/roblox/poll': 200,
      '/api/admin/overview': 200,
      '/api/admin/logs': 200,
    });
  });
});

test('strictIntQueryParam applies each default when the key is missing and still rejects bad values', () => {
  for (const [min, max, fallback] of [
    [1, 50, 10],
    [1, 200, 50],
    [1, 200, 100],
  ] as const) {
    const schema = z.object({ limit: strictIntQueryParam(min, max, fallback) }).strict();
    assert.deepEqual(schema.safeParse({}).data, { limit: fallback });
    assert.deepEqual(schema.safeParse({ limit: String(max) }).data, { limit: max });
    for (const bad of ['', '0', String(max + 1), '0x10', '1e1', '1.5', ' 5', ['1', '2'], null]) {
      assert.equal(schema.safeParse({ limit: bad }).success, false, `accepted ${String(bad)}`);
    }
  }
});

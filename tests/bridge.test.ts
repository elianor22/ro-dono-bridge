import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import http, { type Server } from 'node:http';

import type { Knex } from 'knex';
import { type CryptoKey, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { z } from 'zod';

import {
  needsPassword,
  parseSupabaseConnection,
  updateEnvText,
} from '../scripts/lib/setupConfig.js';
import { type AppEnv, loadDbEnv, loadEnv } from '../src/config/env.js';
import { StableNameMigrationSource } from '../src/db/migrationSource.js';
import { buildKnexConfig, createDbClient, SEEDS_DIR } from '../src/db/client.js';
import * as initMigration from '../src/db/migrations/202612230001_init_ro_dono_bridge.js';
import { seed as sampleSeed } from '../src/db/seeds/01_sample_donations.js';
import { type CreateAppOptions, createApp } from '../src/index.js';
import { strictIntQueryParam } from '../src/middlewares/validate.js';
import type { NormalizedDonation } from '../src/providers/base.js';
import { buildRobloxMessage, PUSH_HOLD_MS } from '../src/services/robloxPublisher.js';
import { createCleanup } from '../src/services/cleanup.js';
import { MemoryProviderStore } from '../src/services/providerStore.js';
import { DonationQueue } from '../src/services/queue.js';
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

const ADMIN_ID = '7f1b7a52-3c1e-4f7e-9d55-0a4c1c1f0001';
const USER_ID = '7f1b7a52-3c1e-4f7e-9d55-0a4c1c1f0002';
const lookupRole = async (id: string) =>
  id === ADMIN_ID ? 'admin' : id === USER_ID ? 'user' : null;

// Stands in for Supabase Auth: serves the public half of a throwaway signing key.
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' };
const authServer = http.createServer((req, res) => {
  res.statusCode = req.url === '/auth/v1/.well-known/jwks.json' ? 200 : 404;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ keys: [jwk] }));
});
await new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve));
authServer.unref();
const supabaseUrl = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;

function signToken(
  claims: Record<string, unknown> = {},
  { key = privateKey, expiresAt = '1h' }: { key?: CryptoKey; expiresAt?: string | number } = {}
): Promise<string> {
  return new SignJWT({
    sub: ADMIN_ID,
    role: 'authenticated',
    aud: 'authenticated',
    iss: `${supabaseUrl}/auth/v1`,
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(key);
}
const adminToken = await signToken();

function createTestEnv(overrides: Record<string, string> = {}): AppEnv {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    CORS_ORIGINS: 'http://localhost:5173',
    STORAGE_MODE: 'memory',
    ROBLOX_API_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    ...overrides,
  });
}

const SAWERIA_SECRET = 'saweria_super_secret_test_key_123456';

function signSaweria(rawBody: string, secret: string): string {
  const { version, id, amount_raw, donator_name, donator_email } = JSON.parse(rawBody);
  const signed = [version, id, amount_raw, donator_name, donator_email].join('');
  return crypto.createHmac('sha256', secret).update(signed, 'utf8').digest('hex');
}

function recentIso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function withServer(
  env: AppEnv,
  options: CreateAppOptions,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { app } = await createApp(env, {
    lookupRole,
    providerStore: new MemoryProviderStore([
      { name: 'saweria', enabled: true, secret: SAWERIA_SECRET },
    ]),
    ...options,
  });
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

test('env validation fails closed on missing or placeholder secrets and bad Supabase URLs, and defaults TRUST_PROXY=0', () => {
  const validEnv = createTestEnv();
  assert.equal(validEnv.TRUST_PROXY, 0);

  assert.throws(() => loadEnv({}), /Invalid environment configuration/);

  assert.throws(
    () =>
      loadEnv({
        ROBLOX_API_KEY: 'replace_with_64_char_hex_secret_for_roblox_server_polling_only',
        SUPABASE_URL: supabaseUrl,
      }),
    /Invalid environment configuration/
  );

  for (const badUrl of ['', 'not-a-url', 'http://project.supabase.co', 'ftp://127.0.0.1']) {
    assert.throws(() => createTestEnv({ SUPABASE_URL: badUrl }), /Invalid environment configuration/);
  }
  // This key is sent to every browser, so a secret key must stop the app.
  for (const badKey of ['', 'sb_secret_abc', 'sb_publishable_replace_me']) {
    assert.throws(() => createTestEnv({ SUPABASE_PUBLISHABLE_KEY: badKey }), /Invalid environment/);
  }
});

test('env validation adapts to hosts: one trusted proxy, and the transaction pooler on Vercel only', () => {
  const pooler =
    'postgresql://postgres.abcd1234:p%40ss@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres';
  const selfHosted = 'postgresql://dono_user:StrongPass99!@db.example.com:5432/bridge';
  const load = (host: Record<string, string>, url = pooler) =>
    createTestEnv({ STORAGE_MODE: 'database', DATABASE_URL: url, ...host });

  for (const variable of ['VERCEL', 'RENDER', 'RAILWAY_ENVIRONMENT_NAME']) {
    assert.equal(load({ [variable]: '1' }).TRUST_PROXY, 1);
  }
  assert.equal(load({ VERCEL: '1', TRUST_PROXY: '2' }).TRUST_PROXY, 2);

  assert.equal(load({ VERCEL: '1' }).DATABASE_URL, pooler.replace(':5432', ':6543'));
  assert.equal(load({ RENDER: 'true' }).DATABASE_URL, pooler);
  assert.equal(load({ VERCEL: '1' }, selfHosted).DATABASE_URL, selfHosted);
});

test('cleanup runs at most once an hour and never throws', async () => {
  let runs = 0;
  const idempotency = new IdempotencyStore();
  idempotency.cleanupExpired = () => {
    runs += 1;
    throw new Error('database is down');
  };
  const cleanup = createCleanup(new DonationQueue({ leaseMs: 30_000 }), idempotency);
  const start = Date.now();
  await cleanup(start);
  await cleanup(start + 59 * 60_000);
  assert.equal(runs, 1);
  await cleanup(start + 60 * 60_000);
  assert.equal(runs, 2);
});

test('Roblox settings are managed by admins, replace the .env values, and never reveal secrets', async () => {
  const env = createTestEnv();
  await withServer(env, {}, async (baseUrl) => {
    const admin = async (path: string, body?: object, token = adminToken) => {
      const res = await fetch(`${baseUrl}/api/admin${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: body && JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, text, json: JSON.parse(text) };
    };
    const pollStatus = async (key: string) =>
      (await fetch(`${baseUrl}/api/roblox/poll`, { headers: { Authorization: `Bearer ${key}` } }))
        .status;

    const userToken = await signToken({ sub: USER_ID });
    for (const path of ['/settings', '/settings/roblox-key']) {
      assert.equal((await admin(path, {}, userToken)).status, 403);
    }
    assert.deepEqual((await admin('/settings')).json.settings, {
      hasRobloxKey: true,
      universeId: null,
      hasOpenCloudKey: false,
      testUsername: null,
    });
    assert.equal(await pollStatus(env.ROBLOX_API_KEY ?? ''), 200);

    // Each new key replaces the one before, including the one from .env.
    const { key } = (await admin('/settings/roblox-key', {})).json;
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(await pollStatus(key), 200);
    assert.equal(await pollStatus(env.ROBLOX_API_KEY ?? ''), 401);
    const second = (await admin('/settings/roblox-key', {})).json.key;
    assert.equal(await pollStatus(key), 401);
    assert.equal(await pollStatus(second), 200);

    assert.equal((await admin('/roblox/test', { username: 'Budi_01', via: 'push' })).status, 409);
    const openCloudKey = 'open+cloud/key=='.repeat(60);
    await admin('/settings', { universeId: ' 123456 ', testUsername: 'Budi_01' });
    const saved = await admin('/settings', { openCloudKey });
    assert.deepEqual(saved.json.settings, {
      hasRobloxKey: true,
      universeId: '123456',
      hasOpenCloudKey: true,
      testUsername: 'Budi_01',
    });
    assert.ok(!saved.text.includes(openCloudKey) && !saved.text.includes(second));
    assert.equal((await admin('/settings', { universeId: '' })).json.settings.universeId, null);

    for (const bad of [{}, { universeId: '12a' }, { openCloudKey: 'short' }, { testUsername: 'a b' }, { other: 1 }]) {
      assert.equal((await admin('/settings', bad)).status, 400, JSON.stringify(bad));
    }
  });
});

test('dashboard events can be limited to one platform, also when newer ones fill the list', async () => {
  const { app, services } = await createApp(createTestEnv(), { lookupRole });
  for (const provider of ['trakteer', ...Array<string>(5).fill('saweria')]) {
    const transactionId = crypto.randomUUID();
    const donation = { ...sampleDonation(), id: `${provider}:${transactionId}`, provider, transactionId };
    await services.queue.enqueue(donation);
  }
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const overview = async (query: string) => {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/admin/overview?${query}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const body = (await res.json()) as OverviewResponse;
      return { status: res.status, providers: body.logs?.map((log) => log.provider) };
    };
    assert.deepEqual((await overview('limit=3')).providers, ['saweria', 'saweria', 'saweria']);
    assert.deepEqual((await overview('limit=3&provider=trakteer')).providers, ['trakteer']);
    assert.deepEqual((await overview('limit=3&provider=sociabuzz')).providers, []);
    assert.equal((await overview('provider=other')).status, 400);
  } finally {
    server.close();
  }
});

test('an admin can give a waiting donation to the right Roblox player, once and with a log entry', async () => {
  const env = createTestEnv();
  await withServer(env, {}, async (baseUrl) => {
    const request = async (path: string, token: string, body?: object) => {
      const res = await fetch(`${baseUrl}/api${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };
    const robloxKey = env.ROBLOX_API_KEY ?? '';
    const raw = JSON.stringify({
      created_at: recentIso(),
      id: 'tx-name',
      amount_raw: 5000,
      donator_name: 'Andi Wijaya',
      message: 'semangat',
    });
    await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': signSaweria(raw, SAWERIA_SECRET),
      },
      body: raw,
    });
    await request('/admin/roblox/test', adminToken, { username: 'Budi_01', via: 'poll' });

    // The test alert does not wait for a correction.
    const waiting = (await request('/admin/donations/waiting', adminToken)).body.donations;
    assert.deepEqual(waiting.map((d: NormalizedDonation) => d.donorName), ['Andi Wijaya']);

    const { id } = waiting[0];
    const fix = (username: string, token = adminToken) =>
      request('/admin/donations/name', token, { id, username });
    assert.equal((await fix('Andi_99', await signToken({ sub: USER_ID }))).status, 403);
    assert.equal((await fix('Andi Wijaya')).status, 400);
    assert.equal((await request('/roblox/poll?players=Andi_99', robloxKey)).body.count, 0);
    assert.equal((await fix('Andi_99')).status, 200);

    const { donations } = (await request('/roblox/poll?players=Andi_99', robloxKey)).body;
    assert.deepEqual([donations[0].donorName, donations[0].amount], ['Andi_99', 5000]);
    await request('/roblox/ack', robloxKey, { ids: [id] });
    assert.equal((await fix('Someone_1')).status, 409);

    const { logs } = (await request('/admin/overview', adminToken)).body as OverviewResponse;
    const corrections = logs.filter((log) => log.status === 'name_corrected');
    assert.equal(corrections.length, 1);
    assert.equal(corrections[0]?.kind === 'security' && corrections[0].detail, 'Andi Wijaya → Andi_99');
  });
});

test('an admin can add a donation by hand, which the game receives like any other', async () => {
  const env = createTestEnv();
  await withServer(env, {}, async (baseUrl) => {
    const add = async (body: object, token = adminToken) => {
      const res = await fetch(`${baseUrl}/api/admin/donations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return res.status;
    };
    const valid = { username: 'Budi_01', amount: 10_000, message: '<b>semangat</b>' };
    assert.equal(await add(valid, await signToken({ sub: USER_ID })), 403);
    for (const bad of [
      { amount: 0 },
      { amount: 10.5 },
      { amount: '10.000' },
      { amount: 1_000_000_001 },
      { username: 'Budi Santoso' },
      { message: 'x'.repeat(201) },
      { provider: 'saweria' },
    ]) {
      assert.equal(await add({ ...valid, ...bad }), 400, JSON.stringify(bad).slice(0, 60));
    }
    assert.equal(await add(valid), 200);

    const res = await fetch(`${baseUrl}/api/roblox/poll?players=budi_01`, {
      headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
    });
    const { donations } = (await res.json()) as PollResponse;
    assert.equal(donations.length, 1);
    assert.match(donations[0]?.id ?? '', /^manual:/);
    assert.equal(donations[0]?.amount, 10_000);
    assert.equal(donations[0]?.currency, 'IDR');
    assert.equal(donations[0]?.message, 'semangat');
  });
});

test('without any Roblox key, no game request is accepted', async () => {
  await withServer(createTestEnv({ ROBLOX_API_KEY: '' }), {}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/roblox/poll`, {
      headers: { Authorization: `Bearer ${'a1b2c3d4'.repeat(8)}` },
    });
    assert.equal(res.status, 401);
  });
});

test('the dashboard configuration is public and holds only the two public values', async () => {
  await withServer(createTestEnv(), {}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    // The browser must be allowed to reach Supabase Auth and Realtime.
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.ok(csp.includes(`connect-src 'self' ${supabaseUrl} ${supabaseUrl.replace('http', 'ws')};`));
    assert.deepEqual(await res.json(), {
      supabaseUrl,
      supabasePublishableKey: 'sb_publishable_test',
    });
  });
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

test('Knex migrations stay off by default on Supabase, where they would create tables without RLS', () => {
  const supabase =
    'postgresql://postgres.abcd1234:StrongPass99!@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres';
  const selfHosted = 'postgresql://dono_user:StrongPass99!@db.example.com:5432/bridge';
  assert.equal(createTestEnv({ STORAGE_MODE: 'database', DATABASE_URL: supabase }).DB_AUTO_MIGRATE, false);
  assert.equal(createTestEnv({ STORAGE_MODE: 'database', DATABASE_URL: selfHosted }).DB_AUTO_MIGRATE, true);
  assert.equal(loadDbEnv({ DATABASE_URL: supabase }).DB_AUTO_MIGRATE, false);
  assert.equal(loadDbEnv({ DATABASE_URL: supabase, DB_AUTO_MIGRATE: 'true' }).DB_AUTO_MIGRATE, true);
});

test('setup fills in .env from a Supabase connection string without touching other settings', () => {
  const pooler =
    'postgresql://postgres.abcd1234:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres';
  assert.equal(needsPassword(pooler), true);
  const parsed = parseSupabaseConnection(pooler, 'p@ss/w#rd$1');
  assert.equal(parsed?.supabaseUrl, 'https://abcd1234.supabase.co');
  assert.equal(decodeURIComponent(new URL(parsed?.databaseUrl ?? '').password), 'p@ss/w#rd$1');
  assert.equal(new URL(parsed?.migrationUrl ?? '').port, '5432');

  const direct = parseSupabaseConnection(
    'postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.abcd1234.supabase.co:5432/postgres',
    'secret'
  );
  assert.equal(direct?.supabaseUrl, 'https://abcd1234.supabase.co');
  assert.equal(parseSupabaseConnection('postgresql://u:p@localhost:5432/db'), null);
  assert.equal(parseSupabaseConnection('nonsense'), null);

  assert.equal(
    updateEnvText('# note\nPORT=4000\n#DATABASE_URL=old\nSUPABASE_URL=a\n', {
      SUPABASE_URL: 'b$&',
      DATABASE_URL: 'c',
    }),
    '# note\nPORT=4000\n#DATABASE_URL=old\nSUPABASE_URL=b$&\nDATABASE_URL=c\n'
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
  assert.equal(pgDb.client.config.connection.ssl.rejectUnauthorized, true);
  assert.match(pgDb.client.config.connection.ssl.ca, /BEGIN CERTIFICATE/);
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
          'saweria-callback-signature': signSaweria(raw, SAWERIA_SECRET),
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
    const sig = signSaweria(dupPayload, SAWERIA_SECRET);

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
          'saweria-callback-signature': signSaweria(payload, SAWERIA_SECRET),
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
        'saweria-callback-signature': signSaweria(extraPayload, SAWERIA_SECRET),
      },
      body: extraPayload,
    });
    assert.equal(extraRes.status, 400);

    const sig = signSaweria(validPayload, SAWERIA_SECRET);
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
      headers: { Authorization: `Bearer ${adminToken}` },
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
      headers: { Authorization: `Bearer ${adminToken}` },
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

      // The dashboard must work on its own domain without listing it in CORS_ORIGINS.
      const sameHostRes = await fetch(`${baseUrl}/api/health`, { headers: { Origin: baseUrl } });
      assert.equal(sameHostRes.status, 200);
      const otherPortRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'http://127.0.0.1:1' },
      });
      assert.equal(otherPortRes.status, 403);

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

test('one app serves both the dashboard and the API, and reports a missing dashboard build', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-dono-dist-'));
  try {
    const withoutBuild = await createApp(createTestEnv(), { lookupRole, webDistDir: tempDir });
    assert.equal(withoutBuild.hasDashboard, false);

    fs.writeFileSync(path.join(tempDir, 'index.html'), '<!doctype html><html></html>');
    const withBuild = await createApp(createTestEnv(), { lookupRole, webDistDir: tempDir });
    assert.equal(withBuild.hasDashboard, true);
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
          headers: { Authorization: `Bearer ${adminToken}` },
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
        'saweria-callback-signature': signSaweria(protoPayload, SAWERIA_SECRET),
      },
      body: protoPayload,
    });
    assert.equal(protoRes.status, 400);

    const arrayRes = await fetch(`${baseUrl}/api/webhook/saweria`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'saweria-callback-signature': signSaweria('[]', SAWERIA_SECRET),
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
          'saweria-callback-signature': signSaweria(payload, SAWERIA_SECRET),
        },
        body: payload,
      });
      assert.equal(res.status, 202);
    }

    const results: Record<string, number> = {};
    for (const [route, key] of [
      ['/api/roblox/poll', env.ROBLOX_API_KEY],
      ['/api/admin/overview', adminToken],
      ['/api/admin/logs', adminToken],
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

test('admin API accepts only valid Supabase logins whose profile role is admin', async () => {
  const forged = await generateKeyPair('ES256');
  const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${adminToken.split('.')[1]}.x`;
  const cases: [label: string, token: string, status: number][] = [
    ['admin', adminToken, 200],
    ['signed in without admin role', await signToken({ sub: USER_ID }), 403],
    ['no profile', await signToken({ sub: '7f1b7a52-3c1e-4f7e-9d55-0a4c1c1f0003' }), 403],
    ['self-assigned metadata role', await signToken({ sub: USER_ID, user_metadata: { role: 'admin' } }), 403],
    ['forged signature', await signToken({}, { key: forged.privateKey }), 401],
    ['alg none', unsigned, 401],
    ['expired', await signToken({}, { expiresAt: Math.floor(Date.now() / 1000) - 60 }), 401],
    ['another project', await signToken({ iss: 'https://other.supabase.co/auth/v1' }), 401],
    ['wrong audience', await signToken({ aud: 'other' }), 401],
    ['anon role', await signToken({ role: 'anon' }), 401],
    ['anonymous user', await signToken({ is_anonymous: true }), 401],
    ['old static key', '09f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a', 401],
  ];

  // Fresh app per case so the failed-login limiter does not interfere.
  await Promise.all(
    cases.map(([label, token, status]) =>
      withServer(createTestEnv(), {}, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/admin/overview`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, status, label);
      })
    )
  );
});

test('admin API fails closed with 503 when signing keys are unavailable and denies all without profiles', async () => {
  const downUrl = 'http://127.0.0.1:9';
  const token = await signToken({ iss: `${downUrl}/auth/v1` });
  await withServer(createTestEnv({ SUPABASE_URL: downUrl }), {}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 503);
  });

  await withServer(createTestEnv(), { lookupRole: undefined }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 403);
  });
});

test('mistyped admin forms do not lock the admin out, failed logins do', async () => {
  await withServer(createTestEnv(), {}, async (baseUrl) => {
    const post = (token: string) =>
      fetch(`${baseUrl}/api/admin/roblox/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'x', via: 'poll' }),
      }).then((res) => res.status);

    for (let i = 0; i < 12; i += 1) {
      assert.equal(await post(adminToken), 400);
    }
    for (let i = 0; i < 10; i += 1) {
      assert.equal(await post('a.b.c'), 401);
    }
    assert.equal(await post('a.b.c'), 429);
    assert.equal(await post(adminToken), 429);
  });
});

function sampleDonation(overrides: Partial<NormalizedDonation> = {}): NormalizedDonation {
  return {
    id: 'saweria:tx-1',
    provider: 'saweria',
    transactionId: 'tx-1',
    donorName: 'Budi',
    amount: 10000,
    currency: 'IDR',
    message: 'halo',
    createdAt: recentIso(),
    receivedAt: recentIso(),
    ...overrides,
  };
}

test('donations are pushed to Roblox once, and polling delivers only what the push did not', async () => {
  const openCloudKey = 'open_cloud_test_key_0123456789abcdef';
  const received: { url?: string; key: unknown; body: { topic: string; message: string } }[] = [];
  let robloxStatus = 200;
  let failuresLeft = Infinity;
  const roblox = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push({ url: req.url, key: req.headers['x-api-key'], body: JSON.parse(raw) });
    res.statusCode = robloxStatus !== 200 && failuresLeft-- > 0 ? robloxStatus : 200;
    res.end();
  });
  await new Promise<void>((resolve) => roblox.listen(0, '127.0.0.1', resolve));
  const robloxApiUrl = `http://127.0.0.1:${(roblox.address() as AddressInfo).port}`;
  const env = createTestEnv({
    ROBLOX_UNIVERSE_ID: '123456',
    ROBLOX_OPEN_CLOUD_KEY: openCloudKey,
  });

  try {
    await withServer(env, { robloxApiUrl }, async (baseUrl) => {
      const donate = async (id: string) => {
        const raw = JSON.stringify({ created_at: recentIso(), id, amount_raw: 5000, message: 'hi' });
        const res = await fetch(`${baseUrl}/api/webhook/saweria`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'saweria-callback-signature': signSaweria(raw, SAWERIA_SECRET),
          },
          body: raw,
        });
        return res.status;
      };
      const poll = async () => {
        const res = await fetch(`${baseUrl}/api/roblox/poll`, {
          headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
        });
        return ((await res.json()) as PollResponse).donations.map((d) => d.id);
      };
      const until = async (check: () => boolean | Promise<boolean>) => {
        for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 20));
      };

      assert.equal(await donate('tx-push'), 202);
      assert.equal(await donate('tx-push'), 200);
      await until(() => received.length > 0);
      assert.equal(received.length, 1);
      assert.equal(received[0]?.url, '/cloud/v2/universes/123456:publishMessage');
      assert.equal(received[0]?.key, openCloudKey);
      assert.equal(received[0]?.body.topic, 'Donation');
      assert.equal(JSON.parse(received[0]?.body.message ?? '').id, 'saweria:tx-push');
      assert.deepEqual(await poll(), [], 'held while waiting for the game to acknowledge');

      // A dashboard test uses only the chosen route: the push or the queue.
      const sendTest = async (username: string, token?: string, via = 'push') => {
        const res = await fetch(`${baseUrl}/api/admin/roblox/test`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Authorization: `Bearer ${token ?? (await signToken())}`,
          },
          body: JSON.stringify({ username, via }),
        });
        const text = await res.text();
        assert.ok(!text.includes(openCloudKey), 'key leaked');
        return { status: res.status, text };
      };
      assert.equal((await sendTest('Budi_01', await signToken({ sub: USER_ID }))).status, 403);
      assert.equal((await sendTest('not a name')).status, 400);
      assert.equal(received.length, 1);
      assert.equal((await sendTest('Budi_01')).status, 200);
      const testMessage = JSON.parse(received[1]?.body.message ?? '');
      assert.match(testMessage.id, /^test:\S+$/);
      assert.equal(testMessage.donorName, 'Budi_01');
      assert.equal(testMessage.amount, 0);
      robloxStatus = 403;
      const rejected = await sendTest('Budi_01');
      assert.equal(rejected.status, 503);
      assert.match(rejected.text, /HTTP 403: cek Universe ID/);
      assert.deepEqual(await poll(), []);
      const pushes = received.length;
      assert.equal((await sendTest('Budi_01', undefined, 'other')).status, 400);
      assert.equal((await sendTest('Budi_01', undefined, 'poll')).status, 200);
      const queued = await poll();
      assert.equal(queued.length, 1);
      assert.match(queued[0] ?? '', /^test:\S+$/);
      assert.equal(received.length, pushes);

      // A brief outage is retried and never reaches polling.
      const attempts = (id: string) =>
        received.filter((r) => JSON.parse(r.body.message).id === `saweria:${id}`).length;
      robloxStatus = 503;
      failuresLeft = 1;
      assert.equal(await donate('tx-blip'), 202);
      await until(() => attempts('tx-blip') === 2);
      assert.equal(attempts('tx-blip'), 2);
      assert.deepEqual(await poll(), []);

      // Retrying cannot fix a bad key or a rate limit, so polling takes over at once.
      failuresLeft = Infinity;
      for (const status of [403, 429]) {
        robloxStatus = status;
        assert.equal(await donate(`tx-${status}`), 202);
        let ids: string[] = [];
        await until(async () => (ids = await poll()).length > 0);
        assert.deepEqual(ids, [`saweria:tx-${status}`]);
        assert.equal(attempts(`tx-${status}`), 1);
      }

      robloxStatus = 500;
      assert.equal(await donate('tx-fail'), 202);
      let polled: string[] = [];
      await until(async () => (polled = await poll()).length > 0);
      assert.deepEqual(polled, ['saweria:tx-fail']);
      assert.equal(attempts('tx-fail'), 3);

      const ack = await fetch(`${baseUrl}/api/roblox/ack`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${env.ROBLOX_API_KEY}`,
        },
        body: JSON.stringify({ ids: ['saweria:tx-push', 'saweria:tx-fail'] }),
      });
      assert.equal(((await ack.json()) as AckResult).acknowledged, 2);
    });
  } finally {
    roblox.close();
  }

  const partials: Record<string, string>[] = [
    { ROBLOX_UNIVERSE_ID: '123456' },
    { ROBLOX_OPEN_CLOUD_KEY: openCloudKey },
  ];
  for (const partial of partials) {
    assert.throws(() => createTestEnv(partial), /Invalid environment configuration/);
  }
  assert.equal(createTestEnv({ ROBLOX_UNIVERSE_ID: '', ROBLOX_OPEN_CLOUD_KEY: '' }).ROBLOX_UNIVERSE_ID, undefined);
});

test('a pushed donation nobody acknowledged becomes pollable after the push hold', () => {
  const queue = new DonationQueue({ leaseMs: 30_000 });
  queue.enqueue(sampleDonation(), { holdMs: PUSH_HOLD_MS });
  assert.equal(queue.poll(10).length, 0);
  assert.equal(queue.poll(10, Date.now() + PUSH_HOLD_MS + 1).length, 1);
});

test('Roblox messages stay under 1 KiB without breaking characters', () => {
  assert.equal(JSON.parse(buildRobloxMessage(sampleDonation())).message, 'halo');

  const donorName = '名'.repeat(50);
  const json = buildRobloxMessage(
    sampleDonation({ id: `saweria:${'界'.repeat(128)}`, donorName, message: '🎉'.repeat(100) })
  );
  assert.ok(Buffer.byteLength(json) <= 1024);
  const parsed = JSON.parse(json);
  assert.equal(parsed.donorName, donorName);
  assert.match(parsed.message, /^(🎉)+$/u);
});

test('Saweria signature covers the joined fields, as Saweria sends it, not the raw body', async () => {
  await withServer(createTestEnv(), {}, async (baseUrl) => {
    const raw = JSON.stringify({
      version: '2021.07',
      created_at: recentIso(),
      id: 'b1f7c1de-0000-4000-8000-000000000001',
      type: 'donation',
      amount_raw: 69420,
      cut: 3471,
      donator_name: 'Someguy',
      donator_email: 'someguy@example.com',
      message: 'halo',
    });
    const hmac = (data: string) =>
      crypto.createHmac('sha256', SAWERIA_SECRET).update(data).digest('hex');
    const send = async (signature: string) =>
      (
        await fetch(`${baseUrl}/api/webhook/saweria`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'saweria-callback-signature': signature },
          body: raw,
        })
      ).status;

    assert.equal(await send(hmac(raw)), 401);
    assert.equal(
      await send(
        hmac('2021.07b1f7c1de-0000-4000-8000-00000000000169420Someguysomeguy@example.com')
      ),
      202
    );
  });
});

test('Trakteer and SociaBuzz donations are verified by token, normalized, and deduplicated', async () => {
  const providerStore = new MemoryProviderStore([
    { name: 'trakteer', enabled: true, secret: 'trhook-abcdefghijklmnopqrstuvwx' },
    { name: 'sociabuzz', enabled: true, secret: 'sbwhook-abcdefghijkl' },
    { name: 'saweria', enabled: false, secret: SAWERIA_SECRET },
  ]);
  const env = createTestEnv();

  await withServer(env, { providerStore }, async (baseUrl) => {
    const send = async (name: string, headers: Record<string, string>, body: unknown) => {
      const res = await fetch(`${baseUrl}/api/webhook/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return [res.status, ((await res.json()) as { status?: string }).status];
    };
    const trakteer = {
      created_at: '2024-01-01T10:00:00+07:00',
      transaction_id: 'trx-1',
      type: 'tip',
      supporter_name: '<b>Budi</b>',
      supporter_avatar: 'https://example.com/a.png',
      supporter_message: 'Semangat',
      media: null,
      unit: 'Kopi',
      quantity: 3,
      price: 15000,
      net_amount: 14250,
    };
    const trakteerAuth = { 'x-webhook-token': 'trhook-abcdefghijklmnopqrstuvwx' };
    const sociabuzz = {
      id: '77',
      created_at: '2024-01-01 10:00:00',
      supporter: 'Siti',
      email_supporter: 'siti@private.example',
      message: 'Halo',
      amount: 25,
      currency: 'MYR',
      amount_settled: 87000,
      currency_settled: 'IDR',
    };
    const sociabuzzAuth = { 'sb-webhook-token': 'sbwhook-abcdefghijkl' };

    assert.deepEqual(await send('trakteer', { 'x-webhook-token': 'wrong' }, trakteer), [401, undefined]);
    assert.deepEqual(await send('sociabuzz', {}, sociabuzz), [401, undefined]);
    assert.deepEqual(await send('saweria', {}, {}), [404, undefined], 'disabled provider');

    const testTip = { ...trakteer, transaction_id: 'test-123' };
    assert.deepEqual(await send('trakteer', trakteerAuth, testTip), [200, 'test']);
    assert.deepEqual(await send('trakteer', { 'x-webhook-token': 'wrong' }, testTip), [401, undefined]);
    assert.deepEqual(
      await send('sociabuzz', sociabuzzAuth, { ...sociabuzz, message: 'Ini hanya test notifikasi' }),
      [200, 'test']
    );

    assert.deepEqual(await send('trakteer', trakteerAuth, trakteer), [202, 'queued']);
    assert.deepEqual(await send('trakteer', trakteerAuth, trakteer), [200, 'duplicate']);
    assert.deepEqual(await send('sociabuzz', sociabuzzAuth, sociabuzz), [202, 'queued']);
    assert.deepEqual(await send('sociabuzz', sociabuzzAuth, sociabuzz), [200, 'duplicate']);
    assert.deepEqual(
      await send('sociabuzz', sociabuzzAuth, { ...sociabuzz, created_at: '2024-01-01 10:05:00' }),
      [202, 'queued']
    );

    const poll = await fetch(`${baseUrl}/api/roblox/poll`, {
      headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
    });
    const { donations } = (await poll.json()) as PollResponse;
    assert.deepEqual(
      donations.map((d) => [d.provider, d.donorName, d.amount, d.currency, d.message]),
      [
        ['trakteer', 'Budi', 15000, 'IDR', 'Semangat'],
        ['sociabuzz', 'Siti', 87000, 'IDR', 'Halo'],
        ['sociabuzz', 'Siti', 87000, 'IDR', 'Halo'],
      ]
    );
    assert.ok(!JSON.stringify(donations).includes('private.example'));
  });
});

test('admins manage provider secrets, which take effect at once and are never returned', async () => {
  const secret = 'trhook-zyxwvutsrqponmlkjihgfedc';
  await withServer(
    createTestEnv(),
    { providerStore: new MemoryProviderStore() },
    async (baseUrl) => {
      const save = async (name: string, body: unknown, token = adminToken) => {
        const res = await fetch(`${baseUrl}/api/admin/providers/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        assert.ok(!text.includes(secret), 'secret leaked');
        return res.status;
      };
      const webhook = async () =>
        (
          await fetch(`${baseUrl}/api/webhook/trakteer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-webhook-token': secret },
            body: JSON.stringify({ transaction_id: 'trx-9', type: 'tip', price: 5000 }),
          })
        ).status;

      assert.equal(await webhook(), 404);
      assert.equal(await save('trakteer', { secret }, await signToken({ sub: USER_ID })), 403);
      assert.equal(await save('trakteer', { enabled: true }), 400, 'no secret yet');
      assert.equal(await save('trakteer', { secret: 'short' }), 400);
      assert.equal(await save('trakteer', {}), 400);
      assert.equal(await save('unknown', { secret }), 400);
      assert.equal(await save('trakteer', { secret }), 200);
      assert.equal(await webhook(), 404, 'saved but still off');
      assert.equal(await save('trakteer', { enabled: true }), 200);
      assert.equal(await webhook(), 202);
      assert.equal(await save('trakteer', { enabled: false }), 200);
      assert.equal(await webhook(), 404);

      const res = await fetch(`${baseUrl}/api/admin/providers`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.deepEqual(((await res.json()) as { providers: unknown }).providers, [
        { name: 'saweria', enabled: false, hasSecret: false, username: null },
        { name: 'trakteer', enabled: false, hasSecret: true, username: null },
        { name: 'sociabuzz', enabled: false, hasSecret: false, username: null },
      ]);
    }
  );
});

test('the public donate links list only enabled providers with a username, without secrets', async () => {
  const providerStore = new MemoryProviderStore([
    { name: 'saweria', enabled: true, secret: SAWERIA_SECRET },
    { name: 'trakteer', enabled: false, secret: 'trhook-abcdefghijkl', username: 'budi' },
  ]);
  const embeddable = new MemoryProviderStore([
    { name: 'trakteer', enabled: true, secret: 'trhook-abcdefghijkl', username: 'budi' },
  ]);
  await withServer(createTestEnv(), { providerStore: embeddable }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/donate-links`);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-src https:(;|$)/);
    assert.deepEqual(((await res.json()) as { links: unknown }).links, [
      {
        name: 'trakteer',
        url: 'https://trakteer.id/budi/tip',
        embedUrl: 'https://trakteer.id/v1/budi/tip/embed/modal',
      },
    ]);
  });
  await withServer(createTestEnv(), { providerStore }, async (baseUrl) => {
    const links = async () => {
      const text = await (await fetch(`${baseUrl}/api/donate-links`)).text();
      assert.ok(!text.includes(SAWERIA_SECRET));
      return (JSON.parse(text) as { links: unknown }).links;
    };
    const setUsername = async (username: string) =>
      (
        await fetch(`${baseUrl}/api/admin/providers/saweria`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ username }),
        })
      ).status;

    assert.deepEqual(await links(), []);
    for (const bad of ['https://saweria.co/budi', '../admin', 'a b', '"><script>', 'x'.repeat(51)]) {
      assert.equal(await setUsername(bad), 400, bad);
    }
    assert.equal(await setUsername(' budi_01 '), 200);
    assert.deepEqual(await links(), [{ name: 'saweria', url: 'https://saweria.co/budi_01' }]);
    assert.equal(await setUsername(''), 200);
    assert.deepEqual(await links(), []);
  });
});

test('polling with players returns only donations naming one of them, without leasing the rest', async () => {
  const providerStore = new MemoryProviderStore([
    { name: 'trakteer', enabled: true, secret: 'trhook-abcdefghijkl' },
  ]);
  const env = createTestEnv();
  await withServer(env, { providerStore }, async (baseUrl) => {
    const give = async (id: string, supporter_name: string, supporter_message = '') => {
      const res = await fetch(`${baseUrl}/api/webhook/trakteer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-token': 'trhook-abcdefghijkl' },
        body: JSON.stringify({ transaction_id: id, type: 'tip', price: 5000, supporter_name, supporter_message }),
      });
      assert.equal(res.status, 202);
    };
    const poll = async (query: string) => {
      const res = await fetch(`${baseUrl}/api/roblox/poll${query}`, {
        headers: { Authorization: `Bearer ${env.ROBLOX_API_KEY}` },
      });
      if (res.status !== 200) return res.status;
      return ((await res.json()) as PollResponse).donations.map((d) => d.transactionId);
    };

    await give('nobody', 'Hamba Allah', 'semangat');
    await give('by-name', 'Budi_01');
    await give('by-mention', 'Someone', 'halo @BUDI_01, semangat!');
    await give('longer-name', 'Budi_012', 'salam @budi_0123');
    await give('no-at-sign', 'Someone', 'budi_01 keren');
    await give('other', '@Siti');

    for (const bad of ['?players=', '?players=a,,b', '?players=.*', '?players=budi|siti']) {
      assert.equal(await poll(bad), 400, bad);
    }
    assert.deepEqual(await poll('?players=stranger'), []);
    assert.deepEqual(await poll('?players=stranger,Budi_01'), ['by-name', 'by-mention']);
    assert.deepEqual(await poll('?players=budi_01'), [], 'leased');
    assert.deepEqual(await poll('?players=siti'), ['other']);
    assert.deepEqual(await poll(''), ['nobody', 'longer-name', 'no-at-sign']);
  });
});

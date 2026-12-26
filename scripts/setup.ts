import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { isNonPlaceholderSecret, loadDbEnv } from '../src/config/env.js';
import { createDbClient, verifyDbConnection } from '../src/db/client.js';
import { createAdmin } from './lib/admin.js';
import { createPrompt } from './lib/prompt.js';
import {
  needsPassword,
  parseSupabaseConnection,
  type SupabaseConnection,
  updateEnvText,
} from './lib/setupConfig.js';
import { ensureWebDependencies } from './lib/webDependencies.js';

// Guided first-time setup: .env, database tables and the first admin. Safe to run again: settings
// that already work are kept, and only what is missing is asked for.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.resolve(rootDir, '.env');
const supabaseCli = path.resolve(rootDir, 'node_modules', 'supabase', 'dist', 'supabase.js');

const prompt = createPrompt();

function createTables(migrationUrl: string): void {
  const res = spawnSync(
    process.execPath,
    [supabaseCli, 'db', 'push', `--remote=${migrationUrl}`, '--skip-vault', '--yes'],
    {
      cwd: rootDir,
      // Without this, the CLI falls back to an unencrypted connection when TLS fails.
      env: { ...process.env, PGSSLMODE: 'require' },
      // The CLI waits for the end of piped input, so it must not share this process's stdin.
      stdio: ['ignore', 'inherit', 'inherit'],
    }
  );
  if (res.status !== 0) {
    throw new Error(
      'Could not create the database tables. See the message above, then run setup again.'
    );
  }
}

/** Runs `fn` with a short-lived connection that uses the same settings as the app. */
async function withDatabase<T>(
  env: Record<string, string>,
  fn: (db: ReturnType<typeof createDbClient>) => Promise<T>
): Promise<T> {
  const db = createDbClient(loadDbEnv(env));
  try {
    return await fn(db);
  } finally {
    await db.destroy();
  }
}

function connectionHint(databaseUrl: string, err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  // Direct connections are IPv6-only on the free plan, which many home networks lack.
  const hint = new URL(databaseUrl).hostname.startsWith('db.')
    ? 'Choose "Session pooler" in the Connect dialog instead of the direct connection.'
    : 'Check the database password. You can reset it in the Supabase database settings.';
  return `Could not connect: ${reason}\n${hint}`;
}

async function askConnection(env: Record<string, string>): Promise<SupabaseConnection> {
  console.log('\nOpen your project at https://supabase.com/dashboard and click "Connect".');
  console.log('Copy the "Session pooler" connection string exactly as shown.');
  for (;;) {
    const raw = await prompt.ask('Connection string: ');
    const password = needsPassword(raw)
      ? await prompt.askHidden('Database password (hidden while typing): ')
      : '';
    const connection = parseSupabaseConnection(raw, password);
    if (!connection) {
      console.log('That is not a Supabase connection string. It starts with postgresql://');
      continue;
    }
    try {
      await withDatabase({ ...env, DATABASE_URL: connection.databaseUrl }, verifyDbConnection);
      return connection;
    } catch (err) {
      console.log(connectionHint(connection.databaseUrl, err));
    }
  }
}

async function askPublishableKey(supabaseUrl: string): Promise<string> {
  console.log('\nIn the same project, open Settings > API Keys and copy the publishable key.');
  for (;;) {
    const key = (await prompt.ask('Publishable key: ')).trim();
    // This value ships to browsers, so a secret key must never be accepted here.
    if (!/^sb_publishable_\S+$/.test(key)) {
      console.log('The publishable key starts with sb_publishable_. Never use the secret key here.');
      continue;
    }
    const res = await fetch(`${supabaseUrl}/auth/v1/settings`, {
      headers: { apikey: key },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (res?.ok) {
      return key;
    }
    console.log(
      res ? `Supabase rejected this key (HTTP ${res.status}).` : `Could not reach ${supabaseUrl}.`
    );
  }
}

try {
  const text = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const env = parse(text);
  const changes: Record<string, string> = {};

  console.log('ro-dono-bridge setup. Best used with a new, empty Supabase project.');

  let connection: SupabaseConnection | null;
  if (env.DATABASE_URL && !env.DATABASE_URL.includes('your_project_ref')) {
    connection = parseSupabaseConnection(env.DATABASE_URL);
    if (!connection) {
      throw new Error('DATABASE_URL in .env is not a Supabase database, so setup cannot manage it.');
    }
    await withDatabase(env, verifyDbConnection).catch((err: unknown) => {
      throw new Error(connectionHint(env.DATABASE_URL ?? '', err));
    });
    console.log('Using DATABASE_URL from .env.');
  } else {
    connection = await askConnection(env);
    changes.DATABASE_URL = connection.databaseUrl;
  }

  if (!env.SUPABASE_URL || env.SUPABASE_URL.includes('your_project_ref')) {
    changes.SUPABASE_URL = connection.supabaseUrl;
  }
  if (!env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_PUBLISHABLE_KEY.endsWith('replace_me')) {
    changes.SUPABASE_PUBLISHABLE_KEY = await askPublishableKey(
      changes.SUPABASE_URL ?? env.SUPABASE_URL ?? connection.supabaseUrl
    );
  }
  if (!env.ROBLOX_API_KEY || !isNonPlaceholderSecret(env.ROBLOX_API_KEY)) {
    changes.ROBLOX_API_KEY = crypto.randomBytes(32).toString('hex');
  }

  if (Object.keys(changes).length > 0) {
    fs.writeFileSync(envPath, updateEnvText(text, changes), { mode: 0o600 });
    console.log(`\nSaved to .env: ${Object.keys(changes).join(', ')}`);
  }

  console.log('\nCreating database tables...');
  createTables(connection.migrationUrl);

  const finalEnv = { ...env, ...changes };
  await withDatabase(finalEnv, async (db) => {
    if (await db('profiles').where({ role: 'admin' }).first()) {
      return;
    }
    console.log('\nCreate your dashboard login.');
    await createAdmin(db, prompt, {
      supabaseUrl: finalEnv.SUPABASE_URL ?? '',
      publishableKey: finalEnv.SUPABASE_PUBLISHABLE_KEY ?? '',
    }).catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`${reason}. Run "npm run setup" again to create the login.`);
    });
  });

  ensureWebDependencies();

  console.log(`
Setup finished. Next:
  1. npm run dev, then open http://localhost:5173 and sign in
  2. Open the Integration page: add your donation platforms and copy the Roblox scripts

The Roblox secret is ROBLOX_API_KEY in .env. Never share that file.`);
} catch (err) {
  console.error(`\n${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  prompt.close();
}

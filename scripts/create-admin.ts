import { loadDbEnv } from '../src/config/env.js';
import { createDbClient } from '../src/db/client.js';
import { createAdmin } from './lib/admin.js';
import { createPrompt } from './lib/prompt.js';

const prompt = createPrompt();
const env = loadDbEnv(process.env);
const db = createDbClient(env);

try {
  if (env.DB_RESOLVED_CLIENT !== 'pg') {
    throw new Error('Dashboard logins need a Supabase database');
  }
  await createAdmin(db, prompt, {
    supabaseUrl: process.env.SUPABASE_URL ?? '',
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? '',
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  prompt.close();
  await db.destroy();
}

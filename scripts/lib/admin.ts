import crypto from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Prompt } from './prompt.js';

export interface SupabaseAuth {
  supabaseUrl: string;
  publishableKey: string;
}

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

async function askPassword(prompt: Prompt): Promise<string> {
  const password = await prompt.askHidden('Password (at least 10 characters, hidden while typing): ');
  // bcrypt ignores everything after 72 bytes.
  if (password.length < 10 || Buffer.byteLength(password) > 72) {
    throw new Error('Password must be 10 to 72 characters');
  }
  if ((await prompt.askHidden('Repeat password: ')) !== password) {
    throw new Error('Passwords do not match');
  }
  return password;
}

/** Inserts a confirmed email/password user, in the shape Supabase Auth itself stores. */
async function insertUser(trx: Knex.Transaction, email: string, password: string): Promise<string> {
  const id = crypto.randomUUID();
  const now = trx.fn.now();
  await trx('auth.users').insert({
    instance_id: '00000000-0000-0000-0000-000000000000',
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    encrypted_password: trx.raw("extensions.crypt(?, extensions.gen_salt('bf', 10))", [password]),
    email_confirmed_at: now,
    // Supabase Auth cannot read users whose token columns are null.
    confirmation_token: '',
    recovery_token: '',
    email_change_token_new: '',
    email_change: '',
    raw_app_meta_data: JSON.stringify({ provider: 'email', providers: ['email'] }),
    raw_user_meta_data: JSON.stringify({}),
    created_at: now,
    updated_at: now,
  });
  await trx('auth.identities').insert({
    provider_id: id,
    user_id: id,
    provider: 'email',
    identity_data: JSON.stringify({ sub: id, email, email_verified: true }),
    created_at: now,
    updated_at: now,
  });
  return id;
}

async function canSignIn(
  { supabaseUrl, publishableKey }: SupabaseAuth,
  email: string,
  password: string
): Promise<boolean> {
  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: publishableKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}

/**
 * Creates a dashboard login, or promotes an existing one. The password is typed here so that it
 * never ends up in a migration, in git, or in shell history.
 */
export async function createAdmin(db: Knex, prompt: Prompt, auth: SupabaseAuth): Promise<void> {
  const parsedEmail = emailSchema.safeParse(await prompt.ask('Admin email: '));
  if (!parsedEmail.success) {
    throw new Error('That is not a valid email address');
  }
  const email = parsedEmail.data;

  const existing = await db('auth.users')
    .select('id', 'created_at')
    .where({ email, is_sso_user: false })
    .first();

  let password: string | null = null;
  if (existing) {
    // Sign-up can be public, so make sure this really is the account the operator expects.
    const created = new Date(existing.created_at).toLocaleString();
    const answer = await prompt.ask(`User exists, created ${created}. Make it admin? (y/N) `);
    if (answer.trim().toLowerCase() !== 'y') {
      throw new Error('Cancelled, nothing changed');
    }
  } else {
    password = await askPassword(prompt);
  }

  await db.transaction(async (trx) => {
    const id = existing?.id ?? (await insertUser(trx, email, password ?? ''));
    const updated = await trx('public.profiles').where({ id }).update({ role: 'admin' });
    if (updated !== 1) {
      throw new Error('No profile found for this user. Are all Supabase migrations applied?');
    }
  });
  console.log(`${email} is now an admin.`);

  if (password !== null) {
    const ok = await canSignIn(auth, email, password).catch(() => false);
    console.log(
      ok
        ? 'Test sign-in worked. You can sign in to the dashboard.'
        : 'Warning: the user was saved, but a test sign-in failed. Try signing in to the dashboard.'
    );
  }
}

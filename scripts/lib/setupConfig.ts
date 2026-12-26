import { isSupabaseDatabase } from '../../src/config/env.js';

// The dashboard and docs write the placeholder slightly differently.
const PASSWORD_PLACEHOLDER = /\[YOUR-(?:DATABASE-)?PASSWORD\]/i;

export interface SupabaseConnection {
  databaseUrl: string;
  /** Same database in session mode, which migrations need. */
  migrationUrl: string;
  supabaseUrl: string;
}

export function needsPassword(connectionString: string): boolean {
  return PASSWORD_PLACEHOLDER.test(connectionString);
}

/** Reads a string copied from Supabase's Connect dialog; null when it is something else. */
export function parseSupabaseConnection(
  connectionString: string,
  password = ''
): SupabaseConnection | null {
  // A replacer function, because `$` in a password is special in a replacement string.
  const databaseUrl = connectionString
    .trim()
    .replace(PASSWORD_PLACEHOLDER, () => encodeURIComponent(password));
  if (!/^postgres(ql)?:\/\//.test(databaseUrl) || !isSupabaseDatabase(databaseUrl)) {
    return null;
  }

  const url = new URL(databaseUrl);
  const ref =
    /^db\.([a-z0-9]+)\.supabase\.co$/.exec(url.hostname)?.[1] ??
    /^[^.]+\.([a-z0-9]+)$/.exec(decodeURIComponent(url.username))?.[1];
  if (!ref) {
    return null;
  }

  url.port = '5432';
  return { databaseUrl, migrationUrl: url.href, supabaseUrl: `https://${ref}.supabase.co` };
}

/** Sets variables in the text of a .env file, keeping comments and every other setting. */
export function updateEnvText(text: string, values: Record<string, string>): string {
  let result = text;
  for (const [name, value] of Object.entries(values)) {
    const line = `${name}=${value}`;
    const existing = new RegExp(`^${name}=.*$`, 'm');
    if (existing.test(result)) {
      result = result.replace(existing, () => line);
    } else {
      result += `${result && !result.endsWith('\n') ? '\n' : ''}${line}\n`;
    }
  }
  return result;
}

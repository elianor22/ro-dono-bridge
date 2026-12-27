import { supabase } from './supabase';

/** Calls an admin endpoint as the signed-in user: POST when `body` is given, otherwise GET. */
export async function adminRequest<T>(path: string, body?: object): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/admin${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${data.session?.access_token ?? ''}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || !result) {
    throw new Error(typeof result?.error === 'string' ? result.error : 'Permintaan gagal. Coba lagi.');
  }
  return result;
}

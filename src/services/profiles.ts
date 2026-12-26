import type { Knex } from 'knex';

/** Resolves a Supabase Auth user id to its `profiles.role`, or null when there is no profile. */
export type LookupRole = (userId: string) => Promise<string | null>;

export function createRoleLookup(db: Knex): LookupRole {
  return async (userId) => {
    const row = await db<{ id: string; role: string }>('profiles')
      .select('role')
      .where({ id: userId })
      .first();
    return row?.role ?? null;
  };
}

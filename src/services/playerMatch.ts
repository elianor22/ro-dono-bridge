/**
 * Regular expressions that find donations belonging to the given Roblox players, for lowercase text.
 * A donation belongs to a player when the donor name is their username, or the message has an
 * `@username`. The syntax is limited to what JavaScript, PostgreSQL and MySQL all support, and the
 * game script applies the same rule to pushed donations.
 *
 * `players` must be lowercase and hold only letters, digits and underscores.
 */
export function playerPatterns(players: string[]): { donorName: string; message: string } {
  const names = `(${players.join('|')})`;
  return { donorName: `^@?${names}$`, message: `@${names}([^a-z0-9_]|$)` };
}

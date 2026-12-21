/**
 * Which `users` field a Postgres unique violation (23505) is about, or null
 * for any other error. The services check for a taken email or username before
 * writing, but two requests can pass that check at the same moment; the unique
 * indexes then refuse the second write.
 */
export function takenUserField(err: unknown): 'email' | 'username' | null {
  const { code, constraint_name } = (err ?? {}) as {
    code?: string;
    constraint_name?: string;
  };
  if (code !== '23505') return null;
  switch (constraint_name) {
    case 'users_email_key':
    case 'users_email_lower_key':
      return 'email';
    case 'users_username_key':
      return 'username';
    default:
      return null;
  }
}

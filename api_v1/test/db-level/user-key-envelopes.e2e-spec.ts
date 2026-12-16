/**
 * Health data key envelopes: a member sees and writes only their own envelope
 * (api_role and auth_role), admin_role cannot read any, and envelopes go with
 * the account.
 * Type: Direct DB test.
 */
import postgres from 'postgres';

const API_ROLE_URL =
  process.env.DB_API_ROLE_URL ??
  'postgres://api_role:api_password@localhost:5432/campus_motion';
const AUTH_ROLE_URL =
  process.env.DB_AUTH_ROLE_URL ??
  'postgres://auth_role:auth_password@localhost:5432/campus_motion';
const ADMIN_ROLE_URL =
  process.env.DB_ADMIN_ROLE_URL ??
  'postgres://admin_role:admin_password@localhost:5432/campus_motion';

// Seeded members (initdb/02_schema.sql).
const OWNER = 1;
const OTHER = 2;

describe('user_key_envelopes', () => {
  const api = postgres(API_ROLE_URL);
  const auth = postgres(AUTH_ROLE_URL);
  const admin = postgres(ADMIN_ROLE_URL);

  /** Runs [query] on [sql]'s role on behalf of [userId], like the API does. */
  function asMember<T>(
    sql: postgres.Sql,
    userId: number,
    query: (tx: postgres.TransactionSql) => Promise<T>,
  ): Promise<T> {
    return sql.begin(async (tx) => {
      await tx`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
      return query(tx);
    }) as Promise<T>;
  }

  async function store(userId: number, envelope: string) {
    await asMember(
      api,
      userId,
      (tx) => tx`
        INSERT INTO user_key_envelopes (user_id, key_envelope)
        VALUES (${userId}, ${envelope})
        ON CONFLICT (user_id) DO UPDATE SET key_envelope = EXCLUDED.key_envelope
      `,
    );
  }

  async function readAs(sql: postgres.Sql, userId: number) {
    return asMember(
      sql,
      userId,
      (tx) => tx<{ user_id: number }[]>`SELECT user_id FROM user_key_envelopes`,
    );
  }

  beforeAll(async () => {
    await store(OWNER, 'owner-envelope');
    await store(OTHER, 'other-envelope');
  });

  afterAll(async () => {
    await Promise.all([api.end(), auth.end(), admin.end()]);
  });

  it('shows api_role and auth_role only the member own envelope', async () => {
    expect((await readAs(api, OWNER)).map((r) => r.user_id)).toEqual([OWNER]);
    expect((await readAs(auth, OTHER)).map((r) => r.user_id)).toEqual([OTHER]);
  });

  it('shows nothing without a member context', async () => {
    const rows = await api<{ user_id: number }[]>`
      SELECT user_id FROM user_key_envelopes
    `;
    expect(rows).toEqual([]);
  });

  it('refuses to write another member envelope', async () => {
    await expect(
      asMember(
        api,
        OWNER,
        (tx) => tx`
          INSERT INTO user_key_envelopes (user_id, key_envelope)
          VALUES (${OTHER}, 'forged')
          ON CONFLICT (user_id) DO UPDATE SET key_envelope = EXCLUDED.key_envelope
        `,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('gives admin_role no access', async () => {
    await expect(
      admin`SELECT key_envelope FROM user_key_envelopes`,
    ).rejects.toThrow(/permission denied/);
  });

  it.each([
    ['longer than 2048 characters', 'x'.repeat(2049)],
    ['empty', ''],
  ])('rejects an envelope %s', async (_case, envelope) => {
    await expect(store(OWNER, envelope)).rejects.toThrow(
      /chk_user_key_envelopes_length/,
    );
  });

  it('is deleted with the account', async () => {
    const [user] = await admin<{ id: number }[]>`
      INSERT INTO users (username, email)
      VALUES (${`envelope-${Date.now()}`}, ${`envelope-${Date.now()}@example.com`})
      RETURNING id
    `;
    await store(user.id, 'leaving');
    await admin`DELETE FROM users WHERE id = ${user.id}`;
    expect(await readAs(api, user.id)).toEqual([]);
  });
});

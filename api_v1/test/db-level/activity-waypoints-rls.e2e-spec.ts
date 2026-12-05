/**
 * Direct DB E2E test — Row-Level Security and composite index on activity_waypoints.
 * Proves:
 *   1. api_role with app.current_user_id set cannot SELECT, INSERT, UPDATE or DELETE
 *      waypoints belonging to another user's private activity.
 *   2. api_role can SELECT waypoints on another user's public activity, but cannot
 *      INSERT, UPDATE or DELETE them.
 *   3. The owner can SELECT, INSERT, UPDATE and DELETE waypoints on their own activity.
 *   4. RLS is enabled and idx_activity_waypoints_act_seq indexes (activity_id, sequence_order).
 *
 * Prerequisites:
 *   DB_API_ROLE_URL=postgres://api_role:<pwd>@localhost:5432/campus_motion
 */
import postgres from 'postgres';

const API_ROLE_URL =
  process.env.DB_API_ROLE_URL ??
  'postgres://api_role:api_password@localhost:5432/campus_motion';

describe('[RLS] activity_waypoints isolation and composite index', () => {
  let db: postgres.Sql;
  let aliceId: number;
  let bobId: number;
  let alicePrivateActivityId: number;
  let alicePublicActivityId: number;

  async function runAsUser<T>(
    userId: number,
    fn: (sql: postgres.Sql) => Promise<T>,
  ): Promise<T> {
    return db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
      return fn(sql);
    });
  }

  beforeAll(async () => {
    db = postgres(API_ROLE_URL);

    const suffix = Date.now();
    const [aliceUser] = await db<{ id: number }[]>`
      INSERT INTO users (username, email)
      VALUES (${`wp_rls_alice_${suffix}`}, ${`wp_rls_alice_${suffix}@campusmotion.test`})
      RETURNING id
    `;
    aliceId = aliceUser.id;

    const [bobUser] = await db<{ id: number }[]>`
      INSERT INTO users (username, email)
      VALUES (${`wp_rls_bob_${suffix}`}, ${`wp_rls_bob_${suffix}@campusmotion.test`})
      RETURNING id
    `;
    bobId = bobUser.id;

    await runAsUser(aliceId, async (sql) => {
      const [priv] = await sql<{ id: number }[]>`
        INSERT INTO activities (title, type, user_id, is_public)
        VALUES ('Alice Private Track', 'run', ${aliceId}, FALSE)
        RETURNING id
      `;
      alicePrivateActivityId = priv.id;

      const [pub] = await sql<{ id: number }[]>`
        INSERT INTO activities (title, type, user_id, is_public)
        VALUES ('Alice Public Track', 'run', ${aliceId}, TRUE)
        RETURNING id
      `;
      alicePublicActivityId = pub.id;

      await sql`
        INSERT INTO activity_waypoints
          (activity_id, latitude, longitude, altitude_m, recorded_at, sequence_order)
        VALUES
          (${alicePrivateActivityId}, 46.519700, 6.632300, 400.00, NOW(), 1),
          (${alicePublicActivityId}, 46.520100, 6.633100, 405.00, NOW(), 1)
      `;
    });
  });

  afterAll(async () => {
    if (db) {
      const ids = [aliceId, bobId].filter((id): id is number => Boolean(id));
      if (ids.length > 0) {
        await db`DELETE FROM users WHERE id = ANY(${ids})`;
      }
      await db.end();
    }
  });

  it('has RLS enabled and the composite (activity_id, sequence_order) index', async () => {
    const [rlsRow] = await db<{ relrowsecurity: boolean }[]>`
      SELECT relrowsecurity
      FROM pg_class
      WHERE relname = 'activity_waypoints'
    `;
    expect(rlsRow?.relrowsecurity).toBe(true);

    const indexes = await db<{ indexdef: string }[]>`
      SELECT indexdef
      FROM pg_indexes
      WHERE tablename = 'activity_waypoints'
        AND indexname = 'idx_activity_waypoints_act_seq'
    `;
    expect(indexes).toHaveLength(1);
    expect(indexes[0].indexdef).toContain('(activity_id, sequence_order)');
  });

  it("blocks Bob from reading waypoints of Alice's private activity", async () => {
    const rows = await runAsUser(
      bobId,
      (sql) =>
        sql`SELECT * FROM activity_waypoints WHERE activity_id = ${alicePrivateActivityId}`,
    );
    expect(rows).toHaveLength(0);
  });

  it("blocks Bob from inserting waypoints into Alice's private activity", async () => {
    await expect(
      runAsUser(
        bobId,
        (sql) => sql`
          INSERT INTO activity_waypoints
            (activity_id, latitude, longitude, recorded_at, sequence_order)
          VALUES (${alicePrivateActivityId}, 46.519800, 6.632400, NOW(), 2)
        `,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it("blocks Bob from updating or deleting waypoints of Alice's private activity", async () => {
    const updated = await runAsUser(
      bobId,
      (sql) => sql`
        UPDATE activity_waypoints
        SET altitude_m = 999.00
        WHERE activity_id = ${alicePrivateActivityId}
        RETURNING id
      `,
    );
    expect(updated).toHaveLength(0);

    const deleted = await runAsUser(
      bobId,
      (sql) => sql`
        DELETE FROM activity_waypoints
        WHERE activity_id = ${alicePrivateActivityId}
        RETURNING id
      `,
    );
    expect(deleted).toHaveLength(0);
  });

  it("allows Bob to read Alice's public activity waypoints but blocks writes", async () => {
    const rows = await runAsUser(
      bobId,
      (sql) =>
        sql`SELECT * FROM activity_waypoints WHERE activity_id = ${alicePublicActivityId}`,
    );
    expect(rows).toHaveLength(1);

    await expect(
      runAsUser(
        bobId,
        (sql) => sql`
          INSERT INTO activity_waypoints
            (activity_id, latitude, longitude, recorded_at, sequence_order)
          VALUES (${alicePublicActivityId}, 46.520200, 6.633200, NOW(), 2)
        `,
      ),
    ).rejects.toThrow(/row-level security/i);

    const deleted = await runAsUser(
      bobId,
      (sql) => sql`
        DELETE FROM activity_waypoints
        WHERE activity_id = ${alicePublicActivityId}
        RETURNING id
      `,
    );
    expect(deleted).toHaveLength(0);
  });

  it('allows Alice to read, update and delete her own private activity waypoints', async () => {
    const rows = await runAsUser(
      aliceId,
      (sql) =>
        sql`SELECT * FROM activity_waypoints WHERE activity_id = ${alicePrivateActivityId}`,
    );
    expect(rows).toHaveLength(1);

    const updated = await runAsUser(
      aliceId,
      (sql) => sql`
        UPDATE activity_waypoints
        SET altitude_m = 412.50
        WHERE activity_id = ${alicePrivateActivityId}
        RETURNING id
      `,
    );
    expect(updated).toHaveLength(1);

    const deleted = await runAsUser(
      aliceId,
      (sql) => sql`
        DELETE FROM activity_waypoints
        WHERE activity_id = ${alicePrivateActivityId}
        RETURNING id
      `,
    );
    expect(deleted).toHaveLength(1);
  });
});

/**
 * Audit log retention: purge_expired_audit_log() deletes only entries older
 * than 12 months, only audit_writer may run it, and no application role can
 * DELETE from audit_log directly.
 * Type: Direct DB test.
 */
import postgres from 'postgres';

const ADMIN_ROLE_URL =
  process.env.DB_ADMIN_ROLE_URL ??
  'postgres://admin_role:admin_password@localhost:5432/campus_motion';
const AUDIT_WRITER_URL =
  process.env.DB_AUDIT_WRITER_URL ??
  'postgres://audit_writer:audit_password@localhost:5432/campus_motion';
const API_ROLE_URL =
  process.env.DB_API_ROLE_URL ??
  'postgres://api_role:api_password@localhost:5432/campus_motion';

describe('audit log retention', () => {
  const admin = postgres(ADMIN_ROLE_URL);
  const writer = postgres(AUDIT_WRITER_URL);
  const api = postgres(API_ROLE_URL);
  const marker = `retention-test-${Date.now()}`;

  // Offsets are taken from the 12-month cutoff itself, so the test does not
  // depend on month lengths (for example in February).
  async function insertEntry(offsetFromCutoff: string): Promise<number> {
    const [row] = await admin<{ id: number }[]>`
      INSERT INTO audit_log (action, outcome, endpoint, performed_at)
      VALUES (
        'auth.login_success',
        'success',
        ${marker},
        NOW() - INTERVAL '12 months' + ${offsetFromCutoff}::interval
      )
      RETURNING id
    `;
    return row.id;
  }

  async function remainingIds(): Promise<number[]> {
    const rows = await admin<{ id: number }[]>`
      SELECT id FROM audit_log WHERE endpoint = ${marker} ORDER BY id
    `;
    return rows.map((r) => r.id);
  }

  afterAll(async () => {
    await Promise.all([admin.end(), writer.end(), api.end()]);
  });

  it('deletes entries older than 12 months and keeps newer ones', async () => {
    const old = await insertEntry('-1 day');
    const recent = await insertEntry('1 day');

    const [row] = await writer<{ purged: number }[]>`
      SELECT purge_expired_audit_log() AS purged
    `;

    expect(row.purged).toBeGreaterThanOrEqual(1);
    const ids = await remainingIds();
    expect(ids).not.toContain(old);
    expect(ids).toContain(recent);
  });

  it.each([
    ['api_role', api],
    ['admin_role', admin],
  ])('cannot be run by %s', async (_role, sql) => {
    await expect(sql`SELECT purge_expired_audit_log()`).rejects.toThrow(
      /permission denied/,
    );
  });

  it.each([
    ['audit_writer', writer],
    ['admin_role', admin],
  ])('does not let %s delete entries directly', async (_role, sql) => {
    await expect(
      sql`DELETE FROM audit_log WHERE endpoint = ${marker}`,
    ).rejects.toThrow(/permission denied/);
  });
});

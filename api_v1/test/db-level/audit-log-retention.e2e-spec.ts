/**
 * Audit log retention: purge_expired_audit_log() deletes only entries older
 * than 12 months, only audit_writer may run it, and audit_writer still cannot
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

  async function insertEntry(age: string): Promise<number> {
    const [row] = await admin<{ id: number }[]>`
      INSERT INTO audit_log (action, outcome, endpoint, performed_at)
      VALUES ('auth.login_success', 'success', ${marker}, NOW() - ${age}::interval)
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
    const old = await insertEntry('12 months 1 day');
    const recent = await insertEntry('11 months 29 days');

    const [row] = await writer<{ purged: number }[]>`
      SELECT purge_expired_audit_log() AS purged
    `;

    expect(row.purged).toBeGreaterThanOrEqual(1);
    const ids = await remainingIds();
    expect(ids).not.toContain(old);
    expect(ids).toContain(recent);
  });

  it('cannot be run by api_role', async () => {
    await expect(api`SELECT purge_expired_audit_log()`).rejects.toThrow(
      /permission denied/,
    );
  });

  it('does not let audit_writer delete entries directly', async () => {
    await expect(
      writer`DELETE FROM audit_log WHERE endpoint = ${marker}`,
    ).rejects.toThrow(/permission denied/);
  });
});

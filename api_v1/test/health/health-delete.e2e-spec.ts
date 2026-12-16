/**
 * DELETE /health: the caller's health record is erased and the deletion is
 * audited. Type: E2E (Supertest) against a running API, plus a read of
 * audit_log as admin_role (api_role cannot read it).
 */
import request from 'supertest';
import { Client } from 'pg';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN_ROLE_URL =
  process.env.DB_ADMIN_ROLE_URL ??
  'postgres://admin_role:admin_password@localhost:5432/campus_motion';

// Fresh users on every run.
const run = Date.now();

async function signUpAndIn(name: string): Promise<string> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'HealthDelete123!';
  await request(BASE_URL)
    .post('/auth/register')
    .send({ username: `${name}_${run}`, email, password })
    .expect(201);
  const res = await request(BASE_URL)
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  return (res.body as { access_token: string }).access_token;
}

function createHealth(token: string) {
  return request(BASE_URL)
    .post('/health')
    .set('Authorization', `Bearer ${token}`)
    .send({
      born: '2000-01-01',
      sensitive_data: 'Y2lwaGVydGV4dA==',
      client_key_version: 1,
      consent_given_at: '2026-01-01T00:00:00Z',
    });
}

describe('DELETE /health', () => {
  let alice: string;
  let bob: string;
  let aliceId: number;
  let aliceHealthId: number;
  let admin: Client;

  beforeAll(async () => {
    alice = await signUpAndIn('alice_health_delete');
    bob = await signUpAndIn('bob_health_delete');
    admin = new Client({ connectionString: ADMIN_ROLE_URL });
    await admin.connect();

    const created = await createHealth(alice).expect(201);
    ({ user_id: aliceId, id: aliceHealthId } = created.body as {
      id: number;
      user_id: number;
    });
    await createHealth(bob).expect(201);
  });

  afterAll(async () => {
    // admin is unset when beforeAll failed early, e.g. with no API running.
    await admin?.end();
  });

  it('returns 401 without a token', async () => {
    await request(BASE_URL).delete('/health').expect(401);
  });

  it('erases the caller record and leaves other members alone', async () => {
    await request(BASE_URL)
      .delete('/health')
      .set('Authorization', `Bearer ${alice}`)
      .expect(200, { message: 'Health data permanently deleted' });

    await request(BASE_URL)
      .get('/health')
      .set('Authorization', `Bearer ${alice}`)
      .expect(404);
    await request(BASE_URL)
      .get('/health')
      .set('Authorization', `Bearer ${bob}`)
      .expect(200);
  });

  it('writes a health.deleted audit entry without health values', async () => {
    const { rows } = await admin.query(
      `SELECT target_table, target_id, new_value FROM audit_log
       WHERE user_id = $1 AND action = 'health.deleted'`,
      [aliceId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      target_table: 'health_data',
      target_id: aliceHealthId,
    });
    const logged = JSON.stringify(rows[0].new_value);
    expect(logged).not.toContain('Y2lwaGVydGV4dA');
    expect(logged).not.toContain('2000-01-01');
  });

  it('returns 404 when there is nothing left to delete', async () => {
    await request(BASE_URL)
      .delete('/health')
      .set('Authorization', `Bearer ${alice}`)
      .expect(404);
  });
});

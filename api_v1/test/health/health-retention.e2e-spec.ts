/**
 * Health retention: the server sets retain_until two years after consent, and
 * purge_expired_health_data() deletes only expired records, for api_role only.
 * Type: E2E (Supertest) against a running API, plus direct database calls.
 */
import request from 'supertest';
import { Client } from 'pg';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';
const API_ROLE_URL =
  process.env.DB_API_ROLE_URL ??
  'postgres://api_role:api_password@localhost:5432/campus_motion';
const ADMIN_ROLE_URL =
  process.env.DB_ADMIN_ROLE_URL ??
  'postgres://admin_role:admin_password@localhost:5432/campus_motion';

const run = Date.now();

async function signUpAndIn(name: string): Promise<string> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'HealthRetain123!';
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

function createHealth(token: string, consentGivenAt: string) {
  return request(BASE_URL)
    .post('/health')
    .set('Authorization', `Bearer ${token}`)
    .send({
      born: '2000-01-01',
      sensitive_data: 'Y2lwaGVydGV4dA==',
      client_key_version: 1,
      consent_given_at: consentGivenAt,
      // A client value must be ignored.
      retain_until: '2099-01-01',
    });
}

describe('health retention', () => {
  let expired: string;
  let current: string;
  let expiredId: number;
  let currentId: number;
  let apiRole: Client;
  let adminRole: Client;

  beforeAll(async () => {
    expired = await signUpAndIn('expired_health_retention');
    current = await signUpAndIn('current_health_retention');
    apiRole = new Client({ connectionString: API_ROLE_URL });
    adminRole = new Client({ connectionString: ADMIN_ROLE_URL });
    await apiRole.connect();
    await adminRole.connect();
  });

  afterAll(async () => {
    await apiRole.end();
    await adminRole.end();
  });

  it('sets retain_until two years after consent and ignores the client', async () => {
    const old = await createHealth(expired, '2023-01-15T10:00:00Z').expect(201);
    expect((old.body as { retain_until: string }).retain_until).toContain(
      '2025-01-15',
    );
    expiredId = (old.body as { user_id: number }).user_id;

    const now = new Date();
    const fresh = await createHealth(current, now.toISOString()).expect(201);
    expect(
      new Date(
        (fresh.body as { retain_until: string }).retain_until,
      ).getUTCFullYear(),
    ).toBeGreaterThanOrEqual(now.getUTCFullYear() + 2 - 1);
    currentId = (fresh.body as { user_id: number }).user_id;
  });

  it('rejects a consent date in the future, which would stretch retention', async () => {
    const token = await signUpAndIn('future_health_retention');
    await createHealth(token, '2999-01-01T00:00:00Z').expect(400);
  });

  it('is not changed by PUT /health', async () => {
    const res = await request(BASE_URL)
      .put('/health')
      .set('Authorization', `Bearer ${current}`)
      .send({
        sensitive_data: 'Y2lwaGVy',
        client_key_version: 1,
        retain_until: '2099-01-01',
      })
      .expect(200);
    expect((res.body as { retain_until: string }).retain_until).not.toContain(
      '2099',
    );
  });

  it('purges only expired records', async () => {
    const { rows } = await apiRole.query<{ user_id: number }>(
      'SELECT user_id FROM purge_expired_health_data()',
    );
    const purged = rows.map((r) => r.user_id);
    expect(purged).toContain(expiredId);
    expect(purged).not.toContain(currentId);

    await request(BASE_URL)
      .get('/health')
      .set('Authorization', `Bearer ${expired}`)
      .expect(404);
    await request(BASE_URL)
      .get('/health')
      .set('Authorization', `Bearer ${current}`)
      .expect(200);
  });

  it('cannot be run by other roles', async () => {
    await expect(
      adminRole.query('SELECT * FROM purge_expired_health_data()'),
    ).rejects.toThrow(/permission denied/i);
  });
});

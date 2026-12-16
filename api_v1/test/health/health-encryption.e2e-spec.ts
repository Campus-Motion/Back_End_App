/**
 * Health records encrypted on the device (client_key_version 2): no plaintext
 * column is filled, a version 1 record re-saved as version 2 loses its
 * plaintext, and an older app cannot write plaintext over an encrypted record.
 * Type: E2E (Supertest) against a running API, plus direct database calls.
 */
import request from 'supertest';
import postgres from 'postgres';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';
const API_ROLE_URL =
  process.env.DB_API_ROLE_URL ??
  'postgres://api_role:api_password@localhost:5432/campus_motion';

const run = Date.now();
const CIPHERTEXT = 'djI6aXY6Y2lwaGVydGV4dA==';

interface HealthRow {
  user_id: number;
  born: string | null;
  weight_kg: string | null;
  height_cm: string | null;
  heart_rate_bpm: number | null;
  sensitive_data: string;
  client_key_version: number;
}

async function signUpAndIn(name: string): Promise<string> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'HealthEncrypt123!';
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

function post(token: string, body: object) {
  return request(BASE_URL)
    .post('/health')
    .set('Authorization', `Bearer ${token}`)
    .send({ consent_given_at: new Date().toISOString(), ...body });
}

function put(token: string, body: object) {
  return request(BASE_URL)
    .put('/health')
    .set('Authorization', `Bearer ${token}`)
    .send(body);
}

async function read(token: string): Promise<HealthRow> {
  const res = await request(BASE_URL)
    .get('/health')
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return res.body as HealthRow;
}

describe('encrypted health records', () => {
  const api = postgres(API_ROLE_URL);

  afterAll(async () => {
    await api.end();
  });

  /** Fills the plaintext columns of a version 1 record, as older data has. */
  async function fillPlaintext(userId: number) {
    await api.begin(async (tx) => {
      await tx`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
      await tx`
        UPDATE health_data
        SET weight_kg = 70, height_cm = 180, heart_rate_bpm = 60
        WHERE user_id = ${userId}
      `;
    });
  }

  it('stores a version 2 record without born and keeps every plaintext column empty', async () => {
    const token = await signUpAndIn('health_v2_create');
    await post(token, {
      sensitive_data: CIPHERTEXT,
      client_key_version: 2,
      born: '2000-01-01',
    }).expect(201);

    expect(await read(token)).toMatchObject({
      born: null,
      weight_kg: null,
      height_cm: null,
      heart_rate_bpm: null,
      sensitive_data: CIPHERTEXT,
      client_key_version: 2,
    });
  });

  it('accepts a version 2 record with no born at all', async () => {
    const token = await signUpAndIn('health_v2_no_born');
    await post(token, {
      sensitive_data: CIPHERTEXT,
      client_key_version: 2,
    }).expect(201);
  });

  it('clears the plaintext of a version 1 record re-saved as version 2', async () => {
    const token = await signUpAndIn('health_v1_upgrade');
    const created = await post(token, {
      sensitive_data: '{"weight_kg":70}',
      client_key_version: 1,
      born: '2000-01-01',
    }).expect(201);
    await fillPlaintext((created.body as HealthRow).user_id);

    await put(token, {
      sensitive_data: CIPHERTEXT,
      client_key_version: 2,
      consent_given_at: new Date().toISOString(),
    }).expect(200);

    expect(await read(token)).toMatchObject({
      born: null,
      weight_kg: null,
      height_cm: null,
      heart_rate_bpm: null,
      sensitive_data: CIPHERTEXT,
      client_key_version: 2,
    });
  });

  describe('a record already at version 2', () => {
    let token: string;

    beforeAll(async () => {
      token = await signUpAndIn('health_v2_guard');
      await post(token, {
        sensitive_data: CIPHERTEXT,
        client_key_version: 2,
      }).expect(201);
    });

    afterEach(async () => {
      // Whatever was refused, the encrypted record is unchanged.
      expect(await read(token)).toMatchObject({
        born: null,
        sensitive_data: CIPHERTEXT,
        client_key_version: 2,
      });
    });

    it('refuses a version 1 save from an older app with 409', async () => {
      await put(token, {
        born: '1998-11-05',
        sensitive_data: '{"weight_kg":70}',
        client_key_version: 1,
      }).expect(409);
    });

    it('refuses sensitive_data without client_key_version with 400', async () => {
      await put(token, { sensitive_data: '{"weight_kg":70}' }).expect(400);
    });

    it('answers 422 to a plaintext born sent alone, which it cannot store', async () => {
      await put(token, { born: '1998-11-05' }).expect(422);
    });

    it('ignores a born sent with a version 2 save', async () => {
      await put(token, {
        born: '1998-11-05',
        sensitive_data: CIPHERTEXT,
        client_key_version: 2,
      }).expect(200);
    });

    it.each([
      ['weight_kg', { weight_kg: 70 }],
      ['empty sensitive_data', { sensitive_data: '', client_key_version: 2 }],
    ])('rejects %s with 400', async (_case, body) => {
      await put(token, body).expect(400);
    });

    it('answers 422 when only ignored fields are sent', async () => {
      await put(token, {
        consent_given_at: new Date().toISOString(),
        retain_until: '2099-01-01',
      }).expect(422);
    });
  });

  it('refuses to raise the version without new sensitive_data', async () => {
    const token = await signUpAndIn('health_v1_bare_upgrade');
    await post(token, {
      sensitive_data: '{"weight_kg":70}',
      client_key_version: 1,
      born: '2000-01-01',
    }).expect(201);

    await put(token, { client_key_version: 2 }).expect(400);

    // The plain JSON is not relabelled as encrypted.
    const row = await read(token);
    expect(row.born).not.toBeNull();
    expect(row).toMatchObject({
      sensitive_data: '{"weight_kg":70}',
      client_key_version: 1,
    });
  });

  it('still lets a version 1 record be updated by a version 1 app', async () => {
    const token = await signUpAndIn('health_v1_update');
    await post(token, {
      sensitive_data: '{"weight_kg":70}',
      client_key_version: 1,
      born: '2000-01-01',
    }).expect(201);

    await put(token, {
      sensitive_data: '{"weight_kg":71}',
      client_key_version: 1,
      born: '2000-02-02',
    }).expect(200);

    const row = await read(token);
    expect(row.born).toContain('2000-02-02');
    expect(row).toMatchObject({
      sensitive_data: '{"weight_kg":71}',
      client_key_version: 1,
    });
  });
});

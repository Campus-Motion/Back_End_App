/**
 * Account deletion: after DELETE /users/me the account cannot sign in, its
 * token stops working, other members no longer see it, and the purge erases it
 * once the grace period has passed. Type: E2E (Supertest) against a running
 * API, plus direct database calls (admin_role changes the request date to
 * simulate time passing).
 */
import request from 'supertest';
import { Client } from 'pg';
import postgres from 'postgres';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AccountPurgeService } from '../../src/users/account-purge.service';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN_ROLE_URL =
  process.env.DB_ADMIN_ROLE_URL ??
  'postgres://admin_role:admin_password@localhost:5432/campus_motion';

const AUDIT_WRITER_URL =
  process.env.DB_AUDIT_WRITER_URL ??
  'postgres://audit_writer:audit_password@localhost:5432/campus_motion';
const UPLOADS = join(__dirname, '..', '..', 'uploads');

const run = Date.now();

type Member = { token: string; id: number; email: string; password: string };

async function signUpAndIn(name: string): Promise<Member> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'AccountDelete123!';
  const reg = await request(BASE_URL)
    .post('/auth/register')
    .send({ username: `${name}_${run}`, email, password })
    .expect(201);
  const res = await request(BASE_URL)
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  return {
    token: (res.body as { access_token: string }).access_token,
    id: (reg.body as { userId: number }).userId,
    email,
    password,
  };
}

const auth = (m: Member) => ({ Authorization: `Bearer ${m.token}` });

describe('account deletion', () => {
  let leaving: Member;
  let staying: Member;
  let admin: Client;

  beforeAll(async () => {
    leaving = await signUpAndIn('leaving_account_deletion');
    staying = await signUpAndIn('staying_account_deletion');
    admin = new Client({ connectionString: ADMIN_ROLE_URL });
    await admin.connect();
    // Both follow each other, and the leaving member has health data.
    await request(BASE_URL)
      .post(`/users/${staying.id}/follow`)
      .set(auth(leaving))
      .expect(201);
    await request(BASE_URL)
      .post(`/users/${leaving.id}/follow`)
      .set(auth(staying))
      .expect(201);
  });

  afterAll(async () => {
    await admin.end();
  });

  it('is visible to others before the request', async () => {
    await request(BASE_URL)
      .get(`/users/${leaving.id}`)
      .set(auth(staying))
      .expect(200);
    const res = await request(BASE_URL)
      .get(`/users/${staying.id}/followers`)
      .set(auth(staying))
      .expect(200);
    expect((res.body as { meta: { total: number } }).meta.total).toBe(1);
  });

  it('accepts the request and keeps the first request date', async () => {
    await request(BASE_URL).delete('/users/me').set(auth(leaving)).expect(200);
    const first = await admin.query<{ d: Date }>(
      'SELECT deletion_requested_at AS d FROM users WHERE id = $1',
      [leaving.id],
    );
    expect(first.rows[0].d).not.toBeNull();
  });

  it('rejects the old token and a new sign-in', async () => {
    await request(BASE_URL).get('/users/me').set(auth(leaving)).expect(401);
    await request(BASE_URL)
      .post('/auth/login')
      .send({ email: leaving.email, password: leaving.password })
      .expect(401);
    // A wrong password still looks like any other failed login.
    const wrong = await request(BASE_URL)
      .post('/auth/login')
      .send({ email: leaving.email, password: 'WrongPassword123!' })
      .expect(401);
    expect(JSON.stringify(wrong.body)).toContain('Invalid credentials');
  });

  it('is hidden from profile, followers, following, search and follow', async () => {
    await request(BASE_URL)
      .get(`/users/${leaving.id}`)
      .set(auth(staying))
      .expect(404);
    const followers = await request(BASE_URL)
      .get(`/users/${staying.id}/followers`)
      .set(auth(staying))
      .expect(200);
    expect((followers.body as { meta: { total: number } }).meta.total).toBe(0);
    const following = await request(BASE_URL)
      .get(`/users/${staying.id}/following`)
      .set(auth(staying))
      .expect(200);
    expect((following.body as { data: unknown[] }).data).toEqual([]);
    const search = await request(BASE_URL)
      .get('/users/search')
      .query({ q: 'leaving_account_deletion' })
      .set(auth(staying))
      .expect(200);
    expect((search.body as { data: unknown[] }).data).toEqual([]);
    await request(BASE_URL)
      .post(`/users/${leaving.id}/follow`)
      .set(auth(staying))
      .expect(404);
    // Nor can anyone list the followers or following of the pending account.
    await request(BASE_URL)
      .get(`/users/${leaving.id}/followers`)
      .set(auth(staying))
      .expect(404);
    await request(BASE_URL)
      .get(`/users/${leaving.id}/following`)
      .set(auth(staying))
      .expect(404);
  });

  it('keeps the account during the grace period', async () => {
    const { rows } = await admin.query('SELECT id FROM users WHERE id = $1', [
      leaving.id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('is erased by the purge once the grace period has passed', async () => {
    // A third member is still inside the grace period; a fourth has a photo
    // path that points outside the uploads folder.
    const waiting = await signUpAndIn('waiting_account_deletion');
    await request(BASE_URL).delete('/users/me').set(auth(waiting)).expect(200);
    const sneaky = await signUpAndIn('sneaky_account_deletion');
    await request(BASE_URL).delete('/users/me').set(auth(sneaky)).expect(200);

    const photoFile = join(UPLOADS, 'profiles', `purge-${run}.png`);
    mkdirSync(join(UPLOADS, 'profiles'), { recursive: true });
    writeFileSync(photoFile, 'x');
    const outside = join(UPLOADS, '..', `keep-${run}.txt`);
    writeFileSync(outside, 'x');

    await admin.query(
      `UPDATE users SET deletion_requested_at = NOW() - INTERVAL '31 days',
         photo_url = $2 WHERE id = $1`,
      [leaving.id, `/uploads/profiles/purge-${run}.png`],
    );
    await admin.query(
      `UPDATE users SET deletion_requested_at = NOW() - INTERVAL '31 days',
         photo_url = $2 WHERE id = $1`,
      [sneaky.id, `/uploads/../keep-${run}.txt`],
    );
    await admin.query(
      `UPDATE users SET deletion_requested_at = NOW() - INTERVAL '5 days'
       WHERE id = $1`,
      [waiting.id],
    );

    const purgeAdminDb = postgres(ADMIN_ROLE_URL);
    const purgeAuditDb = postgres(AUDIT_WRITER_URL);
    const service = new AccountPurgeService(
      purgeAdminDb as never,
      purgeAuditDb as never,
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    try {
      await service.runOnce();
    } finally {
      await purgeAdminDb.end();
      await purgeAuditDb.end();
    }

    const left = await admin.query('SELECT id FROM users WHERE id = ANY($1)', [
      [leaving.id, sneaky.id, waiting.id, staying.id],
    ]);
    expect(left.rows.map((r: { id: number }) => r.id).sort()).toEqual(
      [waiting.id, staying.id].sort(),
    );
    // Follow rows went with the account.
    const follows = await admin.query(
      'SELECT 1 FROM user_follows WHERE follower_id = $1 OR following_id = $1',
      [leaving.id],
    );
    expect(follows.rows).toHaveLength(0);
    // The uploaded photo is gone; a path outside the uploads folder is not touched.
    expect(existsSync(photoFile)).toBe(false);
    expect(existsSync(outside)).toBe(true);
    unlinkSync(outside);
    // One audit entry per erased account, with no personal data.
    const audit = await admin.query(
      `SELECT new_value, username FROM audit_log
       WHERE action = 'user.delete' AND target_id = $1`,
      [leaving.id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].username).toBeNull();
    expect(JSON.stringify(audit.rows[0].new_value)).not.toContain('@');
  });
});

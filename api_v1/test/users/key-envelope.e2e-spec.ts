/**
 * Health data key envelope over HTTP: GET and PUT /users/me/key-envelope, and
 * PUT /auth/password saving the re-wrapped envelope with the new password.
 * Type: E2E (Supertest) against a running API.
 */
import request from 'supertest';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';

const run = Date.now();

interface Member {
  token: string;
  email: string;
  password: string;
}

async function signUpAndIn(name: string): Promise<Member> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'KeyEnvelope123!';
  await request(BASE_URL)
    .post('/auth/register')
    .send({ username: `${name}_${run}`, email, password })
    .expect(201);
  const res = await request(BASE_URL)
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  return {
    token: (res.body as { access_token: string }).access_token,
    email,
    password,
  };
}

function getEnvelope(member: Member) {
  return request(BASE_URL)
    .get('/users/me/key-envelope')
    .set('Authorization', `Bearer ${member.token}`);
}

function putEnvelope(member: Member, body: unknown) {
  return request(BASE_URL)
    .put('/users/me/key-envelope')
    .set('Authorization', `Bearer ${member.token}`)
    .send(body as object);
}

function postEnvelope(member: Member, body: unknown) {
  return request(BASE_URL)
    .post('/users/me/key-envelope')
    .set('Authorization', `Bearer ${member.token}`)
    .send(body as object);
}

function changePassword(member: Member, body: unknown) {
  return request(BASE_URL)
    .put('/auth/password')
    .set('Authorization', `Bearer ${member.token}`)
    .send(body as object);
}

function login(email: string, password: string) {
  return request(BASE_URL).post('/auth/login').send({ email, password });
}

describe('key envelope endpoints', () => {
  let owner: Member;
  let other: Member;

  beforeAll(async () => {
    owner = await signUpAndIn('envelope_owner');
    other = await signUpAndIn('envelope_other');
  });

  it('answers 404 before the first envelope is stored', async () => {
    await getEnvelope(owner).expect(404);
  });

  it('creates the first envelope, then refuses a second create with 409', async () => {
    const created = await postEnvelope(owner, {
      key_envelope: 'first',
    }).expect(201);
    expect(created.body).toMatchObject({ key_envelope: 'first' });

    // A second device that also found no envelope loses the race.
    await postEnvelope(owner, { key_envelope: 'competing' }).expect(409);
    const read = await getEnvelope(owner).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'first' });
  });

  it('replaces the caller envelope with PUT', async () => {
    await putEnvelope(owner, { key_envelope: 'second' }).expect(200);
    const read = await getEnvelope(owner).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'second' });
  });

  it('never shows one member the envelope of another', async () => {
    await getEnvelope(other).expect(404);
    await postEnvelope(other, { key_envelope: 'other' }).expect(201);
    const read = await getEnvelope(owner).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'second' });
  });

  it.each([
    ['missing', {}],
    ['null', { key_envelope: null }],
    ['empty', { key_envelope: '' }],
    ['too long', { key_envelope: 'e'.repeat(2049) }],
    ['for another member', { key_envelope: 'x', user_id: 1 }],
  ])('rejects a %s envelope with 400', async (_case, body) => {
    await putEnvelope(owner, body).expect(400);
    await postEnvelope(owner, body).expect(400);
    const read = await getEnvelope(owner).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'second' });
  });

  it('needs a signed-in member', async () => {
    await request(BASE_URL).get('/users/me/key-envelope').expect(401);
    await request(BASE_URL)
      .put('/users/me/key-envelope')
      .send({ key_envelope: 'x' })
      .expect(401);
    await request(BASE_URL)
      .post('/users/me/key-envelope')
      .send({ key_envelope: 'x' })
      .expect(401);
  });
});

describe('PUT /auth/password with key_envelope', () => {
  let member: Member;

  beforeEach(async () => {
    member = await signUpAndIn(
      `password_envelope_${Math.random().toString(36).slice(2, 8)}`,
    );
    await postEnvelope(member, { key_envelope: 'before' }).expect(201);
  });

  it('saves the new password and the envelope together', async () => {
    await changePassword(member, {
      current_password: member.password,
      new_password: 'NewPassword456!',
      key_envelope: 'after',
    }).expect(200);

    await login(member.email, 'NewPassword456!').expect(200);
    const read = await getEnvelope(member).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'after' });
  });

  it('leaves the envelope alone when none is sent', async () => {
    await changePassword(member, {
      current_password: member.password,
      new_password: 'NewPassword456!',
    }).expect(200);

    const read = await getEnvelope(member).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'before' });
  });

  it.each([
    ['null', null],
    ['empty', ''],
    ['too long', 'e'.repeat(2049)],
  ])(
    'rejects a %s envelope with 400 and changes nothing',
    async (_case, keyEnvelope) => {
      await changePassword(member, {
        current_password: member.password,
        new_password: 'NewPassword456!',
        key_envelope: keyEnvelope,
      }).expect(400);

      await login(member.email, member.password).expect(200);
      const read = await getEnvelope(member).expect(200);
      expect(read.body).toMatchObject({ key_envelope: 'before' });
    },
  );

  it('answers 401 to a wrong current password and changes nothing', async () => {
    await changePassword(member, {
      current_password: 'WrongPassword1!',
      new_password: 'NewPassword456!',
      key_envelope: 'after',
    }).expect(401);

    await login(member.email, member.password).expect(200);
    const read = await getEnvelope(member).expect(200);
    expect(read.body).toMatchObject({ key_envelope: 'before' });
  });
});

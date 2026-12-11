/**
 * GET /users/me/activities — authenticated user's personal activity history
 * with keyset cursor pagination and filters.
 * Type: E2E (Supertest), against a running API.
 */
import request from 'supertest';

const BASE_URL = process.env.API_URL ?? 'http://localhost:3000';
const run = Date.now();

async function signUpAndIn(name: string): Promise<{
  token: string;
  userId: number;
}> {
  const email = `${name}_${run}@campusmotion.test`;
  const password = 'MyActivities123!';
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
    userId: (reg.body as { userId: number }).userId,
  };
}

interface ActivityItem {
  id: number;
  title: string;
  type: string;
  user_id: number;
  is_public: boolean;
  started_at: string;
}

interface MyActivitiesResponse {
  data: ActivityItem[];
  meta: {
    limit: number;
    has_more: boolean;
    next_cursor: string | null;
  };
}

function myActivities(token: string, query = '') {
  return request(BASE_URL)
    .get(`/users/me/activities${query}`)
    .set('Authorization', `Bearer ${token}`);
}

describe('GET /users/me/activities', () => {
  let aliceToken: string;
  let aliceId: number;
  let bobToken: string;
  const aliceInitialIds: number[] = [];

  beforeAll(async () => {
    const alice = await signUpAndIn('alice_my_activities');
    const bob = await signUpAndIn('bob_my_activities');
    aliceToken = alice.token;
    aliceId = alice.userId;
    bobToken = bob.token;

    // Create 4 activities for Alice (mix of private/public, types, and an exact started_at tie)
    const fixtures = [
      {
        title: 'Alice Run 1',
        type: 'run',
        is_public: false,
        started_at: '2026-03-01T08:00:00Z',
      },
      {
        title: 'Alice Cycle Tie A',
        type: 'cycle',
        is_public: true,
        started_at: '2026-03-02T08:00:00Z',
      },
      {
        title: 'Alice Run Tie B',
        type: 'run',
        is_public: true,
        started_at: '2026-03-02T08:00:00Z',
      },
      {
        title: 'Alice Hike 4',
        type: 'hike',
        is_public: false,
        started_at: '2026-03-03T08:00:00Z',
      },
    ];

    for (const fixture of fixtures) {
      const res = await request(BASE_URL)
        .post('/activities')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send(fixture)
        .expect(201);
      aliceInitialIds.push((res.body as ActivityItem).id);
    }

    // Bob creates a public activity that must never appear in Alice's personal history
    await request(BASE_URL)
      .post('/activities')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({
        title: 'Bob Public Run',
        type: 'run',
        is_public: true,
        started_at: '2026-03-04T08:00:00Z',
      })
      .expect(201);
  });

  it('returns 401 without a token', async () => {
    await request(BASE_URL).get('/users/me/activities').expect(401);
  });

  it('returns only the signed-in user activities (private and public) and never another user public activity', async () => {
    const res = await myActivities(aliceToken).expect(200);
    const body = res.body as MyActivitiesResponse;

    expect(body.data.every((item) => item.user_id === aliceId)).toBe(true);
    expect(body.data.map((item) => item.id)).toEqual([
      aliceInitialIds[3],
      aliceInitialIds[2],
      aliceInitialIds[1],
      aliceInitialIds[0],
    ]);
    expect(body.meta).toEqual({
      limit: 20,
      has_more: false,
      next_cursor: null,
    });
  });

  it('paginates stably with next_cursor when a new activity is inserted between pages', async () => {
    const page1Res = await myActivities(aliceToken, '?limit=2').expect(200);
    const page1 = page1Res.body as MyActivitiesResponse;

    expect(page1.data.map((item) => item.id)).toEqual([
      aliceInitialIds[3],
      aliceInitialIds[2],
    ]);
    expect(page1.meta.has_more).toBe(true);
    expect(page1.meta.next_cursor).toBeTruthy();

    // Insert a newer activity while Alice is paging
    await request(BASE_URL)
      .post('/activities')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        title: 'Alice Inserted Mid-Pagination',
        type: 'run',
        is_public: false,
        started_at: '2026-03-05T08:00:00Z',
      })
      .expect(201);

    const page2Res = await myActivities(
      aliceToken,
      `?limit=2&cursor=${encodeURIComponent(page1.meta.next_cursor!)}`,
    ).expect(200);
    const page2 = page2Res.body as MyActivitiesResponse;

    expect(page2.data.map((item) => item.id)).toEqual([
      aliceInitialIds[1],
      aliceInitialIds[0],
    ]);
    expect(page2.meta).toEqual({
      limit: 2,
      has_more: false,
      next_cursor: null,
    });
  });

  it('combines type, public, after, and before filters and rejects invalid query params with 400', async () => {
    const filteredRes = await myActivities(
      aliceToken,
      '?type=run&public=true&after=2026-03-01T12:00:00Z&before=2026-03-03T00:00:00Z',
    ).expect(200);
    const filtered = filteredRes.body as MyActivitiesResponse;

    expect(filtered.data.map((item) => item.id)).toEqual([aliceInitialIds[2]]);

    await myActivities(aliceToken, '?limit=0').expect(400);
    await myActivities(aliceToken, '?limit=101').expect(400);
    await myActivities(aliceToken, '?type=bike').expect(400);
    await myActivities(aliceToken, '?after=not-a-date').expect(400);
    await myActivities(aliceToken, '?before=2026-02-30T00:00:00Z').expect(400);
    await myActivities(aliceToken, '?public=maybe').expect(400);
    await myActivities(aliceToken, '?cursor=bad-cursor').expect(400);
  });

  it('keeps legacy GET /activities working for older clients', async () => {
    const res = await request(BASE_URL)
      .get('/activities?limit=2&offset=0&public=true')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);

    const body = res.body as {
      data: ActivityItem[];
      meta: { total: number; offset: number };
    };
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.meta).toHaveProperty('total');
    expect(body.meta).toHaveProperty('offset', 0);
  });
});

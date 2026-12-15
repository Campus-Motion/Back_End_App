import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type postgres from 'postgres';
import {
  decodeActivityCursor,
  encodeActivityCursor,
} from '../../src/activities/activity-cursor';
import {
  ActivitiesService,
  ActivityRow,
} from '../../src/activities/activities.service';

interface RecordedQuery {
  text: string;
  values: unknown[];
}

interface SqlFragment {
  __fragment: true;
  text: string;
  values: unknown[];
  then: PromiseLike<unknown[]>['then'];
}

function isSqlFragment(value: unknown): value is SqlFragment {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__fragment' in value &&
    (value as SqlFragment).__fragment === true
  );
}

function isTemplateStringsArray(value: unknown): value is TemplateStringsArray {
  return Array.isArray(value) && 'raw' in value;
}

function createMockDb(responses: unknown[][]) {
  const queries: RecordedQuery[] = [];
  let responseIndex = 0;

  const sqlTag = (
    first: TemplateStringsArray | object[],
    ...rawValues: unknown[]
  ): SqlFragment => {
    if (!isTemplateStringsArray(first)) {
      return {
        __fragment: true,
        text: '?',
        values: [first],
        then(onFulfilled, onRejected) {
          return Promise.resolve([]).then(onFulfilled, onRejected);
        },
      };
    }
    const strings = first;
    let text = strings[0];
    const values: unknown[] = [];

    for (let i = 0; i < rawValues.length; i++) {
      const val = rawValues[i];
      if (isSqlFragment(val)) {
        text += val.text;
        values.push(...val.values);
      } else {
        text += '?';
        values.push(val);
      }
      text += strings[i + 1];
    }

    const normalizedText = text.replace(/\s+/g, ' ').trim();

    return {
      __fragment: true,
      text: normalizedText,
      values,
      then(onFulfilled, onRejected) {
        queries.push({ text: normalizedText, values });
        const next = responses[responseIndex++] ?? [];
        return Promise.resolve(next).then(onFulfilled, onRejected);
      },
    };
  };

  const apiDb = Object.assign(sqlTag, {
    begin: jest.fn((cb: (sql: typeof sqlTag) => Promise<unknown>) =>
      cb(sqlTag),
    ),
  });

  return {
    apiDb: apiDb as unknown as postgres.Sql,
    adminDb: {} as unknown as postgres.Sql,
    queries,
  };
}

function makeRow(overrides: Partial<ActivityRow> = {}): ActivityRow {
  return {
    id: 10,
    title: 'Morning Cycle',
    body: null,
    type: 'cycle',
    user_id: 5,
    event_id: null,
    is_public: false,
    started_at: '2026-11-26T08:00:00Z',
    created_at: '2026-11-26T08:00:00Z',
    updated_at: null,
    duration: null,
    distance_km: null,
    elevation_gain_m: null,
    elevation_loss_m: null,
    waypoint_count: 0,
    source: 'manual',
    ...overrides,
  };
}

describe('ActivitiesService', () => {
  it('creates an activity with duration, distance_km, started_at and source and returns numeric values', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [
        makeRow({
          started_at: '2026-11-25T07:15:00Z',
          duration: '42.5',
          distance_km: '15.250',
          source: 'live',
        }),
      ], // INSERT RETURNING
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const created = await service.create(
      {
        title: 'Morning Cycle',
        type: 'cycle',
        started_at: '2026-11-25T07:15:00Z',
        source: 'live',
        duration: 42.5,
        distance_km: 15.25,
        is_public: false,
      },
      5,
    );

    expect(created.duration).toBe(42.5);
    expect(created.distance_km).toBe(15.25);
    expect(created.type).toBe('cycle');
    expect(created.started_at).toBe('2026-11-25T07:15:00Z');
    expect(created.source).toBe('live');
    expect(created.waypoint_count).toBe(0);

    const insertQuery = queries[1];
    expect(insertQuery.text).toContain('INSERT INTO activities');
    expect(insertQuery.text).toContain('started_at');
    expect(insertQuery.text).toContain('source');
    expect(insertQuery.text).toContain('duration');
    expect(insertQuery.text).toContain('distance_km');
    expect(insertQuery.values).toEqual([
      'Morning Cycle',
      'cycle',
      5,
      null,
      false,
      null,
      '2026-11-25T07:15:00Z',
      'live',
      42.5,
      15.25,
    ]);
  });

  it('defaults started_at to NOW(), source to manual and is_public to false when omitted', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [],
      [makeRow({ type: 'run', duration: null, distance_km: null })],
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const created = await service.create(
      { title: 'Legacy Run', type: 'run' },
      5,
    );

    expect(created.duration).toBeNull();
    expect(created.distance_km).toBeNull();
    expect(created.source).toBe('manual');
    expect(created.is_public).toBe(false);
    expect(queries[1].text).toContain('COALESCE(?::timestamptz, NOW())');
    expect(queries[1].values).toEqual([
      'Legacy Run',
      'run',
      5,
      null,
      false,
      null,
      null,
      'manual',
      null,
      null,
    ]);
  });

  it('preserves explicit zero values for duration and distance_km on create and update', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [],
      [makeRow({ duration: 0, distance_km: 0 })],
      [],
      [{ user_id: 5 }],
      [makeRow({ duration: 0, distance_km: 0 })],
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const created = await service.create(
      { title: 'Zero Workout', type: 'run', duration: 0, distance_km: 0 },
      5,
    );
    expect(created.duration).toBe(0);
    expect(created.distance_km).toBe(0);
    expect(queries[1].values.slice(-2)).toEqual([0, 0]);

    const updated = await service.update(5, 10, {
      duration: 0,
      distance_km: 0,
    });
    expect(updated.duration).toBe(0);
    expect(updated.distance_km).toBe(0);
    expect(queries[4].values).toEqual([null, null, null, null, 0, 0, 10]);
  });

  it('updates duration, distance_km and type with partial payload', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ user_id: 5 }], // ownership check
      [makeRow({ duration: '55', distance_km: '20.5' })], // UPDATE RETURNING
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const updated = await service.update(5, 10, {
      type: 'cycle',
      duration: 55,
      distance_km: 20.5,
    });

    expect(updated.duration).toBe(55);
    expect(updated.distance_km).toBe(20.5);
    expect(queries[2].text).toContain('UPDATE activities SET');
    expect(queries[2].values).toEqual([
      null,
      'cycle',
      null,
      null,
      55,
      20.5,
      10,
    ]);
  });

  it('returns numeric duration and distance_km on findAll and findOne', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // findAll set_config
      [
        makeRow({ id: 1, duration: '30.5', distance_km: '10.000' }),
        makeRow({ id: 2, duration: null, distance_km: null }),
      ], // findAll SELECT
      [{ count: 2 }], // findAll COUNT
      [], // findOne set_config
      [makeRow({ id: 1, duration: '30.5', distance_km: '10.000' })], // findOne SELECT
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const list = await service.findAll(5, 20, 0, 'cycle');
    expect(list.data).toHaveLength(2);
    expect(list.data[0].duration).toBe(30.5);
    expect(list.data[0].distance_km).toBe(10);
    expect(list.data[1].duration).toBeNull();
    expect(list.data[1].distance_km).toBeNull();
    expect(queries[1].text).toContain(
      '(EXTRACT(EPOCH FROM duration) / 60.0)::double precision AS duration',
    );
    expect(queries[1].text).toContain(
      'distance_km::double precision AS distance_km',
    );

    const single = await service.findOne(5, 1);
    expect(single.duration).toBe(30.5);
    expect(single.distance_km).toBe(10);
    expect(queries[4].text).toContain(
      '(EXTRACT(EPOCH FROM duration) / 60.0)::double precision AS duration',
    );
    expect(queries[4].text).toContain(
      'distance_km::double precision AS distance_km',
    );
  });

  it('throws NotFoundException when findOne does not find an activity', async () => {
    const { apiDb, adminDb } = createMockDb([[], []]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.findOne(5, 999)).rejects.toThrow(NotFoundException);
  });

  it('locks the parent row and updates waypoint_count, elevation and unset duration/distance atomically in addWaypoints', async () => {
    const insertedWaypoints = [
      {
        id: 1,
        activity_id: 10,
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-11-26T08:00:00Z',
        sequence_order: 1,
      },
      {
        id: 2,
        activity_id: 10,
        latitude: 46.5291,
        longitude: 6.5668,
        altitude_m: 435.4,
        recorded_at: '2026-11-26T08:10:00Z',
        sequence_order: 2,
      },
      {
        id: 3,
        activity_id: 10,
        latitude: 46.5291,
        longitude: 6.5768,
        altitude_m: 425.1,
        recorded_at: '2026-11-26T08:20:00Z',
        sequence_order: 3,
      },
    ];
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5, duration: null, distance_km: null }], // ownership + FOR UPDATE lock
      insertedWaypoints, // INSERT INTO activity_waypoints
      insertedWaypoints, // SELECT all activity_waypoints
      [], // UPDATE activities
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const result = await service.addWaypoints(5, 10, [
      {
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-11-26T08:00:00Z',
        sequence_order: 1,
      },
      {
        latitude: 46.5291,
        longitude: 6.5668,
        altitude_m: 435.4,
        recorded_at: '2026-11-26T08:10:00Z',
        sequence_order: 2,
      },
      {
        latitude: 46.5291,
        longitude: 6.5768,
        altitude_m: 425.1,
        recorded_at: '2026-11-26T08:20:00Z',
        sequence_order: 3,
      },
    ]);

    expect(result.inserted).toBe(3);
    expect(result.waypoints).toEqual(insertedWaypoints);
    expect(queries[1].text).toContain('FOR UPDATE');

    const updateQuery = queries[4];
    expect(updateQuery.text).toContain('UPDATE activities SET');
    expect(updateQuery.text).toContain('waypoint_count = ?');
    expect(updateQuery.text).toContain('elevation_gain_m = ?');
    expect(updateQuery.text).toContain('elevation_loss_m = ?');
    expect(updateQuery.text).toContain(
      "duration = ?::double precision * INTERVAL '1 minute'",
    );
    expect(updateQuery.text).toContain('distance_km = ?');
    expect(updateQuery.values[0]).toBe(3);
    expect(updateQuery.values[1]).toBe(35);
    expect(updateQuery.values[2]).toBe(10);
    expect(updateQuery.values[3]).toBe(20);
    expect(updateQuery.values[4]).toBeCloseTo(1.878, 2);
    expect(updateQuery.values[5]).toBe(10);
  });

  it('continues updating duration and distance_km across multi-batch waypoint uploads', async () => {
    const batch1 = [
      {
        id: 1,
        activity_id: 10,
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-11-26T08:00:00Z',
        sequence_order: 1,
      },
      {
        id: 2,
        activity_id: 10,
        latitude: 46.5291,
        longitude: 6.5668,
        altitude_m: 420,
        recorded_at: '2026-11-26T08:10:00Z',
        sequence_order: 2,
      },
    ];
    const batch2 = [
      {
        id: 3,
        activity_id: 10,
        latitude: 46.5391,
        longitude: 6.5668,
        altitude_m: 430,
        recorded_at: '2026-11-26T08:25:00Z',
        sequence_order: 3,
      },
    ];
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5, duration: '10', distance_km: '1.112' }], // batch1 totals already stored
      batch2, // INSERT batch 2
      [...batch1, ...batch2], // SELECT all waypoints
      [], // UPDATE activities
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await service.addWaypoints(5, 10, [
      {
        latitude: 46.5391,
        longitude: 6.5668,
        altitude_m: 430,
        recorded_at: '2026-11-26T08:25:00Z',
        sequence_order: 3,
      },
    ]);

    const updateQuery = queries[4];
    expect(updateQuery.text).toContain(
      "duration = ?::double precision * INTERVAL '1 minute'",
    );
    expect(updateQuery.text).toContain('distance_km = ?');
    expect(updateQuery.values).toEqual([3, 30, 0, 25, 2.224, 10]);
  });

  it('preserves explicitly provided duration and distance_km when adding waypoints', async () => {
    const insertedWaypoints = [
      {
        id: 1,
        activity_id: 10,
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-11-26T08:00:00Z',
        sequence_order: 1,
      },
      {
        id: 2,
        activity_id: 10,
        latitude: 46.5291,
        longitude: 6.5668,
        altitude_m: 420,
        recorded_at: '2026-11-26T08:20:00Z',
        sequence_order: 2,
      },
    ];
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5, duration: '15', distance_km: '1.5' }], // client stopwatch values
      insertedWaypoints,
      insertedWaypoints,
      [],
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await service.addWaypoints(5, 10, [
      {
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-11-26T08:00:00Z',
        sequence_order: 1,
      },
      {
        latitude: 46.5291,
        longitude: 6.5668,
        altitude_m: 420,
        recorded_at: '2026-11-26T08:20:00Z',
        sequence_order: 2,
      },
    ]);

    const updateQuery = queries[4];
    expect(updateQuery.text).toContain('duration = duration');
    expect(updateQuery.text).toContain('distance_km = distance_km');
    expect(updateQuery.values).toEqual([2, 20, 0, 10]);
  });

  it('returns early in addWaypoints when the waypoint list is empty', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5, duration: null, distance_km: null }], // ownership check
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.addWaypoints(5, 10, [])).resolves.toEqual({
      inserted: 0,
      waypoints: [],
    });
    expect(queries).toHaveLength(2);
  });

  it('erases all waypoints for an owned activity and resets waypoint_count to 0 while keeping summary metrics', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5 }], // ownership + FOR UPDATE lock
      [{ id: 101 }, { id: 102 }, { id: 103 }], // DELETE FROM activity_waypoints RETURNING id
      [], // UPDATE activities SET waypoint_count = 0
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.deleteWaypoints(5, 10)).resolves.toEqual({
      message: 'Activity waypoints deleted',
      activity_id: 10,
      deleted: 3,
      waypoint_count: 0,
    });

    expect(queries[0].values).toEqual(['5']);
    expect(queries[1].text).toContain('FOR UPDATE');
    expect(queries[1].values).toEqual([10]);
    expect(queries[2].text).toContain(
      'DELETE FROM activity_waypoints WHERE activity_id = ? RETURNING id',
    );
    expect(queries[2].values).toEqual([10]);
    expect(queries[3].text).toContain(
      'UPDATE activities SET waypoint_count = 0',
    );
    expect(queries[3].text).not.toContain('duration');
    expect(queries[3].text).not.toContain('distance_km');
    expect(queries[3].text).not.toContain('elevation_gain_m');
    expect(queries[3].text).not.toContain('elevation_loss_m');
    expect(queries[3].values).toEqual([10]);
  });

  it('is idempotent when deleting waypoints on an owned activity with zero waypoints', async () => {
    const { apiDb, adminDb } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 5 }], // ownership + FOR UPDATE lock
      [], // DELETE returns 0 rows
      [], // UPDATE activities
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.deleteWaypoints(5, 10)).resolves.toEqual({
      message: 'Activity waypoints deleted',
      activity_id: 10,
      deleted: 0,
      waypoint_count: 0,
    });
  });

  it('throws NotFoundException in deleteWaypoints when activity does not exist or is hidden by RLS', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [], // SELECT FOR UPDATE returns no row
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.deleteWaypoints(5, 999)).rejects.toThrow(
      NotFoundException,
    );
    expect(queries).toHaveLength(2);
  });

  it('throws ForbiddenException in deleteWaypoints when activity belongs to another user', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [{ id: 10, user_id: 99 }], // owned by another user
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(service.deleteWaypoints(5, 10)).rejects.toThrow(
      ForbiddenException,
    );
    expect(queries).toHaveLength(2);
  });

  it('findMine filters strictly by user_id, orders by (started_at DESC, id DESC), and returns next_cursor when has_more is true', async () => {
    const { apiDb, adminDb, queries } = createMockDb([
      [], // set_config
      [
        {
          ...makeRow({
            id: 30,
            user_id: 5,
            started_at: '2026-11-26T08:00:00.654321Z',
            duration: '45.5',
            distance_km: '12.345',
          }),
          cursor_started_at: '2026-11-26T08:00:00.654321Z',
        },
        {
          ...makeRow({
            id: 29,
            user_id: 5,
            started_at: '2026-11-25T08:00:00.123456Z',
            is_public: true,
          }),
          cursor_started_at: '2026-11-25T08:00:00.123456Z',
        },
        {
          ...makeRow({
            id: 28,
            user_id: 5,
            started_at: '2026-11-24T08:00:00.000000Z',
          }),
          cursor_started_at: '2026-11-24T08:00:00.000000Z',
        },
      ],
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const page = await service.findMine(5, { limit: 2 });

    expect(page.data).toHaveLength(2);
    expect(page.data.map((a) => a.id)).toEqual([30, 29]);
    expect(page.data[0].duration).toBe(45.5);
    expect(page.data[0].distance_km).toBe(12.345);
    expect(page.data[0]).not.toHaveProperty('cursor_started_at');
    expect(page.meta.limit).toBe(2);
    expect(page.meta.has_more).toBe(true);
    expect(page.meta.next_cursor).toBeTruthy();
    expect(decodeActivityCursor(page.meta.next_cursor!)).toEqual({
      startedAt: '2026-11-25T08:00:00.123456Z',
      id: 29,
    });

    expect(queries[0].text).toContain("set_config('app.current_user_id'");
    expect(queries[0].values).toEqual(['5']);
    expect(queries[1].text).toContain('WHERE user_id = ?');
    expect(queries[1].text).toContain('ORDER BY started_at DESC, id DESC');
    expect(queries[1].text).toContain('LIMIT ?');
    expect(queries[1].values).toEqual([5, 3]);
  });

  it('findMine returns has_more=false and next_cursor=null when row count equals limit', async () => {
    const { apiDb, adminDb } = createMockDb([
      [],
      [
        {
          ...makeRow({ id: 2, user_id: 5 }),
          cursor_started_at: '2026-11-26T08:00:00.000000Z',
        },
        {
          ...makeRow({ id: 1, user_id: 5 }),
          cursor_started_at: '2026-11-25T08:00:00.000000Z',
        },
      ],
    ]);
    const service = new ActivitiesService(apiDb, adminDb);

    const page = await service.findMine(5, { limit: 2 });
    expect(page.data).toHaveLength(2);
    expect(page.meta).toEqual({
      limit: 2,
      has_more: false,
      next_cursor: null,
    });
  });

  it('findMine binds type, public, after, before, and keyset cursor filters together', async () => {
    const cursor = encodeActivityCursor({
      startedAt: '2026-11-25T08:00:00.123456Z',
      id: 29,
    });
    const { apiDb, adminDb, queries } = createMockDb([[], []]);
    const service = new ActivitiesService(apiDb, adminDb);

    const page = await service.findMine(5, {
      limit: 10,
      cursor,
      type: 'run',
      public: false,
      after: '2026-11-01T00:00:00Z',
      before: '2026-12-01T00:00:00Z',
    });

    expect(page).toEqual({
      data: [],
      meta: { limit: 10, has_more: false, next_cursor: null },
    });

    const selectQuery = queries[1];
    expect(selectQuery.text).toContain('WHERE user_id = ?');
    expect(selectQuery.text).toContain('AND type = ?');
    expect(selectQuery.text).toContain('AND is_public = ?');
    expect(selectQuery.text).toContain('AND started_at > ?::timestamptz');
    expect(selectQuery.text).toContain('AND started_at < ?::timestamptz');
    expect(selectQuery.text).toContain(
      'AND (started_at, id) < (?::timestamptz, ?)',
    );
    expect(selectQuery.values).toEqual([
      5,
      'run',
      false,
      '2026-11-01T00:00:00Z',
      '2026-12-01T00:00:00Z',
      '2026-11-25T08:00:00.123456Z',
      29,
      11,
    ]);
  });

  it('findMine rejects a malformed cursor with BadRequestException before querying the DB', async () => {
    const { apiDb, adminDb, queries } = createMockDb([]);
    const service = new ActivitiesService(apiDb, adminDb);

    await expect(
      service.findMine(5, { cursor: 'not-valid-cursor' }),
    ).rejects.toThrow(BadRequestException);
    expect(queries).toHaveLength(0);
  });
});

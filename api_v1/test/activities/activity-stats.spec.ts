import type { Server } from 'node:http';
import {
  ArgumentMetadata,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type postgres from 'postgres';
import request from 'supertest';
import { ActivitiesService } from '../../src/activities/activities.service';
import {
  ActivityStatsRow,
  EMPTY_ACTIVITY_STATS,
  formatActivityStatsRow,
} from '../../src/activities/activity-metrics';
import { QueryActivityStatsDto } from '../../src/activities/dto/query-activity-stats.dto';
import { JwtStrategy } from '../../src/auth/jwt.strategy';
import { UsersController } from '../../src/users/users.controller';
import { UsersService } from '../../src/users/users.service';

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

interface FixtureActivity {
  id: number;
  user_id: number;
  type: string;
  is_public: boolean;
  started_at: string;
  created_at: string;
  duration_minutes: number | null;
  distance_km: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  waypoint_count: number;
  source: 'manual' | 'live' | 'fit_import';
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

function aggregateRows(
  rows: FixtureActivity[],
  type?: string,
): ActivityStatsRow {
  let gpsCount = 0;
  let totalDistance = 0;
  let totalDuration = 0;
  let totalGain: number | null = null;
  let totalLoss: number | null = null;
  let longestDistance: number | null = null;
  let longestDuration: number | null = null;
  let biggestElevation: number | null = null;

  for (const row of rows) {
    if (row.waypoint_count >= 2) gpsCount++;
    if (row.distance_km !== null) {
      totalDistance += row.distance_km;
      if (
        row.distance_km > 0 &&
        (longestDistance === null || row.distance_km > longestDistance)
      ) {
        longestDistance = row.distance_km;
      }
    }
    if (row.duration_minutes !== null) {
      totalDuration += row.duration_minutes;
      if (
        row.duration_minutes > 0 &&
        (longestDuration === null || row.duration_minutes > longestDuration)
      ) {
        longestDuration = row.duration_minutes;
      }
    }
    if (row.elevation_gain_m !== null) {
      totalGain = (totalGain ?? 0) + row.elevation_gain_m;
    }
    if (row.elevation_loss_m !== null) {
      totalLoss = (totalLoss ?? 0) + row.elevation_loss_m;
    }
    if (row.elevation_gain_m !== null || row.elevation_loss_m !== null) {
      const absElev = (row.elevation_gain_m ?? 0) + (row.elevation_loss_m ?? 0);
      if (biggestElevation === null || absElev > biggestElevation) {
        biggestElevation = absElev;
      }
    }
  }

  return {
    ...(type !== undefined ? { type } : {}),
    activity_count: rows.length,
    gps_activity_count: gpsCount,
    total_distance_km: totalDistance,
    total_duration_minutes: totalDuration,
    total_elevation_gain_m: totalGain !== null ? String(totalGain) : null,
    total_elevation_loss_m: totalLoss !== null ? String(totalLoss) : null,
    longest_distance_km: longestDistance,
    longest_duration_minutes: longestDuration,
    biggest_total_climb_and_descent_m:
      biggestElevation !== null ? String(biggestElevation) : null,
  };
}

/**
 * Simulates PostgreSQL RLS (own + public rows) and evaluates the WHERE / GROUP BY
 * clauses actually emitted by ActivitiesService.getUserStats so tests catch any
 * missing user_id predicate, wrong timestamp column, or waypoint join.
 */
function createInMemoryActivitiesDb(fixtures: FixtureActivity[]) {
  const queries: RecordedQuery[] = [];
  let currentRlsUserId: number | null = null;

  const evaluateQuery = (text: string, values: unknown[]): unknown[] => {
    if (text.startsWith("SELECT set_config('app.current_user_id'")) {
      currentRlsUserId = Number(values[0]);
      return [];
    }

    // Apply PostgreSQL RLS policy on activities: own rows OR public rows.
    let rows = fixtures.filter(
      (row) => row.user_id === currentRlsUserId || row.is_public,
    );

    let valIndex = 0;
    if (text.includes('WHERE user_id = ?')) {
      const ownerId = Number(values[valIndex++]);
      rows = rows.filter((row) => row.user_id === ownerId);
    }
    if (text.includes('AND type = ?')) {
      const type = String(values[valIndex++]);
      rows = rows.filter((row) => row.type === type);
    }
    if (text.includes('AND started_at > ?')) {
      const after = values[valIndex++] as Date;
      rows = rows.filter((row) => Date.parse(row.started_at) > after.getTime());
    }
    if (text.includes('AND started_at < ?')) {
      const before = values[valIndex++] as Date;
      rows = rows.filter(
        (row) => Date.parse(row.started_at) < before.getTime(),
      );
    }

    if (text.includes('GROUP BY type')) {
      const byType = new Map<string, FixtureActivity[]>();
      for (const row of rows) {
        const list = byType.get(row.type) ?? [];
        list.push(row);
        byType.set(row.type, list);
      }
      return [...byType.keys()]
        .sort()
        .map((type) => aggregateRows(byType.get(type)!, type));
    }

    return [aggregateRows(rows)];
  };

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

    let text = first[0];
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
      text += first[i + 1];
    }

    const normalizedText = text.replace(/\s+/g, ' ').trim();

    return {
      __fragment: true,
      text: normalizedText,
      values,
      then(onFulfilled, onRejected) {
        queries.push({ text: normalizedText, values });
        const result = evaluateQuery(normalizedText, values);
        return Promise.resolve(result).then(onFulfilled, onRejected);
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

const validationPipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validateQuery(value: unknown) {
  const metadata: ArgumentMetadata = {
    type: 'query',
    metatype: QueryActivityStatsDto,
  };
  return validationPipe.transform(value, metadata);
}

describe('QueryActivityStatsDto', () => {
  it('accepts an empty query and valid type, date range and group_by filters', async () => {
    await expect(validateQuery({})).resolves.toEqual({});

    await expect(
      validateQuery({
        type: 'cycle',
        after: '2026-03-01T00:00:00Z',
        before: '2026-03-31T23:59:59Z',
        group_by: 'type',
      }),
    ).resolves.toMatchObject({
      type: 'cycle',
      after: '2026-03-01T00:00:00Z',
      before: '2026-03-31T23:59:59Z',
      group_by: 'type',
    });
  });

  it('rejects invalid type, dates, group_by and unknown parameters', async () => {
    await expect(validateQuery({ type: 'bike' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(validateQuery({ after: 'not-a-date' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      validateQuery({ before: '2026-02-30T10:00:00Z' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(validateQuery({ group_by: 'day' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(validateQuery({ user_id: '2' })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('formatActivityStatsRow', () => {
  it('returns zeroed totals and null records when no row is supplied', () => {
    expect(formatActivityStatsRow(undefined)).toEqual(EMPTY_ACTIVITY_STATS);
  });

  it('parses numeric strings, rounds floats to 3 decimals and preserves zero elevation', () => {
    expect(
      formatActivityStatsRow({
        activity_count: '3',
        gps_activity_count: '2',
        total_distance_km: '16.500000000000004',
        total_duration_minutes: '80.1234',
        total_elevation_gain_m: '0',
        total_elevation_loss_m: '0',
        longest_distance_km: '10.5',
        longest_duration_minutes: '50.25',
        biggest_total_climb_and_descent_m: '0',
      }),
    ).toEqual({
      activity_count: 3,
      gps_activity_count: 2,
      total_distance_km: 16.5,
      total_duration_minutes: 80.123,
      total_elevation_gain_m: 0,
      total_elevation_loss_m: 0,
      longest_distance_km: 10.5,
      longest_duration_minutes: 50.25,
      biggest_total_climb_and_descent_m: 0,
    });
  });
});

describe('ActivitiesService.getUserStats', () => {
  const mixedFixtures: FixtureActivity[] = [
    // Caller (user 5) — manual run with no GPS / elevation
    {
      id: 1,
      user_id: 5,
      type: 'run',
      is_public: false,
      started_at: '2026-03-01T08:00:00Z',
      created_at: '2026-03-10T08:00:00Z',
      duration_minutes: 30,
      distance_km: 5.5,
      elevation_gain_m: null,
      elevation_loss_m: null,
      waypoint_count: 0,
      source: 'manual',
    },
    // Caller (user 5) — FIT imported run with GPS and elevation
    {
      id: 2,
      user_id: 5,
      type: 'run',
      is_public: true,
      started_at: '2026-03-10T07:30:00Z',
      created_at: '2026-03-10T09:00:00Z',
      duration_minutes: 52.5,
      distance_km: 10.25,
      elevation_gain_m: 140,
      elevation_loss_m: 120,
      waypoint_count: 240,
      source: 'fit_import',
    },
    // Caller (user 5) — live cycle with 1 waypoint (not a GPS track: < 2) and flat 0m elevation
    {
      id: 3,
      user_id: 5,
      type: 'cycle',
      is_public: false,
      started_at: '2026-03-15T16:00:00Z',
      created_at: '2026-03-15T17:00:00Z',
      duration_minutes: 45,
      distance_km: 18.0,
      elevation_gain_m: 0,
      elevation_loss_m: 0,
      waypoint_count: 1,
      source: 'live',
    },
    // Caller (user 5) — FIT cycle with GPS and higher elevation
    {
      id: 4,
      user_id: 5,
      type: 'cycle',
      is_public: false,
      started_at: '2026-03-20T09:00:00Z',
      created_at: '2026-03-20T12:00:00Z',
      duration_minutes: 90,
      distance_km: 32.5,
      elevation_gain_m: 420,
      elevation_loss_m: 380,
      waypoint_count: 500,
      source: 'fit_import',
    },
    // Caller (user 5) — manual zero-distance/zero-duration session
    {
      id: 5,
      user_id: 5,
      type: 'other',
      is_public: false,
      started_at: '2026-03-25T18:00:00Z',
      created_at: '2026-03-25T18:00:00Z',
      duration_minutes: 0,
      distance_km: 0,
      elevation_gain_m: null,
      elevation_loss_m: null,
      waypoint_count: 0,
      source: 'manual',
    },
    // Other user (user 9) — PUBLIC run with huge stats (MUST NEVER be included)
    {
      id: 6,
      user_id: 9,
      type: 'run',
      is_public: true,
      started_at: '2026-03-12T08:00:00Z',
      created_at: '2026-03-12T10:00:00Z',
      duration_minutes: 240,
      distance_km: 42.195,
      elevation_gain_m: 1500,
      elevation_loss_m: 1500,
      waypoint_count: 1000,
      source: 'fit_import',
    },
    // Other user (user 9) — PRIVATE run (MUST NEVER be included)
    {
      id: 7,
      user_id: 9,
      type: 'run',
      is_public: false,
      started_at: '2026-03-13T08:00:00Z',
      created_at: '2026-03-13T10:00:00Z',
      duration_minutes: 100,
      distance_km: 20,
      elevation_gain_m: 500,
      elevation_loss_m: 500,
      waypoint_count: 400,
      source: 'live',
    },
  ];

  it('returns zeroed counts and null records for an empty history without reading activity_waypoints', async () => {
    const { apiDb, adminDb, queries } = createInMemoryActivitiesDb([]);
    const service = new ActivitiesService(apiDb, adminDb);

    const stats = await service.getUserStats(42);
    expect(stats).toEqual(EMPTY_ACTIVITY_STATS);

    // Exactly two statements: set_config + single aggregate SELECT over activities
    expect(queries).toHaveLength(2);
    expect(queries[0].values).toEqual(['42']);
    expect(queries[1].text).toContain('FROM activities');
    expect(queries[1].text).toContain('WHERE user_id = ?');
    expect(queries[1].text).not.toContain('activity_waypoints');
    expect(queries[1].values).toEqual([42]);
  });

  it('aggregates mixed manual and FIT activities while strictly excluding other users public activities', async () => {
    const { apiDb, adminDb, queries } =
      createInMemoryActivitiesDb(mixedFixtures);
    const service = new ActivitiesService(apiDb, adminDb);

    const allStats = await service.getUserStats(5);
    expect(allStats).toEqual({
      activity_count: 5,
      gps_activity_count: 2,
      total_distance_km: 66.25,
      total_duration_minutes: 217.5,
      total_elevation_gain_m: 560,
      total_elevation_loss_m: 500,
      longest_distance_km: 32.5,
      longest_duration_minutes: 90,
      biggest_total_climb_and_descent_m: 800,
    });

    // User 99 has no own activities; user 9's public run must NOT leak into user 99's stats.
    const isolatedStats = await service.getUserStats(99);
    expect(isolatedStats).toEqual(EMPTY_ACTIVITY_STATS);
    expect(queries.every((q) => !q.text.includes('activity_waypoints'))).toBe(
      true,
    );
  });

  it('filters by type and returns null records when only zero-valued or no activities match', async () => {
    const { apiDb, adminDb } = createInMemoryActivitiesDb(mixedFixtures);
    const service = new ActivitiesService(apiDb, adminDb);

    const runStats = await service.getUserStats(5, { type: 'run' });
    expect(runStats).toEqual({
      activity_count: 2,
      gps_activity_count: 1,
      total_distance_km: 15.75,
      total_duration_minutes: 82.5,
      total_elevation_gain_m: 140,
      total_elevation_loss_m: 120,
      longest_distance_km: 10.25,
      longest_duration_minutes: 52.5,
      biggest_total_climb_and_descent_m: 260,
    });

    // Manual zero-distance/duration activity counts toward activity_count but produces null records.
    const otherStats = await service.getUserStats(5, { type: 'other' });
    expect(otherStats).toEqual({
      activity_count: 1,
      gps_activity_count: 0,
      total_distance_km: 0,
      total_duration_minutes: 0,
      total_elevation_gain_m: null,
      total_elevation_loss_m: null,
      longest_distance_km: null,
      longest_duration_minutes: null,
      biggest_total_climb_and_descent_m: null,
    });

    const hikeStats = await service.getUserStats(5, { type: 'hike' });
    expect(hikeStats).toEqual(EMPTY_ACTIVITY_STATS);
  });

  it('filters exclusively by after and before on started_at rather than created_at', async () => {
    const { apiDb, adminDb, queries } =
      createInMemoryActivitiesDb(mixedFixtures);
    const service = new ActivitiesService(apiDb, adminDb);

    // Activity #1 has started_at=2026-03-01 (excluded) even though created_at=2026-03-10.
    // Activity #2 has started_at=2026-03-10T07:30:00Z (strictly inside window -> included).
    // Activity #3 has started_at=2026-03-15T16:00:00Z (exact upper boundary -> excluded).
    const ranged = await service.getUserStats(5, {
      after: '2026-03-10T07:29:59Z',
      before: '2026-03-15T16:00:00Z',
    });

    expect(ranged).toEqual({
      activity_count: 1,
      gps_activity_count: 1,
      total_distance_km: 10.25,
      total_duration_minutes: 52.5,
      total_elevation_gain_m: 140,
      total_elevation_loss_m: 120,
      longest_distance_km: 10.25,
      longest_duration_minutes: 52.5,
      biggest_total_climb_and_descent_m: 260,
    });
    expect(queries[1].text).toContain('AND started_at > ?');
    expect(queries[1].text).toContain('AND started_at < ?');
    expect(queries[1].values).toEqual([
      5,
      new Date('2026-03-10T07:29:59Z'),
      new Date('2026-03-15T16:00:00Z'),
    ]);

    // Exact boundary values on both ends are excluded (exclusive bounds matching GET /users/me/activities).
    const exactBoundaries = await service.getUserStats(5, {
      after: '2026-03-10T07:30:00Z',
      before: '2026-03-15T16:00:00Z',
    });
    expect(exactBoundaries).toEqual(EMPTY_ACTIVITY_STATS);
  });

  it('groups statistics by discipline in one SQL query when group_by=type is requested', async () => {
    const { apiDb, adminDb, queries } =
      createInMemoryActivitiesDb(mixedFixtures);
    const service = new ActivitiesService(apiDb, adminDb);

    const grouped = await service.getUserStats(5, { group_by: 'type' });
    expect(grouped).toEqual({
      data: {
        cycle: {
          activity_count: 2,
          gps_activity_count: 1,
          total_distance_km: 50.5,
          total_duration_minutes: 135,
          total_elevation_gain_m: 420,
          total_elevation_loss_m: 380,
          longest_distance_km: 32.5,
          longest_duration_minutes: 90,
          biggest_total_climb_and_descent_m: 800,
        },
        other: {
          activity_count: 1,
          gps_activity_count: 0,
          total_distance_km: 0,
          total_duration_minutes: 0,
          total_elevation_gain_m: null,
          total_elevation_loss_m: null,
          longest_distance_km: null,
          longest_duration_minutes: null,
          biggest_total_climb_and_descent_m: null,
        },
        run: {
          activity_count: 2,
          gps_activity_count: 1,
          total_distance_km: 15.75,
          total_duration_minutes: 82.5,
          total_elevation_gain_m: 140,
          total_elevation_loss_m: 120,
          longest_distance_km: 10.25,
          longest_duration_minutes: 52.5,
          biggest_total_climb_and_descent_m: 260,
        },
      },
    });
    expect(queries).toHaveLength(2);
    expect(queries[1].text).toContain('GROUP BY type ORDER BY type ASC');
    expect(queries[1].text).not.toContain('activity_waypoints');

    // Empty history with group_by=type returns an empty map.
    const emptyGrouped = await service.getUserStats(99, { group_by: 'type' });
    expect(emptyGrouped).toEqual({ data: {} });
  });
});

describe('GET /users/me/activities/stats HTTP route', () => {
  let app: INestApplication;
  const getUserStats = jest.fn();
  const previousSecret = process.env.JWT_SECRET;
  const testSecret = 'local-activity-stats-test-signing-key';

  beforeAll(async () => {
    process.env.JWT_SECRET = testSecret;
    const module = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: {} },
        { provide: ActivitiesService, useValue: { getUserStats } },
        // The strategy checks the account is still active; every test user is.
        {
          provide: 'AUTH_DB',
          useValue: () => Promise.resolve([{ '?column?': 1 }]),
        },
        JwtStrategy,
      ],
    }).compile();

    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => getUserStats.mockReset());

  it('requires JWT authentication', async () => {
    await request(app.getHttpServer() as Server)
      .get('/users/me/activities/stats')
      .expect(401);
    expect(getUserStats).not.toHaveBeenCalled();
  });

  it('returns Cache-Control: no-store and scopes queries to the JWT user', async () => {
    const payload = {
      activity_count: 2,
      gps_activity_count: 1,
      total_distance_km: 15.75,
      total_duration_minutes: 82.5,
      total_elevation_gain_m: 140,
      total_elevation_loss_m: 120,
      longest_distance_km: 10.25,
      longest_duration_minutes: 52.5,
      biggest_total_climb_and_descent_m: 260,
    };
    getUserStats.mockResolvedValue(payload);

    const token = new JwtService({ secret: testSecret }).sign({
      sub: 42,
      role: 'user',
    });

    const response = await request(app.getHttpServer() as Server)
      .get(
        '/users/me/activities/stats?type=run&after=2026-03-01T00:00:00Z&before=2026-03-31T23:59:59Z',
      )
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual(payload);
    expect(getUserStats).toHaveBeenCalledWith(42, {
      type: 'run',
      after: '2026-03-01T00:00:00Z',
      before: '2026-03-31T23:59:59Z',
    });
  });

  it('rejects client-supplied user_id and invalid query parameters with 400', async () => {
    const token = new JwtService({ secret: testSecret }).sign({
      sub: 42,
      role: 'user',
    });

    await request(app.getHttpServer() as Server)
      .get('/users/me/activities/stats?user_id=7')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    await request(app.getHttpServer() as Server)
      .get('/users/me/activities/stats?type=invalid_sport')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    await request(app.getHttpServer() as Server)
      .get('/users/me/activities/stats?after=bad-date')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    await request(app.getHttpServer() as Server)
      .get('/users/me/activities/stats?group_by=month')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    expect(getUserStats).not.toHaveBeenCalled();
  });
});

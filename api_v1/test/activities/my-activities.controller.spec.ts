import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type postgres from 'postgres';
import request from 'supertest';
import { ActivitiesController } from '../../src/activities/activities.controller';
import {
  ActivitiesService,
  ActivityRow,
  PersonalActivitiesPage,
} from '../../src/activities/activities.service';
import { FitImportsService } from '../../src/activities/fit-imports.service';
import { HeatmapsService } from '../../src/activities/heatmaps.service';
import { JwtGuard } from '../../src/auth/jwt.guard';
import { UsersController } from '../../src/users/users.controller';
import { UsersService } from '../../src/users/users.service';

interface MockDbRow extends ActivityRow {
  cursor_started_at: string;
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

function parseIsoMicros(iso: string): bigint {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      iso,
    );
  if (!match) {
    return BigInt(Date.parse(iso)) * 1000n;
  }
  const baseMs = BigInt(Date.parse(`${match[1]}${match[3]}`));
  const microsPart = BigInt((match[2] ?? '').padEnd(6, '0'));
  return baseMs * 1000n + microsPart;
}

function createInMemoryActivitiesDb(initialRows: MockDbRow[]) {
  const table = [...initialRows];

  const execute = (text: string, values: unknown[]): unknown[] => {
    if (text.startsWith("SELECT set_config('app.current_user_id'")) {
      return [];
    }

    // findMine query
    if (
      text.includes('AS cursor_started_at FROM activities WHERE user_id = ?')
    ) {
      let idx = 0;
      const userId = values[idx++] as number;
      let filtered = table.filter((r) => r.user_id === userId);

      if (text.includes('AND type = ?')) {
        const type = values[idx++] as string;
        filtered = filtered.filter((r) => r.type === type);
      }
      if (text.includes('AND is_public = ?')) {
        const isPublic = values[idx++] as boolean;
        filtered = filtered.filter((r) => r.is_public === isPublic);
      }
      if (text.includes('AND started_at > ?::timestamptz')) {
        const after = parseIsoMicros(values[idx++] as string);
        filtered = filtered.filter(
          (r) => parseIsoMicros(r.cursor_started_at) > after,
        );
      }
      if (text.includes('AND started_at < ?::timestamptz')) {
        const before = parseIsoMicros(values[idx++] as string);
        filtered = filtered.filter(
          (r) => parseIsoMicros(r.cursor_started_at) < before,
        );
      }
      if (text.includes('AND (started_at, id) < (?::timestamptz, ?)')) {
        const cursorStartedAt = parseIsoMicros(values[idx++] as string);
        const cursorId = values[idx++] as number;
        filtered = filtered.filter((r) => {
          const rowMicros = parseIsoMicros(r.cursor_started_at);
          return (
            rowMicros < cursorStartedAt ||
            (rowMicros === cursorStartedAt && r.id < cursorId)
          );
        });
      }

      const limit = values[idx++] as number;
      filtered.sort((a, b) => {
        const aMicros = parseIsoMicros(a.cursor_started_at);
        const bMicros = parseIsoMicros(b.cursor_started_at);
        if (aMicros !== bMicros) return aMicros > bMicros ? -1 : 1;
        return b.id - a.id;
      });
      return filtered.slice(0, limit).map((row) => ({ ...row }));
    }

    // Legacy findAll SELECT
    if (
      text.includes('FROM activities WHERE 1=1') &&
      text.includes('OFFSET ?')
    ) {
      let idx = 0;
      let filtered = [...table];
      if (text.includes('AND type = ?')) {
        const type = values[idx++] as string;
        filtered = filtered.filter((r) => r.type === type);
      }
      if (text.includes('AND is_public = ?')) {
        const isPublic = values[idx++] as boolean;
        filtered = filtered.filter((r) => r.is_public === isPublic);
      }
      const limit = values[idx++] as number;
      const offset = values[idx++] as number;
      return filtered.slice(offset, offset + limit).map((row) => {
        const copy: Partial<MockDbRow> = { ...row };
        delete copy.cursor_started_at;
        return copy;
      });
    }

    // Legacy findAll COUNT
    if (text.startsWith('SELECT count(*)::int FROM activities WHERE 1=1')) {
      let idx = 0;
      let filtered = [...table];
      if (text.includes('AND type = ?')) {
        const type = values[idx++] as string;
        filtered = filtered.filter((r) => r.type === type);
      }
      if (text.includes('AND is_public = ?')) {
        const isPublic = values[idx++] as boolean;
        filtered = filtered.filter((r) => r.is_public === isPublic);
      }
      return [{ count: filtered.length }];
    }

    throw new Error(`Unexpected SQL in test mock: ${text}`);
  };

  const sqlTag = (
    strings: TemplateStringsArray,
    ...rawValues: unknown[]
  ): SqlFragment => {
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
        return Promise.resolve(execute(normalizedText, values)).then(
          onFulfilled,
          onRejected,
        );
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
    table,
  };
}

function makeActivity(
  id: number,
  userId: number,
  startedAt: string,
  overrides: Partial<ActivityRow> = {},
): MockDbRow {
  return {
    id,
    title: `Activity ${id}`,
    body: null,
    type: 'run',
    user_id: userId,
    event_id: null,
    is_public: false,
    started_at: startedAt,
    cursor_started_at: startedAt,
    created_at: startedAt,
    updated_at: null,
    duration: '30',
    distance_km: '5.5',
    elevation_gain_m: 100,
    elevation_loss_m: 90,
    waypoint_count: 10,
    source: 'live',
    ...overrides,
  };
}

describe('GET /users/me/activities (controller integration)', () => {
  let app: INestApplication;
  let table: MockDbRow[];

  beforeEach(async () => {
    const db = createInMemoryActivitiesDb([
      makeActivity(1, 10, '2026-03-01T08:00:00.000000Z', {
        type: 'run',
        is_public: false,
      }),
      makeActivity(2, 10, '2026-03-02T08:00:00.000000Z', {
        type: 'cycle',
        is_public: true,
      }),
      makeActivity(3, 10, '2026-03-02T08:00:00.000000Z', {
        type: 'run',
        is_public: true,
      }),
      makeActivity(4, 10, '2026-03-03T08:00:00.123456Z', {
        type: 'run',
        is_public: false,
      }),
      makeActivity(5, 20, '2026-03-04T08:00:00.000000Z', {
        title: 'Bob Public Run',
        type: 'run',
        is_public: true,
      }),
    ]);
    table = db.table;

    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController, ActivitiesController],
      providers: [
        ActivitiesService,
        { provide: 'API_DB', useValue: db.apiDb },
        { provide: 'ADMIN_DB', useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: HeatmapsService, useValue: {} },
        { provide: FitImportsService, useValue: {} },
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{
            headers: Record<string, string | undefined>;
            user?: { id: number; role: string };
          }>();
          const auth = req.headers.authorization;
          if (auth === 'Bearer alice') {
            req.user = { id: 10, role: 'user' };
            return true;
          }
          if (auth === 'Bearer bob') {
            req.user = { id: 20, role: 'user' };
            return true;
          }
          throw new UnauthorizedException();
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const httpServer = () => app.getHttpServer() as Parameters<typeof request>[0];

  it('returns 401 without authentication', async () => {
    await request(httpServer()).get('/users/me/activities').expect(401);
  });

  it('returns only the signed-in user activities (private and public) with Cache-Control: no-store', async () => {
    const res = await request(httpServer())
      .get('/users/me/activities')
      .set('Authorization', 'Bearer alice')
      .expect(200);

    const body = res.body as PersonalActivitiesPage;
    expect(res.headers['cache-control']).toBe('no-store');
    expect(body.data.map((a) => a.id)).toEqual([4, 3, 2, 1]);
    expect(body.data.every((a) => a.user_id === 10)).toBe(true);
    expect(body.data[0]).not.toHaveProperty('cursor_started_at');
    expect(body.meta).toEqual({
      limit: 20,
      has_more: false,
      next_cursor: null,
    });
  });

  it('paginates stably with next_cursor even when a new activity is inserted between pages', async () => {
    const page1Res = await request(httpServer())
      .get('/users/me/activities?limit=2')
      .set('Authorization', 'Bearer alice')
      .expect(200);

    const page1 = page1Res.body as PersonalActivitiesPage;
    expect(page1.data.map((a) => a.id)).toEqual([4, 3]);
    expect(page1.meta.has_more).toBe(true);
    expect(typeof page1.meta.next_cursor).toBe('string');

    // Insert a brand-new activity newer than page 1 before fetching page 2.
    table.push(
      makeActivity(99, 10, '2026-03-05T08:00:00.000000Z', {
        title: 'Inserted Between Pages',
        is_public: true,
      }),
    );

    const page2Res = await request(httpServer())
      .get(
        `/users/me/activities?limit=2&cursor=${encodeURIComponent(page1.meta.next_cursor!)}`,
      )
      .set('Authorization', 'Bearer alice')
      .expect(200);

    const page2 = page2Res.body as PersonalActivitiesPage;
    expect(page2.data.map((a) => a.id)).toEqual([2, 1]);
    expect(page2.meta).toEqual({
      limit: 2,
      has_more: false,
      next_cursor: null,
    });
  });

  it('combines type, public, after, and before filters cleanly', async () => {
    const res = await request(httpServer())
      .get(
        '/users/me/activities?type=run&public=true&after=2026-03-01T12:00:00Z&before=2026-03-03T00:00:00Z',
      )
      .set('Authorization', 'Bearer alice')
      .expect(200);

    const body = res.body as PersonalActivitiesPage;
    expect(body.data.map((a) => a.id)).toEqual([3]);
    expect(body.meta).toEqual({
      limit: 20,
      has_more: false,
      next_cursor: null,
    });
  });

  it('rejects invalid query parameters with HTTP 400', async () => {
    const badQueries = [
      '?limit=0',
      '?limit=101',
      '?type=bike',
      '?after=not-a-date',
      '?before=2026-02-30T00:00:00Z',
      '?public=yes',
      '?cursor=malformed',
      '?offset=0',
    ];

    for (const query of badQueries) {
      await request(httpServer())
        .get(`/users/me/activities${query}`)
        .set('Authorization', 'Bearer alice')
        .expect(400);
    }
  });

  it('keeps legacy GET /activities working for older clients', async () => {
    const res = await request(httpServer())
      .get('/activities?limit=2&offset=0&public=true')
      .set('Authorization', 'Bearer alice')
      .expect(200);

    const body = res.body as {
      data: unknown[];
      meta: { total: number; limit: number; offset: number; has_more: boolean };
    };
    expect(body.data).toHaveLength(2);
    expect(body.meta).toMatchObject({
      total: 3,
      limit: 2,
      offset: 0,
      has_more: true,
    });
  });
});

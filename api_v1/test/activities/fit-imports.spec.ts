import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ConfigService } from '@nestjs/config';
import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { FitImportsService } from '../../src/activities/fit-imports.service';
import { ActivitiesController } from '../../src/activities/activities.controller';
import { ActivitiesService } from '../../src/activities/activities.service';
import { HeatmapsService } from '../../src/activities/heatmaps.service';
import { JwtStrategy } from '../../src/auth/jwt.strategy';

const point = {
  latitude: 46.5,
  longitude: 6.5,
  recorded_at: '2026-11-12T12:00:00Z',
};
const file = {
  originalname: 'route.fit',
  buffer: Buffer.from('parser-fixture'),
} as Express.Multer.File;
const fileFingerprint = createHash('sha256').update(file.buffer).digest('hex');
const activity = {
  id: 9,
  user_id: 42,
  title: 'Imported FIT activity',
  body: null,
  type: 'other',
  event_id: null,
  is_public: false,
  started_at: '2026-11-12T12:00:00.000Z',
  created_at: '2026-11-12T12:05:00.000Z',
  updated_at: null,
  duration: 0.083,
  distance_km: 0.008,
  elevation_gain_m: null,
  elevation_loss_m: null,
  waypoint_count: 2,
  source: 'fit_import' as const,
};

describe('FIT imports service', () => {
  let service: FitImportsService;
  let queries: { text: string; values: unknown[] }[];
  let batches: {
    activity_id: number;
    sequence_order: number;
    recorded_at: Date;
  }[][];
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    queries = [];
    batches = [];
    const sql = (
      first: TemplateStringsArray | object[],
      ...values: unknown[]
    ) => {
      if (!('raw' in first)) {
        batches.push(first as (typeof batches)[number]);
        return first;
      }
      const text = first.join('?');
      queries.push({ text, values });
      return Promise.resolve(
        text.includes('INSERT INTO activities') ? [activity] : [],
      );
    };
    const db = {
      begin: (fn: (query: typeof sql) => unknown) => fn(sql),
    } as unknown as postgres.Sql;
    service = new FitImportsService(
      db,
      new ConfigService({ HEATMAP_URL: 'http://heatmap:3041' }),
    );
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          waypoints: [
            point,
            {
              ...point,
              longitude: 6.5001,
              recorded_at: '2026-11-12T12:00:05Z',
            },
          ],
        }),
      ),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  it('creates a private owned activity with precomputed summary metrics and GPS-only waypoints in one transaction', async () => {
    await expect(service.importActivity(42, file)).resolves.toEqual(activity);
    expect(queries[0].values).toEqual(['42']);
    expect(queries[1].text).toContain("'other'");
    expect(queries[1].text).toContain("'fit_import'");
    expect(queries[1].text).toContain('false');
    expect(queries[1].text).toContain(
      'ON CONFLICT (user_id, fit_fingerprint) WHERE fit_fingerprint IS NOT NULL DO NOTHING',
    );
    expect(queries[1].values).toEqual([
      42,
      new Date('2026-11-12T12:00:00Z'),
      2,
      0.083,
      0.008,
      null,
      null,
      fileFingerprint,
    ]);
    expect(batches[0][0]).toMatchObject({ activity_id: 9, sequence_order: 1 });
    expect(Object.keys(batches[0][0]).sort()).toEqual([
      'activity_id',
      'latitude',
      'longitude',
      'recorded_at',
      'sequence_order',
    ]);
    const [, options] = fetchMock.mock.calls[0];
    expect(options?.body).toBeInstanceOf(FormData);
    expect(options?.headers).toBeUndefined();
    expect((options?.body as FormData).get('file')).not.toBeNull();
  });
  it('sets started_at from the earliest past waypoint and computes elevation metrics when altitude_m is present', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          waypoints: [
            {
              latitude: 46.5291,
              longitude: 6.5668,
              altitude_m: 440,
              recorded_at: '2025-06-15T06:30:00Z',
            },
            {
              latitude: 46.5191,
              longitude: 6.5668,
              altitude_m: 400,
              recorded_at: '2025-06-15T06:00:00Z',
            },
            {
              latitude: 46.5391,
              longitude: 6.5668,
              altitude_m: 425,
              recorded_at: '2025-06-15T07:00:00Z',
            },
          ],
        }),
      ),
    );
    await service.importActivity(42, file);
    expect(queries[1].values).toEqual([
      42,
      new Date('2025-06-15T06:00:00Z'),
      3,
      60,
      2.224,
      40,
      15,
      fileFingerprint,
    ]);
    expect(Object.keys(batches[0][0]).sort()).toEqual([
      'activity_id',
      'altitude_m',
      'latitude',
      'longitude',
      'recorded_at',
      'sequence_order',
    ]);
  });
  it('rejects a duplicate FIT file for the same user with 409 and existing activity_id without inserting waypoints', async () => {
    const storedByUserAndFingerprint = new Map<string, number>();
    let nextId = 9;
    const dedupBatches: object[][] = [];
    const dedupSql = (
      first: TemplateStringsArray | object[],
      ...values: unknown[]
    ) => {
      if (!('raw' in first)) {
        dedupBatches.push(first);
        return first;
      }
      const text = first.join('?');
      if (text.includes('INSERT INTO activities')) {
        const userId = values[0] as number;
        const fingerprint = values[7] as string;
        const key = `${userId}:${fingerprint}`;
        if (storedByUserAndFingerprint.has(key)) {
          return Promise.resolve([]);
        }
        const id = nextId++;
        storedByUserAndFingerprint.set(key, id);
        return Promise.resolve([{ ...activity, id, user_id: userId }]);
      }
      if (text.includes('SELECT id') && text.includes('fit_fingerprint')) {
        const key = `${values[0] as number}:${values[1] as string}`;
        const existingId = storedByUserAndFingerprint.get(key);
        return Promise.resolve(
          existingId !== undefined ? [{ id: existingId }] : [],
        );
      }
      return Promise.resolve([]);
    };
    const dedupService = new FitImportsService(
      {
        begin: (fn: (query: typeof dedupSql) => unknown) => fn(dedupSql),
      } as unknown as postgres.Sql,
      new ConfigService({ HEATMAP_URL: 'http://heatmap:3041' }),
    );
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            waypoints: [
              point,
              {
                ...point,
                longitude: 6.5001,
                recorded_at: '2026-11-12T12:00:05Z',
              },
            ],
          }),
        ),
      ),
    );

    const created = await dedupService.importActivity(42, file);
    expect(created.id).toBe(9);
    expect(dedupBatches).toHaveLength(1);

    await expect(dedupService.importActivity(42, file)).rejects.toMatchObject({
      status: 409,
      response: {
        statusCode: 409,
        error: 'Conflict',
        message: 'FIT file has already been imported',
        activity_id: 9,
      },
    });
    expect(dedupBatches).toHaveLength(1);
    expect(storedByUserAndFingerprint.size).toBe(1);
  });
  it('allows two different users to import identical FIT files without conflicting', async () => {
    const storedByUserAndFingerprint = new Map<string, number>();
    let nextId = 9;
    const crossUserBatches: { activity_id: number }[][] = [];
    const crossUserSql = (
      first: TemplateStringsArray | object[],
      ...values: unknown[]
    ) => {
      if (!('raw' in first)) {
        crossUserBatches.push(first as { activity_id: number }[]);
        return first;
      }
      const text = first.join('?');
      if (text.includes('INSERT INTO activities')) {
        const userId = values[0] as number;
        const fingerprint = values[7] as string;
        const key = `${userId}:${fingerprint}`;
        if (storedByUserAndFingerprint.has(key)) {
          return Promise.resolve([]);
        }
        const id = nextId++;
        storedByUserAndFingerprint.set(key, id);
        return Promise.resolve([{ ...activity, id, user_id: userId }]);
      }
      return Promise.resolve([]);
    };
    const crossUserService = new FitImportsService(
      {
        begin: (fn: (query: typeof crossUserSql) => unknown) =>
          fn(crossUserSql),
      } as unknown as postgres.Sql,
      new ConfigService({ HEATMAP_URL: 'http://heatmap:3041' }),
    );
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            waypoints: [
              point,
              {
                ...point,
                longitude: 6.5001,
                recorded_at: '2026-11-12T12:00:05Z',
              },
            ],
          }),
        ),
      ),
    );

    const first = await crossUserService.importActivity(42, file);
    const second = await crossUserService.importActivity(99, file);
    expect(first.id).toBe(9);
    expect(first.user_id).toBe(42);
    expect(second.id).toBe(10);
    expect(second.user_id).toBe(99);
    expect(crossUserBatches).toHaveLength(2);
    expect(crossUserBatches[0][0].activity_id).toBe(9);
    expect(crossUserBatches[1][0].activity_id).toBe(10);
  });
  it('batches large imports below PostgreSQL parameter limits', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          waypoints: Array.from({ length: 1001 }, () => point),
        }),
      ),
    );
    await service.importActivity(42, file);
    expect(batches.map((batch) => batch.length)).toEqual([1000, 1]);
    expect(batches[1][0].sequence_order).toBe(1001);
  });
  it('does not write invalid files, coordinates or decoder responses', async () => {
    for (const value of [
      undefined,
      { ...file, buffer: Buffer.alloc(0) },
      { ...file, originalname: 'route.txt' },
    ]) {
      await expect(service.importActivity(42, value)).rejects.toMatchObject({
        status: 400,
      });
    }
    for (const value of [
      {},
      { waypoints: [point] },
      { waypoints: [point, { ...point, latitude: 89 }] },
      { waypoints: [point, { ...point, altitude_m: 'invalid' }] },
      { waypoints: [point, { ...point, altitude_m: 100000 }] },
      { waypoints: [point, { ...point, altitude_m: -100000 }] },
      { waypoints: [point, { ...point, altitude_m: 99999.999 }] },
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(value)));
      await expect(service.importActivity(42, file)).rejects.toMatchObject({
        status: 503,
      });
    }
    expect(queries).toEqual([]);
  });
  it('maps parse failures and outages without writing or exposing server text', async () => {
    for (const status of [413, 422, 503]) {
      fetchMock.mockResolvedValueOnce(
        new Response('sensitive decoder diagnostic', { status }),
      );
      await expect(service.importActivity(42, file)).rejects.toMatchObject({
        status,
      });
    }
    expect(queries).toEqual([]);
  });
  it('rejects oversized files and decoded point counts', async () => {
    await expect(
      service.importActivity(42, {
        ...file,
        buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
      }),
    ).rejects.toMatchObject({ status: 413 });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          waypoints: Array.from({ length: 100001 }, () => point),
        }),
      ),
    );
    await expect(service.importActivity(42, file)).rejects.toMatchObject({
      status: 413,
    });
    fetchMock.mockResolvedValueOnce(
      new Response('{}', {
        headers: { 'content-length': String(16 * 1024 * 1024 + 1) },
      }),
    );
    await expect(service.importActivity(42, file)).rejects.toMatchObject({
      status: 413,
    });
    const oversizedChunk = new Uint8Array(1024 * 1024);
    let sentChunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sentChunks < 17) {
          sentChunks++;
          controller.enqueue(oversizedChunk);
        } else {
          controller.close();
        }
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(oversizedStream));
    await expect(service.importActivity(42, file)).rejects.toMatchObject({
      status: 413,
    });
    expect(queries).toEqual([]);
  });
  it('exports all and only the authenticated owner activities including summary columns and waypoint altitude_m', async () => {
    await service.exportActivities(42);
    expect(queries[0].values).toEqual(['42']);
    expect(queries[1].text).toContain('WHERE a.user_id = ?');
    expect(queries[1].values).toEqual([42]);
    expect(queries[1].text).toContain('a.started_at');
    expect(queries[1].text).toContain('a.elevation_gain_m');
    expect(queries[1].text).toContain('a.elevation_loss_m');
    expect(queries[1].text).toContain('a.waypoint_count');
    expect(queries[1].text).toContain('a.source');
    expect(queries[1].text).toContain("'altitude_m', w.altitude_m");
    expect(queries[1].text).toContain('ORDER BY a.started_at DESC, a.id DESC');
    expect(queries[1].text).toContain('AS waypoints');
    expect(queries[1].text).not.toContain('LIMIT');
  });
});

describe('FIT import HTTP authentication and upload limits', () => {
  let app: INestApplication;
  const importActivity = jest.fn<
    Promise<typeof activity>,
    [number, Express.Multer.File?]
  >();
  const exportActivities = jest.fn();
  const deleteWaypoints = jest.fn();
  const previousSecret = process.env.JWT_SECRET;
  const secret = 'local-fit-import-test-key';
  let token: string;
  beforeAll(async () => {
    process.env.JWT_SECRET = secret;
    token = new JwtService({ secret }).sign({ sub: 42 });
    const module = await Test.createTestingModule({
      controllers: [ActivitiesController],
      providers: [
        { provide: ActivitiesService, useValue: { deleteWaypoints } },
        { provide: HeatmapsService, useValue: {} },
        {
          provide: FitImportsService,
          useValue: { importActivity, exportActivities },
        },
        // The strategy checks the account is still active; every test user is.
        {
          provide: 'AUTH_DB',
          useValue: () => Promise.resolve([{ '?column?': 1 }]),
        },
        JwtStrategy,
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    importActivity.mockReset();
    exportActivities.mockReset();
    deleteWaypoints.mockReset();
  });
  afterAll(async () => {
    await app.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  it('requires a JWT before accepting file uploads, exports or waypoint erasure', async () => {
    await request(app.getHttpServer() as Server)
      .post('/activities/import-fit')
      .attach('file', file.buffer, 'route.fit')
      .expect(401);
    await request(app.getHttpServer() as Server)
      .get('/activities/export')
      .expect(401);
    await request(app.getHttpServer() as Server)
      .delete('/activities/9/waypoints')
      .expect(401);
    expect(importActivity).not.toHaveBeenCalled();
    expect(exportActivities).not.toHaveBeenCalled();
    expect(deleteWaypoints).not.toHaveBeenCalled();
  });
  it('assigns owner from JWT and does not cache the response', async () => {
    importActivity.mockResolvedValue(activity);
    const response = await request(app.getHttpServer() as Server)
      .post('/activities/import-fit')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', file.buffer, 'route.fit')
      .expect(201);
    expect(importActivity.mock.calls[0][0]).toBe(42);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body as { is_public: boolean }).toMatchObject({
      is_public: false,
    });
  });
  it('returns 409 with existing activity_id when importing a duplicate FIT file', async () => {
    importActivity.mockRejectedValue(
      new ConflictException({
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'FIT file has already been imported',
        activity_id: 9,
      }),
    );
    const response = await request(app.getHttpServer() as Server)
      .post('/activities/import-fit')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', file.buffer, 'route.fit')
      .expect(409);
    expect(response.body).toEqual({
      statusCode: 409,
      error: 'Conflict',
      message: 'FIT file has already been imported',
      activity_id: 9,
    });
  });
  it('erases waypoints via DELETE /activities/:id/waypoints and returns 403/404 for non-owners', async () => {
    deleteWaypoints.mockResolvedValueOnce({
      message: 'Activity waypoints deleted',
      activity_id: 9,
      deleted: 12,
      waypoint_count: 0,
    });
    const okRes = await request(app.getHttpServer() as Server)
      .delete('/activities/9/waypoints')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(deleteWaypoints).toHaveBeenCalledWith(42, 9);
    expect(okRes.body).toEqual({
      message: 'Activity waypoints deleted',
      activity_id: 9,
      deleted: 12,
      waypoint_count: 0,
    });

    deleteWaypoints.mockRejectedValueOnce(
      new ForbiddenException(
        'You can only delete waypoints from your own activities',
      ),
    );
    await request(app.getHttpServer() as Server)
      .delete('/activities/15/waypoints')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    deleteWaypoints.mockRejectedValueOnce(
      new NotFoundException('Activity #99 not found or access denied'),
    );
    await request(app.getHttpServer() as Server)
      .delete('/activities/99/waypoints')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });
  it('rejects oversized multipart uploads and client-supplied owner fields', async () => {
    await request(app.getHttpServer() as Server)
      .post('/activities/import-fit')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), 'route.fit')
      .expect(413);
    await request(app.getHttpServer() as Server)
      .post('/activities/import-fit')
      .set('Authorization', `Bearer ${token}`)
      .field('user_id', '7')
      .attach('file', file.buffer, 'route.fit')
      .expect(400);
    expect(importActivity).not.toHaveBeenCalled();
  });
});

describe('fit_fingerprint schema and migration', () => {
  const repoRoot = join(__dirname, '..', '..', '..');
  const schemaSql = readFileSync(
    join(repoRoot, 'initdb', '02_schema.sql'),
    'utf8',
  );
  const migrationSql = readFileSync(
    join(repoRoot, 'migrations', '004_activity_fit_fingerprint.sql'),
    'utf8',
  );

  for (const [label, sql] of [
    ['initdb/02_schema.sql', schemaSql],
    ['migrations/004_activity_fit_fingerprint.sql', migrationSql],
  ] as const) {
    describe(label, () => {
      it('adds nullable fit_fingerprint VARCHAR(64) on activities', () => {
        expect(sql).toMatch(/fit_fingerprint\s+VARCHAR\(64\)/);
      });

      it('creates a per-user partial unique index on (user_id, fit_fingerprint)', () => {
        expect(sql).toMatch(
          /CREATE UNIQUE INDEX(?: IF NOT EXISTS)? idx_activities_user_fit_fingerprint\s+ON activities \(user_id, fit_fingerprint\)\s+WHERE fit_fingerprint IS NOT NULL;/,
        );
      });
    });
  }

  it('keeps migration 004 idempotent', () => {
    expect(migrationSql).toMatch(
      /ADD COLUMN IF NOT EXISTS fit_fingerprint VARCHAR\(64\);/,
    );
    expect(migrationSql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_user_fit_fingerprint/,
    );
  });
});

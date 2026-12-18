import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { encodeActivityCursor } from '../../src/activities/activity-cursor';
import {
  CreateActivityDto,
  MAX_ACTIVITY_DISTANCE_KM,
  MAX_ACTIVITY_DURATION_MINUTES,
} from '../../src/activities/dto/create-activities.dto';
import { CreateWaypointsDto } from '../../src/activities/dto/create-waypoint.dto';
import { QueryActivitiesDto } from '../../src/activities/dto/query-activities.dto';
import { UpdateActivityDto } from '../../src/activities/dto/update-activity.dto';
import { CreateEventDto } from '../../src/events/dto/create-event.dto';
import { UpdateEventDto } from '../../src/events/dto/update-event.dto';
import { UpdatePreferencesDto } from '../../src/users/dto/update-preference.dto';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(
  metatype: ArgumentMetadata['metatype'],
  value: unknown,
  type: ArgumentMetadata['type'] = 'body',
) {
  return pipe.transform(value, { type, metatype });
}

describe('activity DTOs duration, distance_km and cycle type', () => {
  it('accepts optional duration and distance_km on create', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Lakeside Ride',
        type: 'cycle',
        duration: 42.5,
        distance_km: 15.25,
        is_public: false,
      }),
    ).resolves.toMatchObject({
      title: 'Lakeside Ride',
      type: 'cycle',
      duration: 42.5,
      distance_km: 15.25,
      is_public: false,
    });
  });

  it('accepts zero duration and zero distance_km on create', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Quick Session',
        type: 'run',
        duration: 0,
        distance_km: 0,
      }),
    ).resolves.toMatchObject({
      duration: 0,
      distance_km: 0,
    });
  });

  it('accepts create requests without duration or distance_km', async () => {
    const result = (await validate(CreateActivityDto, {
      title: 'Morning Walk',
      type: 'walk',
    })) as CreateActivityDto;

    expect(result.title).toBe('Morning Walk');
    expect(result.type).toBe('walk');
    expect(result.duration).toBeUndefined();
    expect(result.distance_km).toBeUndefined();
  });

  it('rejects negative or non-numeric duration and distance_km on create', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Bad Duration',
        type: 'run',
        duration: -5,
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'Bad Distance',
        type: 'run',
        distance_km: -1.2,
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'String Duration',
        type: 'run',
        duration: '45m',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('enforces upper bounds on duration and distance_km on create', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Max Valid',
        type: 'cycle',
        duration: MAX_ACTIVITY_DURATION_MINUTES,
        distance_km: MAX_ACTIVITY_DISTANCE_KM,
      }),
    ).resolves.toMatchObject({
      duration: MAX_ACTIVITY_DURATION_MINUTES,
      distance_km: MAX_ACTIVITY_DISTANCE_KM,
    });

    await expect(
      validate(CreateActivityDto, {
        title: 'Overflow Duration',
        type: 'run',
        duration: MAX_ACTIVITY_DURATION_MINUTES + 1,
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'Overflow Distance',
        type: 'cycle',
        distance_km: MAX_ACTIVITY_DISTANCE_KM + 0.001,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('accepts optional started_at and source on create and rejects invalid values', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Live Trail Run',
        type: 'run',
        started_at: '2026-03-10T07:30:00Z',
        source: 'live',
      }),
    ).resolves.toMatchObject({
      title: 'Live Trail Run',
      type: 'run',
      started_at: '2026-03-10T07:30:00Z',
      source: 'live',
    });

    await expect(
      validate(CreateActivityDto, {
        title: 'Bad Date',
        type: 'run',
        started_at: 'not-a-date',
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'Impossible Calendar Date',
        type: 'run',
        started_at: '2026-02-30T10:00:00Z',
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'Bad Source',
        type: 'run',
        source: 'strava',
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateWaypointsDto, {
        waypoints: [
          {
            latitude: 46.5191,
            longitude: 6.5668,
            altitude_m: 100000,
            recorded_at: '2026-03-10T07:30:00Z',
            sequence_order: 1,
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects legacy bike type and unknown fields on create', async () => {
    await expect(
      validate(CreateActivityDto, {
        title: 'Old Bike Type',
        type: 'bike',
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(CreateActivityDto, {
        title: 'Extra Field',
        type: 'cycle',
        distance_m: 5000,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('accepts partial updates with duration, distance_km and cycle on update', async () => {
    await expect(
      validate(UpdateActivityDto, {
        duration: 30,
        distance_km: 6.4,
      }),
    ).resolves.toMatchObject({
      duration: 30,
      distance_km: 6.4,
    });

    await expect(
      validate(UpdateActivityDto, {
        title: 'Updated Ride',
        type: 'cycle',
        is_public: true,
      }),
    ).resolves.toMatchObject({
      title: 'Updated Ride',
      type: 'cycle',
      is_public: true,
    });
  });

  it('rejects invalid fields on update', async () => {
    await expect(
      validate(UpdateActivityDto, { title: '' }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(UpdateActivityDto, { type: 'bike' }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(UpdateActivityDto, { duration: -1 }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(UpdateActivityDto, { distance_km: -0.1 }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(UpdateActivityDto, {
        duration: MAX_ACTIVITY_DURATION_MINUTES + 1,
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      validate(UpdateActivityDto, {
        distance_km: MAX_ACTIVITY_DISTANCE_KM + 1,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('aligns cycle enum across event and preference DTOs', async () => {
    await expect(
      validate(CreateEventDto, {
        title: 'Campus Cycle',
        type: 'cycle',
        start_time: '2026-05-01T09:00:00Z',
      }),
    ).resolves.toMatchObject({ type: 'cycle' });

    await expect(
      validate(UpdateEventDto, { type: 'cycle' }),
    ).resolves.toMatchObject({ type: 'cycle' });

    await expect(
      validate(UpdatePreferencesDto, { preferred_sports: ['run', 'cycle'] }),
    ).resolves.toMatchObject({ preferred_sports: ['run', 'cycle'] });

    await expect(
      validate(UpdatePreferencesDto, { preferred_sports: ['bike'] }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('QueryActivitiesDto', () => {
  const validCursor = encodeActivityCursor({
    startedAt: '2026-11-26T08:00:00.123456Z',
    id: 42,
  });

  it('defaults limit to 20 and leaves optional filters undefined when empty', async () => {
    const result = (await validate(
      QueryActivitiesDto,
      {},
      'query',
    )) as QueryActivitiesDto;

    expect(result.limit).toBe(20);
    expect(result.cursor).toBeUndefined();
    expect(result.type).toBeUndefined();
    expect(result.after).toBeUndefined();
    expect(result.before).toBeUndefined();
    expect(result.public).toBeUndefined();
  });

  it('accepts valid combined query filters and coerces limit and public', async () => {
    await expect(
      validate(
        QueryActivitiesDto,
        {
          limit: '50',
          cursor: validCursor,
          type: 'cycle',
          after: '2026-01-01T00:00:00Z',
          before: '2026-12-31T23:59:59.999Z',
          public: 'false',
        },
        'query',
      ),
    ).resolves.toMatchObject({
      limit: 50,
      cursor: validCursor,
      type: 'cycle',
      after: '2026-01-01T00:00:00Z',
      before: '2026-12-31T23:59:59.999Z',
      public: false,
    });

    await expect(
      validate(QueryActivitiesDto, { limit: '1', public: 'true' }, 'query'),
    ).resolves.toMatchObject({ limit: 1, public: true });

    await expect(
      validate(QueryActivitiesDto, { limit: '100' }, 'query'),
    ).resolves.toMatchObject({ limit: 100 });
  });

  it('rejects invalid limit, cursor, type, after, before, public, and unknown params with 400', async () => {
    const invalidQueries: Record<string, unknown>[] = [
      { limit: '0' },
      { limit: '-5' },
      { limit: '101' },
      { limit: '10.5' },
      { limit: 'abc' },
      { limit: '' },
      { cursor: '' },
      { cursor: 'not-a-cursor' },
      { cursor: '42' },
      {
        cursor: Buffer.from(
          JSON.stringify({ started_at: '2026-02-30T00:00:00Z', id: 1 }),
          'utf8',
        ).toString('base64url'),
      },
      { type: 'bike' },
      { type: '' },
      { after: 'not-a-date' },
      { after: '2026-02-30T10:00:00Z' },
      { after: '' },
      { before: 'not-a-date' },
      { before: '2026-04-31T10:00:00Z' },
      { before: '' },
      { public: 'yes' },
      { public: '1' },
      { public: '0' },
      { public: 'TRUE' },
      { public: '' },
      { offset: '0' },
      { unknown: 'value' },
    ];

    for (const query of invalidQueries) {
      await expect(
        validate(QueryActivitiesDto, query, 'query'),
      ).rejects.toMatchObject({ status: 400 });
    }
  });
});

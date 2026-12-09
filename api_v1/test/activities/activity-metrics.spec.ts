import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MAX_PG_INT32,
  computeWaypointSummaryMetrics,
  formatActivityRow,
} from '../../src/activities/activity-metrics';
import {
  MAX_ACTIVITY_DISTANCE_KM,
  MAX_ACTIVITY_DURATION_MINUTES,
} from '../../src/activities/dto/create-activities.dto';

describe('computeWaypointSummaryMetrics', () => {
  it('returns zero count and null metrics for an empty route', () => {
    expect(computeWaypointSummaryMetrics([])).toEqual({
      waypoint_count: 0,
      started_at: null,
      duration_minutes: null,
      distance_km: null,
      elevation_gain_m: null,
      elevation_loss_m: null,
    });
  });

  it('returns started_at and count 1 with null span metrics for a single waypoint', () => {
    const metrics = computeWaypointSummaryMetrics([
      {
        latitude: 46.5191,
        longitude: 6.5668,
        altitude_m: 400,
        recorded_at: '2026-03-10T07:30:00Z',
        sequence_order: 1,
      },
    ]);

    expect(metrics).toEqual({
      waypoint_count: 1,
      started_at: new Date('2026-03-10T07:30:00Z'),
      duration_minutes: null,
      distance_km: null,
      elevation_gain_m: null,
      elevation_loss_m: null,
    });
  });

  it('computes started_at, duration, Haversine distance and elevation gain/loss in sequence order', () => {
    // Deliberately pass out of order to verify sorting by sequence_order.
    const metrics = computeWaypointSummaryMetrics([
      {
        latitude: '46.5291',
        longitude: '6.5668',
        altitude_m: '412.6',
        recorded_at: '2025-11-12T08:15:00Z',
        sequence_order: 3,
      },
      {
        latitude: '46.5191',
        longitude: '6.5668',
        altitude_m: '400.0',
        recorded_at: '2025-11-12T08:00:00Z',
        sequence_order: 1,
      },
      {
        latitude: '46.5241',
        longitude: '6.5668',
        altitude_m: '420.2',
        recorded_at: '2025-11-12T08:07:30Z',
        sequence_order: 2,
      },
    ]);

    expect(metrics.waypoint_count).toBe(3);
    expect(metrics.started_at).toEqual(new Date('2025-11-12T08:00:00Z'));
    expect(metrics.duration_minutes).toBe(15);
    // 0.01 deg latitude is ~1.112 km
    expect(metrics.distance_km).toBeCloseTo(1.112, 3);
    // +20.2 m ascent, 7.6 m descent
    expect(metrics.elevation_gain_m).toBe(20);
    expect(metrics.elevation_loss_m).toBe(8);
  });

  it('returns null elevation when fewer than two waypoints have altitude_m and skips null gaps', () => {
    const noAltitude = computeWaypointSummaryMetrics([
      {
        latitude: 46.5,
        longitude: 6.5,
        recorded_at: '2026-01-01T10:00:00Z',
      },
      {
        latitude: 46.501,
        longitude: 6.5,
        altitude_m: 380,
        recorded_at: '2026-01-01T10:05:00Z',
      },
    ]);

    expect(noAltitude.elevation_gain_m).toBeNull();
    expect(noAltitude.elevation_loss_m).toBeNull();
    expect(noAltitude.duration_minutes).toBe(5);
    expect(noAltitude.distance_km).toBeGreaterThan(0);

    const sparseAltitude = computeWaypointSummaryMetrics([
      {
        latitude: 46.5,
        longitude: 6.5,
        altitude_m: 380,
        recorded_at: '2026-01-01T10:00:00Z',
        sequence_order: 1,
      },
      {
        latitude: 46.501,
        longitude: 6.5,
        altitude_m: null,
        recorded_at: '2026-01-01T10:02:00Z',
        sequence_order: 2,
      },
      {
        latitude: 46.502,
        longitude: 6.5,
        altitude_m: 395.4,
        recorded_at: '2026-01-01T10:04:00Z',
        sequence_order: 3,
      },
    ]);

    expect(sparseAltitude.elevation_gain_m).toBe(15);
    expect(sparseAltitude.elevation_loss_m).toBe(0);
  });

  it('clamps extreme duration, distance and elevation totals to PostgreSQL bounds', () => {
    const metrics = computeWaypointSummaryMetrics([
      {
        latitude: 0,
        longitude: 0,
        altitude_m: 0,
        recorded_at: '2020-01-01T00:00:00Z',
        sequence_order: 1,
      },
      {
        latitude: 0,
        longitude: 180,
        altitude_m: 3_000_000_000,
        recorded_at: '2025-01-01T00:00:00Z',
        sequence_order: 2,
      },
      {
        latitude: 0,
        longitude: 0,
        altitude_m: 0,
        recorded_at: '2025-01-01T01:00:00Z',
        sequence_order: 3,
      },
    ]);

    expect(metrics.duration_minutes).toBe(MAX_ACTIVITY_DURATION_MINUTES);
    expect(metrics.distance_km).toBeLessThanOrEqual(MAX_ACTIVITY_DISTANCE_KM);
    expect(metrics.elevation_gain_m).toBe(MAX_PG_INT32);
    expect(metrics.elevation_loss_m).toBe(MAX_PG_INT32);
  });

  it('formats numeric activity summary columns consistently', () => {
    const formatted = formatActivityRow({
      id: 1,
      title: 'Trail Run',
      body: null,
      type: 'run',
      user_id: 2,
      event_id: null,
      is_public: false,
      started_at: '2026-03-10T08:00:00Z',
      created_at: '2026-03-10T08:30:00Z',
      updated_at: null,
      duration: '30.5',
      distance_km: '6.250',
      elevation_gain_m: '120',
      elevation_loss_m: '115',
      waypoint_count: '42',
      source: 'live',
    });

    expect(formatted.duration).toBe(30.5);
    expect(formatted.distance_km).toBe(6.25);
    expect(formatted.elevation_gain_m).toBe(120);
    expect(formatted.elevation_loss_m).toBe(115);
    expect(formatted.waypoint_count).toBe(42);
    expect(formatted.source).toBe('live');
  });
});

describe('activities started_at and summary metrics schema and migration', () => {
  const repoRoot = join(__dirname, '..', '..', '..');
  const schemaSql = readFileSync(
    join(repoRoot, 'initdb', '02_schema.sql'),
    'utf8',
  );
  const migrationSql = readFileSync(
    join(
      repoRoot,
      'migrations',
      '003_activity_started_at_and_summary_metrics.sql',
    ),
    'utf8',
  );

  for (const [label, sql] of [
    ['initdb/02_schema.sql', schemaSql],
    [
      'migrations/003_activity_started_at_and_summary_metrics.sql',
      migrationSql,
    ],
  ] as const) {
    describe(label, () => {
      it('defines started_at, elevation, waypoint_count and source columns on activities', () => {
        expect(sql).toMatch(/started_at\s+TIMESTAMPTZ/);
        expect(sql).toMatch(
          /elevation_gain_m\s+INTEGER\s+CHECK\s*\(elevation_gain_m >= 0\)/,
        );
        expect(sql).toMatch(
          /elevation_loss_m\s+INTEGER\s+CHECK\s*\(elevation_loss_m >= 0\)/,
        );
        expect(sql).toMatch(
          /waypoint_count\s+INTEGER\s+NOT NULL DEFAULT 0 CHECK\s*\(waypoint_count >= 0\)/,
        );
        expect(sql).toMatch(
          /source\s+VARCHAR\(16\)\s+NOT NULL DEFAULT 'manual' CHECK\s*\(source IN \('manual', 'live', 'fit_import'\)\)/,
        );
      });

      it('defines composite index on (user_id, started_at DESC, id DESC)', () => {
        expect(sql).toMatch(
          /CREATE INDEX(?: IF NOT EXISTS)? idx_activities_user_started\s+ON activities \(user_id, started_at DESC, id DESC\);/,
        );
      });
    });
  }

  it('keeps migration 003 idempotent and backfills started_at and waypoint_count', () => {
    expect(migrationSql).toContain('BEGIN;');
    expect(migrationSql).toContain('COMMIT;');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS started_at');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS elevation_gain_m');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS elevation_loss_m');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS waypoint_count');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS source');
    expect(migrationSql).toMatch(
      /UPDATE activities\s+SET started_at = created_at AT TIME ZONE 'UTC'\s+WHERE started_at IS NULL;/,
    );
    expect(migrationSql).toMatch(
      /ALTER COLUMN started_at SET DEFAULT NOW\(\),\s+ALTER COLUMN started_at SET NOT NULL;/,
    );
    expect(migrationSql).toMatch(
      /UPDATE activities a\s+SET waypoint_count = w\.cnt[\s\S]*FROM activity_waypoints[\s\S]*GROUP BY activity_id/,
    );
    expect(migrationSql).toContain(
      'CREATE INDEX IF NOT EXISTS idx_activities_user_started',
    );
  });
});

import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import postgres from 'postgres';
import {
  ActivityRow,
  MAX_WAYPOINT_ALTITUDE_M,
  computeWaypointSummaryMetrics,
  formatActivityRow,
} from './activity-metrics';

type GpsPoint = {
  latitude: number;
  longitude: number;
  altitude_m?: number | null;
  recorded_at: string;
};
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_POINTS = 100000;
const MAX_DECODER_RESPONSE_BYTES = 16 * 1024 * 1024;

async function readJsonWithLimit(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel();
      throw new PayloadTooLargeException('FIT activity exceeds import limits');
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new PayloadTooLargeException('FIT activity exceeds import limits');
    }
    return JSON.parse(text) as unknown;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeException(
          'FIT activity exceeds import limits',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function isPoint(value: unknown): value is GpsPoint {
  if (!value || typeof value !== 'object') return false;
  const point = value as Record<string, unknown>;
  return (
    typeof point.latitude === 'number' &&
    Number.isFinite(point.latitude) &&
    Math.abs(point.latitude) < 85 &&
    typeof point.longitude === 'number' &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.longitude) <= 180 &&
    (point.altitude_m === undefined ||
      point.altitude_m === null ||
      (typeof point.altitude_m === 'number' &&
        Number.isFinite(point.altitude_m) &&
        Math.abs(point.altitude_m) <= MAX_WAYPOINT_ALTITUDE_M)) &&
    typeof point.recorded_at === 'string' &&
    /(Z|[+-]\d{2}:\d{2})$/.test(point.recorded_at) &&
    Number.isFinite(Date.parse(point.recorded_at))
  );
}

@Injectable()
export class FitImportsService {
  constructor(
    @Inject('API_DB') private readonly db: postgres.Sql,
    private readonly config: ConfigService,
  ) {}

  async importActivity(userId: number, file?: Express.Multer.File) {
    if (
      !file ||
      !file.originalname.toLowerCase().endsWith('.fit') ||
      !file.buffer.length
    ) {
      throw new BadRequestException('Choose a nonempty FIT file');
    }
    if (file.buffer.length > MAX_BYTES)
      throw new PayloadTooLargeException('FIT file exceeds 10 MiB');
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(file.buffer)]),
      'activity.fit',
    );
    let points: GpsPoint[];
    try {
      const url =
        this.config.get<string>('HEATMAP_URL') ?? 'http://heatmap:3041';
      const response = await fetch(`${url.replace(/\/$/, '')}/fit/parse`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000),
        redirect: 'error',
      });
      if (response.status === 413)
        throw new PayloadTooLargeException(
          'FIT activity exceeds import limits',
        );
      if (response.status === 422)
        throw new UnprocessableEntityException(
          'Invalid FIT file or insufficient supported GPS data',
        );
      if (!response.ok) throw new Error('Decoder unavailable');
      const result = await readJsonWithLimit(
        response,
        MAX_DECODER_RESPONSE_BYTES,
      );
      if (
        !result ||
        typeof result !== 'object' ||
        !('waypoints' in result) ||
        !Array.isArray(result.waypoints) ||
        result.waypoints.length < 2 ||
        !result.waypoints.every(isPoint)
      )
        throw new Error('Invalid decoder response');
      if (result.waypoints.length > MAX_POINTS)
        throw new PayloadTooLargeException('Too many GPS points');
      points = result.waypoints.sort(
        (a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at),
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException(
        'FIT import temporarily unavailable',
      );
    }
    const metrics = computeWaypointSummaryMetrics(points);
    const fitFingerprint = createHash('sha256')
      .update(file.buffer)
      .digest('hex');
    // Parse and validate before starting writes. A failed batch rolls back everything.
    return this.db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
      const [activity] = await sql<ActivityRow[]>`
        INSERT INTO activities (
          user_id,
          title,
          type,
          is_public,
          started_at,
          source,
          waypoint_count,
          duration,
          distance_km,
          elevation_gain_m,
          elevation_loss_m,
          fit_fingerprint
        )
        VALUES (
          ${userId},
          'Imported FIT activity',
          'other',
          false,
          ${metrics.started_at},
          'fit_import',
          ${metrics.waypoint_count},
          ${metrics.duration_minutes}::double precision * INTERVAL '1 minute',
          ${metrics.distance_km},
          ${metrics.elevation_gain_m},
          ${metrics.elevation_loss_m},
          ${fitFingerprint}
        )
        ON CONFLICT (user_id, fit_fingerprint) WHERE fit_fingerprint IS NOT NULL DO NOTHING
        RETURNING
          id,
          title,
          body,
          type,
          user_id,
          event_id,
          is_public,
          started_at,
          created_at,
          updated_at,
          (EXTRACT(EPOCH FROM duration) / 60.0)::double precision AS duration,
          distance_km::double precision AS distance_km,
          elevation_gain_m,
          elevation_loss_m,
          waypoint_count,
          source
      `;
      if (!activity) {
        const [existing] = await sql<{ id: number }[]>`
          SELECT id
          FROM activities
          WHERE user_id = ${userId}
            AND fit_fingerprint = ${fitFingerprint}
          LIMIT 1
        `;
        throw new ConflictException({
          statusCode: HttpStatus.CONFLICT,
          error: 'Conflict',
          message: 'FIT file has already been imported',
          activity_id: existing?.id ?? null,
        });
      }
      // Keep each INSERT below PostgreSQL's bound-parameter limit.
      for (let start = 0; start < points.length; start += 1000) {
        const slice = points.slice(start, start + 1000);
        const hasAltitude = slice.some(
          (point) =>
            point.altitude_m !== undefined && point.altitude_m !== null,
        );
        const batch = slice.map((point, index) => ({
          activity_id: activity.id,
          latitude: point.latitude,
          longitude: point.longitude,
          ...(hasAltitude ? { altitude_m: point.altitude_m ?? null } : {}),
          recorded_at: new Date(point.recorded_at),
          sequence_order: start + index + 1,
        }));
        await sql`INSERT INTO activity_waypoints ${sql(batch)}`;
      }
      return formatActivityRow(activity);
    });
  }

  async exportActivities(userId: number) {
    return this.db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;
      // Export every owned activity and its routes; no other users' public routes.
      return sql`
        SELECT
          a.id,
          a.title,
          a.body,
          a.type,
          a.user_id,
          a.event_id,
          a.is_public,
          a.started_at,
          a.created_at,
          a.updated_at,
          (EXTRACT(EPOCH FROM a.duration) / 60.0)::double precision AS duration,
          a.distance_km::double precision AS distance_km,
          a.elevation_gain_m,
          a.elevation_loss_m,
          a.waypoint_count,
          a.source,
          COALESCE((
            SELECT json_agg(json_build_object(
              'latitude', w.latitude,
              'longitude', w.longitude,
              'altitude_m', w.altitude_m,
              'recorded_at', w.recorded_at AT TIME ZONE 'UTC',
              'sequence_order', w.sequence_order
            ) ORDER BY w.sequence_order)
            FROM activity_waypoints w WHERE w.activity_id = a.id
          ), '[]'::json) AS waypoints
        FROM activities a WHERE a.user_id = ${userId}
        ORDER BY a.started_at DESC, a.id DESC
      `;
    });
  }
}

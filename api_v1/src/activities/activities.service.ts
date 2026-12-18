import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import postgres from 'postgres';
import {
  ActivityResponse,
  ActivityRow,
  ActivityStatsBucket,
  ActivityStatsResponse,
  ActivityStatsRow,
  MetricWaypoint,
  computeWaypointSummaryMetrics,
  formatActivityRow,
  formatActivityStatsRow,
} from './activity-metrics';
import { decodeActivityCursor, encodeActivityCursor } from './activity-cursor';
import { CreateActivityDto } from './dto/create-activities.dto';
import { QueryActivitiesDto } from './dto/query-activities.dto';
import { QueryActivityStatsDto } from './dto/query-activity-stats.dto';
import { UpdateActivityDto } from './dto/update-activity.dto';

export type {
  ActivityResponse,
  ActivityRow,
  ActivityStatsBucket,
  ActivityStatsResponse,
  ActivityStatsRow,
};

interface ActivityCursorRow extends ActivityRow {
  cursor_started_at?: string;
}

export interface PersonalActivitiesPage {
  data: ActivityResponse[];
  meta: {
    limit: number;
    has_more: boolean;
    next_cursor: string | null;
  };
}

@Injectable()
export class ActivitiesService {
  constructor(
    @Inject('API_DB') private readonly api_db: postgres.Sql<{}>,
    @Inject('ADMIN_DB') private readonly admin_db: postgres.Sql<{}>,
  ) {}

  private activityColumns() {
    return this.api_db`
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
  }

  private formatActivity(row: ActivityRow): ActivityResponse {
    return formatActivityRow(row);
  }

  private statsAggregateColumns(sql: postgres.Sql) {
    return sql`
      COUNT(*)::int AS activity_count,
      (COUNT(*) FILTER (WHERE waypoint_count >= 2))::int AS gps_activity_count,
      COALESCE(SUM(distance_km), 0)::double precision AS total_distance_km,
      COALESCE(SUM(EXTRACT(EPOCH FROM duration) / 60.0), 0)::double precision AS total_duration_minutes,
      SUM(elevation_gain_m)::bigint AS total_elevation_gain_m,
      SUM(elevation_loss_m)::bigint AS total_elevation_loss_m,
      (MAX(distance_km) FILTER (WHERE distance_km > 0))::double precision AS longest_distance_km,
      (MAX(EXTRACT(EPOCH FROM duration) / 60.0) FILTER (WHERE duration > INTERVAL '0 seconds'))::double precision AS longest_duration_minutes,
      MAX(
        COALESCE(elevation_gain_m, 0)::bigint + COALESCE(elevation_loss_m, 0)::bigint
      ) FILTER (
        WHERE elevation_gain_m IS NOT NULL OR elevation_loss_m IS NOT NULL
      ) AS biggest_total_climb_and_descent_m
    `;
  }

  async getUserStats(
    userId: number,
    query: QueryActivityStatsDto = {},
  ): Promise<ActivityStatsResponse> {
    const type = query.type;
    const after = query.after ? new Date(query.after) : null;
    const before = query.before ? new Date(query.before) : null;

    return this.api_db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${String(userId)}, true)`;

      // RLS alone also allows public activities from other users: restrict ownership explicitly.
      if (query.group_by === 'type') {
        const rows = await sql<(ActivityStatsRow & { type: string })[]>`
          SELECT
            type,
            ${this.statsAggregateColumns(sql)}
          FROM activities
          WHERE user_id = ${userId}
            ${type ? sql`AND type = ${type}` : sql``}
            ${after ? sql`AND started_at > ${after}` : sql``}
            ${before ? sql`AND started_at < ${before}` : sql``}
          GROUP BY type
          ORDER BY type ASC
        `;
        const data: Record<string, ActivityStatsBucket> = {};
        for (const row of rows) {
          data[row.type] = formatActivityStatsRow(row);
        }
        return { data };
      }

      const [row] = await sql<ActivityStatsRow[]>`
        SELECT
          ${this.statsAggregateColumns(sql)}
        FROM activities
        WHERE user_id = ${userId}
          ${type ? sql`AND type = ${type}` : sql``}
          ${after ? sql`AND started_at > ${after}` : sql``}
          ${before ? sql`AND started_at < ${before}` : sql``}
      `;
      return formatActivityStatsRow(row);
    });
  }

  private stripCursorMetadata(row: ActivityCursorRow): ActivityRow {
    const copy: Partial<ActivityCursorRow> = { ...row };
    delete copy.cursor_started_at;
    return copy as ActivityRow;
  }

  async findMine(
    userId: number,
    query: QueryActivitiesDto = {},
  ): Promise<PersonalActivitiesPage> {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const parsedCursor =
      query.cursor !== undefined ? decodeActivityCursor(query.cursor) : null;

    return this.api_db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      const rows = await sql<ActivityCursorRow[]>`
        SELECT
          ${this.activityColumns()},
          to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_started_at
        FROM activities
        WHERE user_id = ${userId}
        ${query.type ? sql`AND type = ${query.type}` : sql``}
        ${query.public !== undefined ? sql`AND is_public = ${query.public}` : sql``}
        ${query.after ? sql`AND started_at > ${query.after}::timestamptz` : sql``}
        ${query.before ? sql`AND started_at < ${query.before}::timestamptz` : sql``}
        ${
          parsedCursor
            ? sql`AND (started_at, id) < (${parsedCursor.startedAt}::timestamptz, ${parsedCursor.id})`
            : sql``
        }
        ORDER BY started_at DESC, id DESC
        LIMIT ${limit + 1}
      `;

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const lastRow = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRow
          ? encodeActivityCursor({
              startedAt:
                lastRow.cursor_started_at ??
                (lastRow.started_at instanceof Date
                  ? lastRow.started_at.toISOString()
                  : String(lastRow.started_at)),
              id: lastRow.id,
            })
          : null;

      return {
        data: pageRows.map((row) =>
          this.formatActivity(this.stripCursorMetadata(row)),
        ),
        meta: {
          limit,
          has_more: hasMore,
          next_cursor: nextCursor,
        },
      };
    });
  }

  async findAll(
    userId: number,
    limit: number,
    offset: number,
    type?: string,
    isPublic?: boolean,
  ) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      // Dynamic query building for filters
      const activities: ActivityRow[] = await sql`
        SELECT ${this.activityColumns()}
        FROM activities
        WHERE 1=1
        ${type ? sql`AND type = ${type}` : sql``}
        ${isPublic !== undefined ? sql`AND is_public = ${isPublic}` : sql``}
        ORDER BY created_at DESC
        LIMIT ${Math.min(limit, 100)} OFFSET ${offset}
      `;

      // Get total count for pagination meta
      const [{ count }] = await sql`
        SELECT count(*)::int FROM activities
        WHERE 1=1
        ${type ? sql`AND type = ${type}` : sql``}
        ${isPublic !== undefined ? sql`AND is_public = ${isPublic}` : sql``}
      `;

      return {
        data: activities.map((row) => this.formatActivity(row)),
        meta: {
          total: count,
          limit,
          offset,
          has_more: offset + activities.length < count,
        },
      };
    });
  }

  async findOne(userId: number, id: number) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
      const [activity]: ActivityRow[] = await sql`
        SELECT ${this.activityColumns()}
        FROM activities
        WHERE id = ${id}
      `;

      if (!activity) {
        throw new NotFoundException(
          `Activity #${id} not found or access denied`,
        );
      }
      return this.formatActivity(activity);
    });
  }

  async create(dto: CreateActivityDto, userId: number) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
      const [activity]: ActivityRow[] = await sql`
        INSERT INTO activities (
          title,
          type,
          user_id,
          body,
          is_public,
          event_id,
          started_at,
          source,
          duration,
          distance_km
        )
        VALUES (
          ${dto.title},
          ${dto.type},
          ${userId},
          ${dto.body ?? null},
          ${dto.is_public ?? false},
          ${dto.event_id ?? null},
          COALESCE(${dto.started_at ?? null}::timestamptz, NOW()),
          ${dto.source ?? 'manual'},
          ${dto.duration ?? null}::double precision * INTERVAL '1 minute',
          ${dto.distance_km ?? null}
        )
        RETURNING ${this.activityColumns()}
      `;
      return this.formatActivity(activity);
    });
  }

  async update(userId: number, id: number, updates: UpdateActivityDto) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      // First check if it exists and belongs to user
      const [existing] =
        await sql`SELECT user_id FROM activities WHERE id = ${id}`;
      if (!existing) throw new NotFoundException(`Activity #${id} not found`);
      if (existing.user_id !== userId)
        throw new ForbiddenException('You can only edit your own activities');

      // Build dynamic update
      const [updatedActivity]: ActivityRow[] = await sql`
        UPDATE activities SET
          title = COALESCE(${updates.title ?? null}, title),
          type = COALESCE(${updates.type ?? null}, type),
          body = COALESCE(${updates.body ?? null}, body),
          is_public = COALESCE(${updates.is_public ?? null}, is_public),
          duration = COALESCE(
            ${updates.duration ?? null}::double precision * INTERVAL '1 minute',
            duration
          ),
          distance_km = COALESCE(${updates.distance_km ?? null}, distance_km),
          updated_at = NOW()
        WHERE id = ${id}
        RETURNING ${this.activityColumns()}
      `;
      return this.formatActivity(updatedActivity);
    });
  }

  async remove(id: number, user: { id: number; role: string }) {
    const isAdmin = user.role === 'admin';

    // Admin path: use the admin DB connection (bypasses RLS entirely)
    if (isAdmin) {
      const [existing] = await this.admin_db`
      SELECT id, user_id FROM activities WHERE id = ${id}
    `;

      if (!existing) {
        throw new NotFoundException(`Activity #${id} not found`);
      }

      await this.admin_db`
      DELETE FROM activities WHERE id = ${id}
    `;

      return { message: 'Activity deleted successfully' };
    }

    // Owner path: use the API DB connection (RLS enforces ownership)
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;

      const [existing] = await sql`
      SELECT id, user_id FROM activities WHERE id = ${id}
    `;

      if (!existing) {
        throw new NotFoundException(`Activity #${id} not found`);
      }

      if (existing.user_id !== user.id) {
        throw new ForbiddenException('You can only delete your own activities');
      }

      const deleted = await sql`
      DELETE FROM activities WHERE id = ${id}
      RETURNING id
    `;

      if (deleted.length === 0) {
        throw new NotFoundException(
          `Activity #${id} not found or access denied`,
        );
      }

      return { message: 'Activity deleted successfully' };
    });
  }

  // ─── WAYPOINTS ───────────────────────────────────────────────────────────────

  async addWaypoints(
    userId: number,
    activityId: number,
    waypoints: {
      latitude: number;
      longitude: number;
      altitude_m?: number;
      recorded_at: string;
      sequence_order: number;
    }[],
  ) {
    return this.api_db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      const [activity] = await sql<
        {
          id: number;
          user_id: number;
          duration: number | string | null;
          distance_km: number | string | null;
        }[]
      >`
      SELECT
        id,
        user_id,
        (EXTRACT(EPOCH FROM duration) / 60.0)::double precision AS duration,
        distance_km::double precision AS distance_km
      FROM activities
      WHERE id = ${activityId}
      FOR UPDATE
    `;
      if (!activity)
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );
      if (activity.user_id !== userId)
        throw new ForbiddenException(
          'You can only add waypoints to your own activities',
        );

      if (waypoints.length === 0) {
        return { inserted: 0, waypoints: [] };
      }

      const rows = waypoints.map((wp) => ({
        activity_id: activityId,
        latitude: wp.latitude,
        longitude: wp.longitude,
        altitude_m: wp.altitude_m ?? null,
        recorded_at: wp.recorded_at,
        sequence_order: wp.sequence_order,
      }));

      const inserted = await sql<({ id: number } & MetricWaypoint)[]>`
      INSERT INTO activity_waypoints ${sql(rows)}
      RETURNING *
    `;

      const allWaypoints = await sql<({ id: number } & MetricWaypoint)[]>`
      SELECT id, latitude, longitude, altitude_m, recorded_at, sequence_order
      FROM activity_waypoints
      WHERE activity_id = ${activityId}
      ORDER BY sequence_order ASC, recorded_at ASC
    `;

      const metrics = computeWaypointSummaryMetrics(allWaypoints);
      const insertedIds = new Set(inserted.map((row) => row.id));
      const previousWaypoints = allWaypoints.filter(
        (wp) => !insertedIds.has(wp.id),
      );
      const existingDuration =
        activity.duration !== null && activity.duration !== undefined
          ? Number(activity.duration)
          : null;
      const existingDistance =
        activity.distance_km !== null && activity.distance_km !== undefined
          ? Number(activity.distance_km)
          : null;

      let shouldUpdateDuration = existingDuration === null;
      let shouldUpdateDistance = existingDistance === null;
      if (previousWaypoints.length > 0) {
        const prevMetrics = computeWaypointSummaryMetrics(previousWaypoints);
        if (
          !shouldUpdateDuration &&
          existingDuration !== null &&
          prevMetrics.duration_minutes !== null &&
          Math.abs(existingDuration - prevMetrics.duration_minutes) < 0.002
        ) {
          shouldUpdateDuration = true;
        }
        if (
          !shouldUpdateDistance &&
          existingDistance !== null &&
          prevMetrics.distance_km !== null &&
          Math.abs(existingDistance - prevMetrics.distance_km) < 0.002
        ) {
          shouldUpdateDistance = true;
        }
      }

      await sql`
      UPDATE activities
      SET
        waypoint_count = ${metrics.waypoint_count},
        elevation_gain_m = ${metrics.elevation_gain_m},
        elevation_loss_m = ${metrics.elevation_loss_m},
        duration = ${
          shouldUpdateDuration
            ? sql`${metrics.duration_minutes}::double precision * INTERVAL '1 minute'`
            : sql`duration`
        },
        distance_km = ${
          shouldUpdateDistance ? sql`${metrics.distance_km}` : sql`distance_km`
        },
        updated_at = NOW()
      WHERE id = ${activityId}
    `;

      return { inserted: inserted.length, waypoints: inserted };
    });
  }

  async getWaypoints(userId: number, activityId: number) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      const [activity] =
        await sql`SELECT id FROM activities WHERE id = ${activityId}`;
      if (!activity)
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );

      return sql`
      SELECT id, sequence_order, recorded_at, latitude, longitude, altitude_m
      FROM activity_waypoints
      WHERE activity_id = ${activityId}
      ORDER BY sequence_order ASC
    `;
    });
  }

  async deleteWaypoints(userId: number, activityId: number) {
    return this.api_db.begin(async (transaction) => {
      const sql = transaction as unknown as postgres.Sql;
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      const [activity] = await sql<{ id: number; user_id: number }[]>`
        SELECT id, user_id
        FROM activities
        WHERE id = ${activityId}
        FOR UPDATE
      `;
      if (!activity) {
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );
      }
      if (activity.user_id !== userId) {
        throw new ForbiddenException(
          'You can only delete waypoints from your own activities',
        );
      }

      const deleted = await sql<{ id: number }[]>`
        DELETE FROM activity_waypoints
        WHERE activity_id = ${activityId}
        RETURNING id
      `;

      await sql`
        UPDATE activities
        SET
          waypoint_count = 0,
          updated_at = NOW()
        WHERE id = ${activityId}
      `;

      return {
        message: 'Activity waypoints deleted',
        activity_id: activityId,
        deleted: deleted.length,
        waypoint_count: 0,
      };
    });
  }

  // ─── PHOTOS ────────────────────────────────────────────────────────────────

  async addPhoto(
    userId: number,
    activityId: number,
    photoUrl: string,
    position: number = 0,
  ) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      // RLS will block SELECT if private + not owner — use it to gate access
      const [activity] = await sql`
      SELECT id, user_id FROM activities WHERE id = ${activityId}
    `;
      if (!activity)
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );
      if (activity.user_id !== userId)
        throw new ForbiddenException(
          'You can only add photos to your own activities',
        );

      const [photo] = await sql`
      INSERT INTO activity_photos (activity_id, photo_url, position)
      VALUES (${activityId}, ${photoUrl}, ${position})
      RETURNING *
    `;
      return photo;
    });
  }

  async getPhotos(userId: number, activityId: number) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      // This SELECT goes through RLS — 404s if private + not owner
      const [activity] =
        await sql`SELECT id FROM activities WHERE id = ${activityId}`;
      if (!activity)
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );

      return sql`
      SELECT * FROM activity_photos
      WHERE activity_id = ${activityId}
      ORDER BY position ASC, created_at ASC
    `;
    });
  }

  async removePhoto(userId: number, activityId: number, photoId: number) {
    return this.api_db.begin(async (sql: any) => {
      await sql`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;

      // Verify ownership — RLS on activities guarantees the user can see it
      const [activity] = await sql`
      SELECT user_id FROM activities WHERE id = ${activityId}
    `;
      if (!activity)
        throw new NotFoundException(
          `Activity #${activityId} not found or access denied`,
        );
      if (activity.user_id !== userId)
        throw new ForbiddenException(
          'You can only delete photos from your own activities',
        );

      const result = await sql`
      DELETE FROM activity_photos
      WHERE id = ${photoId} AND activity_id = ${activityId}
      RETURNING id
    `;
      if (result.length === 0)
        throw new NotFoundException(`Photo #${photoId} not found`);

      return { message: 'Photo deleted' };
    });
  }
}

import {
  ActivitySource,
  MAX_ACTIVITY_DISTANCE_KM,
  MAX_ACTIVITY_DURATION_MINUTES,
} from './dto/create-activities.dto';

export interface ActivityRow {
  id: number;
  title: string;
  body: string | null;
  type: string;
  user_id: number;
  event_id: number | null;
  is_public: boolean;
  started_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string | null;
  duration: number | string | null;
  distance_km: number | string | null;
  elevation_gain_m: number | string | null;
  elevation_loss_m: number | string | null;
  waypoint_count: number | string;
  source: ActivitySource;
}

export interface ActivityResponse extends Omit<
  ActivityRow,
  | 'duration'
  | 'distance_km'
  | 'elevation_gain_m'
  | 'elevation_loss_m'
  | 'waypoint_count'
> {
  duration: number | null;
  distance_km: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  waypoint_count: number;
}

export interface MetricWaypoint {
  latitude: number | string;
  longitude: number | string;
  altitude_m?: number | string | null;
  recorded_at: Date | string;
  sequence_order?: number;
}

export interface WaypointSummaryMetrics {
  waypoint_count: number;
  started_at: Date | null;
  duration_minutes: number | null;
  distance_km: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
}

export interface ActivityStatsRow {
  type?: string;
  activity_count: number | string;
  gps_activity_count: number | string;
  total_distance_km: number | string | null;
  total_duration_minutes: number | string | null;
  total_elevation_gain_m: number | string | null;
  total_elevation_loss_m: number | string | null;
  longest_distance_km: number | string | null;
  longest_duration_minutes: number | string | null;
  biggest_total_climb_and_descent_m: number | string | null;
}

export interface ActivityStatsBucket {
  activity_count: number;
  gps_activity_count: number;
  total_distance_km: number;
  total_duration_minutes: number;
  total_elevation_gain_m: number | null;
  total_elevation_loss_m: number | null;
  longest_distance_km: number | null;
  longest_duration_minutes: number | null;
  biggest_total_climb_and_descent_m: number | null;
}

export interface GroupedActivityStatsResponse {
  data: Record<string, ActivityStatsBucket>;
}

export type ActivityStatsResponse =
  | ActivityStatsBucket
  | GroupedActivityStatsResponse;

export const EMPTY_ACTIVITY_STATS: ActivityStatsBucket = {
  activity_count: 0,
  gps_activity_count: 0,
  total_distance_km: 0,
  total_duration_minutes: 0,
  total_elevation_gain_m: null,
  total_elevation_loss_m: null,
  longest_distance_km: null,
  longest_duration_minutes: null,
  biggest_total_climb_and_descent_m: null,
};

const EARTH_RADIUS_KM = 6371.0;
export const MAX_WAYPOINT_ALTITUDE_M = 99999.99;
export const MAX_PG_INT32 = 2147483647;

function toFiniteNumber(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toTimestampMs(value: Date | string): number | null {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a =
    sinLat * sinLat +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * sinLon * sinLon;
  const clamped = Math.min(1, Math.max(0, a));
  return (
    EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped))
  );
}

function roundToThreeDecimals(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toRoundedNumber(
  value: number | string | null | undefined,
): number | null {
  const parsed = toFiniteNumber(value);
  return parsed === null ? null : roundToThreeDecimals(parsed);
}

function toRoundedInt(
  value: number | string | null | undefined,
): number | null {
  const parsed = toFiniteNumber(value);
  return parsed === null ? null : Math.round(parsed);
}

export function formatActivityStatsRow(
  row?: ActivityStatsRow,
): ActivityStatsBucket {
  if (!row) {
    return { ...EMPTY_ACTIVITY_STATS };
  }
  return {
    activity_count: toRoundedInt(row.activity_count) ?? 0,
    gps_activity_count: toRoundedInt(row.gps_activity_count) ?? 0,
    total_distance_km: toRoundedNumber(row.total_distance_km) ?? 0,
    total_duration_minutes: toRoundedNumber(row.total_duration_minutes) ?? 0,
    total_elevation_gain_m: toRoundedInt(row.total_elevation_gain_m),
    total_elevation_loss_m: toRoundedInt(row.total_elevation_loss_m),
    longest_distance_km: toRoundedNumber(row.longest_distance_km),
    longest_duration_minutes: toRoundedNumber(row.longest_duration_minutes),
    biggest_total_climb_and_descent_m: toRoundedInt(
      row.biggest_total_climb_and_descent_m,
    ),
  };
}

export function formatActivityRow(row: ActivityRow): ActivityResponse {
  return {
    ...row,
    duration: toFiniteNumber(row.duration),
    distance_km: toFiniteNumber(row.distance_km),
    elevation_gain_m: toFiniteNumber(row.elevation_gain_m),
    elevation_loss_m: toFiniteNumber(row.elevation_loss_m),
    waypoint_count: toFiniteNumber(row.waypoint_count) ?? 0,
  };
}

export function computeWaypointSummaryMetrics(
  waypoints: readonly MetricWaypoint[],
): WaypointSummaryMetrics {
  if (waypoints.length === 0) {
    return {
      waypoint_count: 0,
      started_at: null,
      duration_minutes: null,
      distance_km: null,
      elevation_gain_m: null,
      elevation_loss_m: null,
    };
  }

  const ordered = [...waypoints].sort((a, b) => {
    const seqA = toFiniteNumber(a.sequence_order);
    const seqB = toFiniteNumber(b.sequence_order);
    if (seqA !== null && seqB !== null && seqA !== seqB) {
      return seqA - seqB;
    }
    const timeA = toTimestampMs(a.recorded_at) ?? 0;
    const timeB = toTimestampMs(b.recorded_at) ?? 0;
    return timeA - timeB;
  });

  let minMs: number | null = null;
  let maxMs: number | null = null;
  let validTimestamps = 0;

  let totalDistanceKm = 0;
  let prevLat: number | null = null;
  let prevLon: number | null = null;
  let validCoords = 0;

  let elevationGain = 0;
  let elevationLoss = 0;
  let prevAltitude: number | null = null;
  let validAltitudes = 0;

  for (const wp of ordered) {
    const ms = toTimestampMs(wp.recorded_at);
    if (ms !== null) {
      validTimestamps++;
      if (minMs === null || ms < minMs) minMs = ms;
      if (maxMs === null || ms > maxMs) maxMs = ms;
    }

    const lat = toFiniteNumber(wp.latitude);
    const lon = toFiniteNumber(wp.longitude);
    if (lat !== null && lon !== null) {
      validCoords++;
      if (prevLat !== null && prevLon !== null) {
        totalDistanceKm += haversineKm(prevLat, prevLon, lat, lon);
      }
      prevLat = lat;
      prevLon = lon;
    }

    const alt = toFiniteNumber(wp.altitude_m);
    if (alt !== null) {
      validAltitudes++;
      if (prevAltitude !== null) {
        const delta = alt - prevAltitude;
        if (delta > 0) {
          elevationGain += delta;
        } else if (delta < 0) {
          elevationLoss += -delta;
        }
      }
      prevAltitude = alt;
    }
  }

  const startedAt = minMs !== null ? new Date(minMs) : null;
  const durationMinutes =
    validTimestamps >= 2 && minMs !== null && maxMs !== null
      ? roundToThreeDecimals(
          Math.min(
            MAX_ACTIVITY_DURATION_MINUTES,
            Math.max(0, (maxMs - minMs) / 60000),
          ),
        )
      : null;

  const distanceKm =
    validCoords >= 2
      ? roundToThreeDecimals(
          Math.min(MAX_ACTIVITY_DISTANCE_KM, Math.max(0, totalDistanceKm)),
        )
      : null;

  return {
    waypoint_count: ordered.length,
    started_at: startedAt,
    duration_minutes: durationMinutes,
    distance_km: distanceKm,
    elevation_gain_m:
      validAltitudes >= 2
        ? Math.min(MAX_PG_INT32, Math.max(0, Math.round(elevationGain)))
        : null,
    elevation_loss_m:
      validAltitudes >= 2
        ? Math.min(MAX_PG_INT32, Math.max(0, Math.round(elevationLoss)))
        : null,
  };
}

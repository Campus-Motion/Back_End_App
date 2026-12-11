import { BadRequestException } from '@nestjs/common';
import { isISO8601 } from 'class-validator';
import { MAX_PG_INT32 } from './activity-metrics';

export interface ActivityCursorPayload {
  startedAt: string;
  id: number;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_CURSOR_LENGTH = 256;
const ISO_TIMESTAMP_WITH_TZ_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export function encodeActivityCursor(payload: ActivityCursorPayload): string {
  return Buffer.from(
    JSON.stringify({ started_at: payload.startedAt, id: payload.id }),
    'utf8',
  ).toString('base64url');
}

export function tryDecodeActivityCursor(
  cursor: unknown,
): ActivityCursorPayload | null {
  if (
    typeof cursor !== 'string' ||
    cursor.length === 0 ||
    cursor.length > MAX_CURSOR_LENGTH ||
    !BASE64URL_PATTERN.test(cursor)
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    parsed = JSON.parse(decoded);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !('started_at' in record) || !('id' in record)) {
    return null;
  }

  const startedAt = record.started_at;
  const id = record.id;

  if (
    typeof startedAt !== 'string' ||
    !ISO_TIMESTAMP_WITH_TZ_PATTERN.test(startedAt) ||
    !isISO8601(startedAt, { strict: true }) ||
    !Number.isFinite(Date.parse(startedAt))
  ) {
    return null;
  }

  if (
    typeof id !== 'number' ||
    !Number.isInteger(id) ||
    id < 1 ||
    id > MAX_PG_INT32
  ) {
    return null;
  }

  return { startedAt, id };
}

export function decodeActivityCursor(cursor: string): ActivityCursorPayload {
  const decoded = tryDecodeActivityCursor(cursor);
  if (!decoded) {
    throw new BadRequestException('Invalid cursor');
  }
  return decoded;
}

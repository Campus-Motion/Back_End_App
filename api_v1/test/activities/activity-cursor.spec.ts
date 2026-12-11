import { BadRequestException } from '@nestjs/common';
import {
  decodeActivityCursor,
  encodeActivityCursor,
  tryDecodeActivityCursor,
} from '../../src/activities/activity-cursor';
import { MAX_PG_INT32 } from '../../src/activities/activity-metrics';

describe('activity-cursor', () => {
  it('encodes and decodes UTC timestamps including microsecond precision', () => {
    const payload = {
      startedAt: '2026-11-26T08:00:00.123456Z',
      id: 42,
    };

    const token = encodeActivityCursor(payload);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(tryDecodeActivityCursor(token)).toEqual(payload);
    expect(decodeActivityCursor(token)).toEqual(payload);
  });

  it('accepts ISO-8601 timestamps with explicit timezone offsets', () => {
    const payload = {
      startedAt: '2026-03-10T09:30:00+02:00',
      id: MAX_PG_INT32,
    };

    const token = encodeActivityCursor(payload);
    expect(decodeActivityCursor(token)).toEqual(payload);
  });

  it('rejects malformed, empty, oversized, or tampered cursors', () => {
    const toToken = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

    const invalidInputs: unknown[] = [
      '',
      '   ',
      null,
      undefined,
      123,
      'not-base64url+/=',
      'a'.repeat(257),
      Buffer.from('not-json', 'utf8').toString('base64url'),
      toToken([]),
      toToken('hello'),
      toToken({ started_at: '2026-11-26T08:00:00Z' }),
      toToken({ id: 10 }),
      toToken({
        started_at: '2026-11-26T08:00:00Z',
        id: 10,
        extra: true,
      }),
      toToken({ started_at: 'not-a-date', id: 10 }),
      toToken({ started_at: '2026-02-30T08:00:00Z', id: 10 }),
      toToken({ started_at: '2026-11-26T08:00:00', id: 10 }),
      toToken({ started_at: '2026-11-26', id: 10 }),
      toToken({ started_at: '2026-11-26T08:00:00Z', id: 0 }),
      toToken({ started_at: '2026-11-26T08:00:00Z', id: -5 }),
      toToken({ started_at: '2026-11-26T08:00:00Z', id: 1.5 }),
      toToken({ started_at: '2026-11-26T08:00:00Z', id: MAX_PG_INT32 + 1 }),
      toToken({ started_at: '2026-11-26T08:00:00Z', id: '10' }),
    ];

    for (const input of invalidInputs) {
      expect(tryDecodeActivityCursor(input)).toBeNull();
    }

    expect(() => decodeActivityCursor('invalid-cursor')).toThrow(
      BadRequestException,
    );
  });
});

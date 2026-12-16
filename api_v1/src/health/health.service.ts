import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Sql } from 'postgres';
import { CreateHealthDto } from './dto/create-health.dto';
import { UpdateHealthDto } from './dto/update-health.dto';
import { AuditContext } from '../auth/auth.service';
import { HEALTH_RETENTION_YEARS } from './health-retention.service';

/** client_key_version of records encrypted on the device: no plaintext kept. */
export const ENCRYPTED_KEY_VERSION = 2;

const SENSITIVE_FIELDS: (keyof UpdateHealthDto)[] = [
  'sensitive_data',
  'client_key_version',
  'born',
];

/**
 * PUT /health fields that are accepted so a client can send its whole record,
 * but ignored: both are fixed when the record is created.
 */
const IGNORED_UPDATE_FIELDS: (keyof UpdateHealthDto)[] = [
  'consent_given_at',
  'retain_until',
];

@Injectable()
export class HealthService {
  constructor(
    @Inject('API_DB') private readonly apiDb: Sql,
    @Inject('AUDIT_DB') private readonly auditDb: Sql,
  ) {}

  // ─── Audit helper ─────────────────────────────────────────────────────────

  private async log({
    user_id,
    username,
    action,
    target_id,
    outcome = 'success',
    newValue,
    ctx,
  }: {
    user_id: number;
    username: string;
    action: string;
    target_id: number | null;
    outcome?: 'success' | 'failure';
    newValue?: Record<string, unknown>;
    ctx?: AuditContext;
  }) {
    await this.auditDb`
      INSERT INTO audit_log (
        user_id, username, action,
        target_table, target_id,
        outcome,
        new_value,
        ip_address, user_agent,
        http_method, endpoint
      ) VALUES (
        ${user_id},
        ${username},
        ${action}::audit_action,
        'health_data',
        ${target_id},
        ${outcome},
        ${newValue ? JSON.stringify(newValue) : null},
        ${ctx?.ip ?? null},
        ${ctx?.userAgent ?? null},
        ${ctx?.httpMethod ?? null},
        ${ctx?.endpoint ?? null}
      )
    `;
  }

  // ─── GET /health ───────────────────────────────────────────────────────────

  async findOwn(user: { id: number }) {
    return this.apiDb.begin(async (tx: any) => {
      await tx`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;

      const row = await tx`
      SELECT id, user_id, born, weight_kg, height_cm, heart_rate_bpm,
             sensitive_data, client_key_version, consent_given_at,
             retain_until, deletion_requested_at, measured_at
      FROM health_data
      WHERE user_id = ${user.id}
    `;

      if (!row.length) {
        throw new NotFoundException('No health data found for this user');
      }

      return row[0];
    });
  }

  // ─── POST /health ──────────────────────────────────────────────────────────

  async create(
    dto: CreateHealthDto,
    user: { id: number; username: string },
    ctx?: AuditContext,
  ) {
    // The retention date is derived from the consent date, so a client must
    // not be able to push it into the future and keep the data longer. A day
    // of slack covers phones with a wrong clock.
    if (
      new Date(dto.consent_given_at).getTime() >
      Date.now() + 24 * 60 * 60 * 1000
    ) {
      throw new BadRequestException(
        'consent_given_at cannot be more than a day in the future',
      );
    }

    const encrypted = dto.client_key_version >= ENCRYPTED_KEY_VERSION;
    // Plaintext born is kept only for version 1 records.
    const born = encrypted ? null : (dto.born ?? null);

    let record: any;
    try {
      [record] = await this.apiDb`
        WITH set_ctx AS (
          SELECT set_config('app.current_user_id', ${String(user.id)}, true)
        )
        INSERT INTO health_data (
          user_id, born, sensitive_data,
          client_key_version, consent_given_at, retain_until
        )
        SELECT
          ${user.id},
          ${born}::date,
          ${dto.sensitive_data},
          ${dto.client_key_version},
          ${dto.consent_given_at}::timestamp,
          (${dto.consent_given_at}::timestamp + make_interval(years => ${HEALTH_RETENTION_YEARS}))::date
        FROM set_ctx
        RETURNING id, user_id, born, client_key_version, consent_given_at, retain_until, measured_at
      `;
    } catch (err: any) {
      if (err.code === '23505') {
        throw new ConflictException(
          'Health data record already exists for this user',
        );
      }
      throw err;
    }

    await this.log({
      user_id: user.id,
      username: user.username,
      action: 'health.create',
      target_id: record.id,
      newValue: {
        // Only what was stored: born is dropped for encrypted records and
        // retain_until is always set by the server.
        fields_written: [
          ...(born !== null ? ['born'] : []),
          'sensitive_data',
          'client_key_version',
          'consent_given_at',
        ],
        client_key_version: dto.client_key_version,
        note: 'Sensitive data stored as E2EE ciphertext — values not logged',
      },
      ctx,
    });

    return record;
  }

  // ─── PUT /health ───────────────────────────────────────────────────────────

  async update(
    dto: UpdateHealthDto,
    user: { id: number; username: string },
    ctx?: AuditContext,
  ) {
    const fieldsUpdated = (
      Object.keys(dto) as (keyof UpdateHealthDto)[]
    ).filter((f) => dto[f] !== undefined && !IGNORED_UPDATE_FIELDS.includes(f));
    if (fieldsUpdated.length === 0) {
      throw new UnprocessableEntityException('No fields provided to update');
    }
    // Without a version, the server could not tell plain JSON from ciphertext.
    if (
      dto.sensitive_data !== undefined &&
      dto.client_key_version === undefined
    ) {
      throw new BadRequestException(
        'client_key_version is required with sensitive_data',
      );
    }

    const changedSensitiveFields = SENSITIVE_FIELDS.filter(
      (f) => dto[f] !== undefined,
    );

    const updated = await this.apiDb.begin(async (tx: any) => {
      await tx`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;

      const [current] = (await tx`
        SELECT client_key_version
        FROM health_data
        WHERE user_id = ${user.id}
        FOR UPDATE
      `) as { client_key_version: number | null }[];
      if (!current) {
        throw new NotFoundException(
          'No health data found — create it first with POST /health',
        );
      }

      // An older app must not overwrite an encrypted record with plaintext,
      // nor tag plaintext with the newer version.
      const storedVersion = current.client_key_version ?? 1;
      const version = dto.client_key_version ?? storedVersion;
      if (version < storedVersion) {
        throw new ConflictException(
          `Health data is stored at client_key_version ${storedVersion}; update the app to save it`,
        );
      }

      // A new version means new ciphertext: without it, the old plain JSON
      // would be labelled as encrypted.
      if (version > storedVersion && dto.sensitive_data === undefined) {
        throw new BadRequestException(
          'sensitive_data is required to raise client_key_version',
        );
      }

      // An encrypted record keeps no plaintext health value.
      const encrypted = version >= ENCRYPTED_KEY_VERSION;
      const born = encrypted ? null : (dto.born ?? null);

      // An encrypted record holds born inside sensitive_data, so a born sent
      // on its own would change nothing.
      if (encrypted && fieldsUpdated.every((f) => f === 'born')) {
        throw new UnprocessableEntityException(
          'born is stored inside sensitive_data for an encrypted record',
        );
      }

      const rows = await tx`
      UPDATE health_data SET
        born                 = CASE WHEN ${encrypted}::boolean THEN NULL
                                    ELSE COALESCE(${born}::date, born) END,
        weight_kg            = CASE WHEN ${encrypted}::boolean THEN NULL ELSE weight_kg END,
        height_cm            = CASE WHEN ${encrypted}::boolean THEN NULL ELSE height_cm END,
        heart_rate_bpm       = CASE WHEN ${encrypted}::boolean THEN NULL ELSE heart_rate_bpm END,
        sensitive_data       = COALESCE(${dto.sensitive_data ?? null}, sensitive_data),
        client_key_version   = ${version},
        measured_at          = NOW()
      WHERE health_data.user_id = ${user.id}
      RETURNING
        health_data.id,
        health_data.user_id,
        health_data.born,
        health_data.weight_kg,
        health_data.height_cm,
        health_data.heart_rate_bpm,
        health_data.sensitive_data,
        health_data.client_key_version,
        health_data.consent_given_at,
        health_data.retain_until,
        health_data.deletion_requested_at,
        health_data.measured_at
    `;

      return { row: rows[0], encrypted };
    });

    // A born sent for an encrypted record was dropped, so it is not logged.
    const stored = (f: keyof UpdateHealthDto) =>
      !(updated.encrypted && f === 'born');

    await this.log({
      user_id: user.id,
      username: user.username,
      action: 'health.update',
      target_id: updated.row.id,
      newValue: {
        fields_updated: fieldsUpdated.filter(stored),
        sensitive_fields_touched: changedSensitiveFields.filter(stored),
        client_key_version: dto.client_key_version ?? null,
        note: 'Sensitive data stored as E2EE ciphertext — values not logged',
      },
      ctx,
    });

    return updated.row;
  }

  // ─── DELETE /health — GDPR hard-delete ────────────────────────────────────

  async delete(user: { id: number; username: string }, ctx?: AuditContext) {
    const deleted = await this.apiDb.begin(async (tx: any) => {
      await tx`SELECT set_config('app.current_user_id', ${String(user.id)}, true)`;

      const rows = await tx`
      DELETE FROM health_data
      WHERE user_id = ${user.id}
      RETURNING id
    `;

      if (!rows.length) {
        throw new NotFoundException('No health data found for this user');
      }

      return rows[0];
    });

    await this.log({
      user_id: user.id,
      username: user.username,
      action: 'health.deleted',
      target_id: deleted.id,
      newValue: {
        note: 'GDPR hard deletion — health data permanently removed',
      },
      ctx,
    });

    return { message: 'Health data permanently deleted' };
  }
}

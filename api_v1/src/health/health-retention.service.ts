import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Sql } from 'postgres';

/** How long health data is kept after the member gave consent. */
export const HEALTH_RETENTION_YEARS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes health records whose retain_until date has passed. Runs once when the
 * API starts and then every 24 hours. The deletion itself is the database
 * function purge_expired_health_data() (migrations/004), because row-level
 * security hides other members' rows from a normal session.
 */
@Injectable()
export class HealthRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HealthRetentionService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject('API_DB') private readonly apiDb: Sql,
    @Inject('AUDIT_DB') private readonly auditDb: Sql,
  ) {}

  onModuleInit() {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), DAY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Purges expired records and audits each one. Returns how many were removed. */
  async runOnce(): Promise<number> {
    try {
      const purged = await this.apiDb<{ id: number; user_id: number }[]>`
        SELECT id, user_id FROM purge_expired_health_data()
      `;
      for (const row of purged) {
        await this.auditDb`
          INSERT INTO audit_log (
            user_id, username, action, target_table, target_id, outcome,
            new_value, http_method, endpoint
          ) VALUES (
            ${row.user_id}, NULL, 'health.deleted'::audit_action,
            'health_data', ${row.id}, 'success',
            ${JSON.stringify({ note: 'Retention period ended, record deleted' })},
            'JOB', 'health-retention'
          )
        `;
      }
      this.logger.log(
        `Health retention purge removed ${purged.length} record(s)`,
      );
      return purged.length;
    } catch (err) {
      this.logger.error('Health retention purge failed', err as Error);
      return 0;
    }
  }
}

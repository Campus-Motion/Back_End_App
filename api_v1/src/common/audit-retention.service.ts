import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Sql } from 'postgres';

/**
 * How long audit log entries are kept, as stated in the privacy policy. The
 * period itself is fixed in the database function purge_expired_audit_log()
 * (migrations/007), so that the role running it cannot erase newer entries.
 */
export const AUDIT_LOG_RETENTION_MONTHS = 12;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes audit log entries older than the retention period. Runs once when the
 * API starts and then every 24 hours.
 */
@Injectable()
export class AuditRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditRetentionService.name);
  private timer?: NodeJS.Timeout;

  constructor(@Inject('AUDIT_DB') private readonly auditDb: Sql) {}

  onModuleInit() {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), DAY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Purges expired entries. Returns how many were removed. */
  async runOnce(): Promise<number> {
    try {
      const [row] = await this.auditDb<{ purged: number }[]>`
        SELECT purge_expired_audit_log() AS purged
      `;
      const purged = row?.purged ?? 0;
      this.logger.log(`Audit log retention purge removed ${purged} entries`);
      return purged;
    } catch (err) {
      this.logger.error('Audit log retention purge failed', err as Error);
      return 0;
    }
  }
}

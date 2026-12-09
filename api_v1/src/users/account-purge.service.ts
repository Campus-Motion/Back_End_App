import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { unlink } from 'fs/promises';
import { join, resolve, sep } from 'path';
import type { Sql } from 'postgres';

/** Days between a deletion request and the permanent erasure. */
const configuredDays = Number(process.env.ACCOUNT_DELETION_GRACE_DAYS);
export const ACCOUNT_DELETION_GRACE_DAYS =
  Number.isInteger(configuredDays) && configuredDays >= 1 ? configuredDays : 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const UPLOADS_ROOT = resolve(join(__dirname, '..', '..', 'uploads'));

/**
 * Erases accounts whose deletion request is older than the grace period. Runs
 * once when the API starts and then every 24 hours. Deleting the users row
 * cascades to credentials, health data, activities, follows, preferences,
 * comments, likes and notifications; this service also removes the uploaded
 * photo files, which the database does not know about.
 */
@Injectable()
export class AccountPurgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountPurgeService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject('ADMIN_DB') private readonly adminDb: Sql,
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

  /** Returns how many accounts were erased. */
  async runOnce(): Promise<number> {
    try {
      const due = await this.adminDb<
        { id: number; photo_url: string | null }[]
      >`
        SELECT id, photo_url FROM users
        WHERE deletion_requested_at IS NOT NULL
          AND deletion_requested_at < NOW() - make_interval(days => ${ACCOUNT_DELETION_GRACE_DAYS})
      `;
      let erased = 0;
      for (const user of due) {
        try {
          const [{ urls }] = await this.adminDb<{ urls: string[] }[]>`
          SELECT COALESCE(array_agg(p.photo_url), '{}') AS urls
          FROM activity_photos p
          JOIN activities a ON a.id = p.activity_id
          WHERE a.user_id = ${user.id}
        `;
          const deleted = await this.adminDb`
          DELETE FROM users WHERE id = ${user.id}
          AND deletion_requested_at IS NOT NULL
        `;
          if (deleted.count === 0) continue;
          erased += 1;
          await this.removeFiles([user.photo_url, ...urls]);
          await this.auditDb`
          INSERT INTO audit_log (
            user_id, username, action, target_table, target_id, outcome,
            new_value, http_method, endpoint
          ) VALUES (
            NULL, NULL, 'user.delete'::audit_action, 'users', ${user.id},
            'success',
            ${JSON.stringify({ note: 'Account erased after the deletion grace period' })},
            'JOB', 'account-purge'
          )
        `;
        } catch (err) {
          // One failing account must not stop the others.
          this.logger.error(`Could not erase account ${user.id}`, err as Error);
        }
      }
      this.logger.log(`Account purge erased ${erased} account(s)`);
      return erased;
    } catch (err) {
      this.logger.error('Account purge failed', err as Error);
      return 0;
    }
  }

  /** Deletes stored upload files; only paths inside the uploads folder. */
  private async removeFiles(urls: (string | null)[]) {
    for (const url of urls) {
      if (!url?.startsWith('/uploads/')) continue;
      const file = resolve(UPLOADS_ROOT, url.slice('/uploads/'.length));
      if (!file.startsWith(UPLOADS_ROOT + sep)) continue;
      try {
        await unlink(file);
      } catch (err: any) {
        if (err?.code !== 'ENOENT') {
          this.logger.warn(`Could not remove an uploaded file: ${err?.code}`);
        }
      }
    }
  }
}

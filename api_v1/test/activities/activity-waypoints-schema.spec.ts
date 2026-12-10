import { readFileSync } from 'fs';
import { join } from 'path';

describe('activity_waypoints schema and migration', () => {
  const repoRoot = join(__dirname, '..', '..', '..');
  const schemaSql = readFileSync(
    join(repoRoot, 'initdb', '02_schema.sql'),
    'utf8',
  );
  const migrationSql = readFileSync(
    join(repoRoot, 'migrations', '002_activity_waypoints_rls_and_index.sql'),
    'utf8',
  );

  for (const [label, sql] of [
    ['initdb/02_schema.sql', schemaSql],
    ['migrations/002_activity_waypoints_rls_and_index.sql', migrationSql],
  ] as const) {
    describe(label, () => {
      it('enables RLS on activity_waypoints', () => {
        expect(sql).toMatch(
          /ALTER TABLE activity_waypoints ENABLE ROW LEVEL SECURITY;/,
        );
      });

      it('defines SELECT, INSERT, UPDATE and DELETE policies for api_role', () => {
        expect(sql).toMatch(
          /CREATE POLICY activity_waypoints_select ON activity_waypoints[\s\S]*?FOR SELECT TO api_role[\s\S]*?is_public = TRUE[\s\S]*?app\.current_user_id/,
        );
        expect(sql).toMatch(
          /CREATE POLICY activity_waypoints_insert ON activity_waypoints[\s\S]*?FOR INSERT TO api_role[\s\S]*?WITH CHECK[\s\S]*?app\.current_user_id/,
        );
        expect(sql).toMatch(
          /CREATE POLICY activity_waypoints_update ON activity_waypoints[\s\S]*?FOR UPDATE TO api_role[\s\S]*?USING[\s\S]*?WITH CHECK[\s\S]*?app\.current_user_id/,
        );
        expect(sql).toMatch(
          /CREATE POLICY activity_waypoints_delete ON activity_waypoints[\s\S]*?FOR DELETE TO api_role[\s\S]*?USING[\s\S]*?app\.current_user_id/,
        );
      });

      it('defines composite index on (activity_id, sequence_order)', () => {
        expect(sql).toMatch(
          /CREATE INDEX(?: IF NOT EXISTS)? idx_activity_waypoints_act_seq\s+ON activity_waypoints \(activity_id, sequence_order\);/,
        );
      });
    });
  }

  it('replaces the legacy single-column index in initdb/02_schema.sql', () => {
    expect(schemaSql).not.toMatch(/CREATE INDEX idx_activity_waypoints_act_id/);
  });

  it('keeps the migration idempotent', () => {
    expect(migrationSql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_activity_waypoints_act_seq/,
    );
    expect(migrationSql).toMatch(
      /DROP INDEX IF EXISTS idx_activity_waypoints_act_id;/,
    );
    for (const policy of [
      'activity_waypoints_select',
      'activity_waypoints_insert',
      'activity_waypoints_update',
      'activity_waypoints_delete',
    ]) {
      expect(migrationSql).toContain(
        `DROP POLICY IF EXISTS ${policy} ON activity_waypoints;`,
      );
    }
  });
});

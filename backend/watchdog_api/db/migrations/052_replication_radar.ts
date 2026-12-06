import type { Database } from 'better-sqlite3';

/** Optional, immutable snapshots. A read-only radar request does not create one. */
export const MIGRATION_052_REPLICATION_RADAR = `
CREATE TABLE replication_radar_snapshots (
  id TEXT PRIMARY KEY,
  owner_principal_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  config_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  papers_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX replication_radar_snapshots_owner ON replication_radar_snapshots(owner_principal_id, created_at, id);
CREATE TRIGGER replication_radar_snapshots_immutable BEFORE UPDATE ON replication_radar_snapshots BEGIN SELECT RAISE(ABORT, 'Immutable radar snapshot'); END;
CREATE TRIGGER replication_radar_snapshots_retained BEFORE DELETE ON replication_radar_snapshots BEGIN SELECT RAISE(ABORT, 'Retain radar snapshot'); END;
`;

/**
 * Roll back only an empty, latest migration. Refusing populated snapshots
 * protects provenance; their deletion requires an explicit separate decision.
 */
export function rollbackReplicationRadar(sqlite: Database): void {
  sqlite.transaction(() => {
    const migration = '052_replication_radar';
    if (!sqlite.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get(migration)) {
      throw new Error('Radar migration is not applied');
    }
    if (sqlite.prepare('SELECT 1 FROM schema_migrations WHERE id > ? LIMIT 1').get(migration)) {
      throw new Error('A later migration is applied');
    }
    if (sqlite.prepare('SELECT 1 FROM replication_radar_snapshots LIMIT 1').get()) {
      throw new Error('Cannot remove a populated radar snapshot table');
    }
    sqlite.exec('DROP TABLE replication_radar_snapshots');
    sqlite.prepare('DELETE FROM schema_migrations WHERE id = ?').run(migration);
  })();
}

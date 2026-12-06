import type { Database } from 'better-sqlite3';

/**
 * Migration 052 made every UPDATE of a radar snapshot abort. PrincipalRepository.migrateLocalUserRows (E4.1) discovers every
 * table with `owner_principal_id` and re-points `local-user` rows to the first real account, so with a snapshot present that
 * hand-over aborted the whole transaction. 052 is not edited (applied databases hold its checksum); this migration narrows
 * the trigger instead: the content columns stay immutable, and the owner column may change only FROM the `local-user`
 * placeholder (the one legitimate hand-over); a snapshot owned by a real principal can never be re-assigned.
 */
export const MIGRATION_053_RADAR_SNAPSHOT_OWNER_TRANSFER = `
DROP TRIGGER replication_radar_snapshots_immutable;
CREATE TRIGGER replication_radar_snapshots_immutable
  BEFORE UPDATE OF id, input_hash, config_json, evidence_json, papers_json, result_json, created_at ON replication_radar_snapshots
  BEGIN SELECT RAISE(ABORT, 'Immutable radar snapshot'); END;
CREATE TRIGGER replication_radar_snapshots_owner_transfer
  BEFORE UPDATE OF owner_principal_id ON replication_radar_snapshots
  WHEN OLD.owner_principal_id <> 'local-user'
  BEGIN SELECT RAISE(ABORT, 'Immutable radar snapshot owner'); END;
`;

/** Restores the fully immutable trigger of 052. Touches no data, so it is allowed with populated snapshots; only the latest migration. */
export function rollbackRadarSnapshotOwnerTransfer(sqlite: Database): void {
  sqlite.transaction(() => {
    const migration = '053_radar_snapshot_owner_transfer';
    if (!sqlite.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get(migration)) throw new Error('Radar owner-transfer migration is not applied');
    if (sqlite.prepare('SELECT 1 FROM schema_migrations WHERE id > ? LIMIT 1').get(migration)) throw new Error('A later migration is applied');
    sqlite.exec(`
      DROP TRIGGER replication_radar_snapshots_owner_transfer;
      DROP TRIGGER replication_radar_snapshots_immutable;
      CREATE TRIGGER replication_radar_snapshots_immutable BEFORE UPDATE ON replication_radar_snapshots BEGIN SELECT RAISE(ABORT, 'Immutable radar snapshot'); END;
    `);
    sqlite.prepare('DELETE FROM schema_migrations WHERE id = ?').run(migration);
  })();
}

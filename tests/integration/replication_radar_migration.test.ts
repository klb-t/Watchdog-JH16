import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { rollbackReplicationRadar } from '../../backend/watchdog_api/db/migrations/052_replication_radar';
import { rollbackRadarSnapshotOwnerTransfer } from '../../backend/watchdog_api/db/migrations/053_radar_snapshot_owner_transfer';
import { PrincipalRepository } from '../../backend/watchdog_api/db/repositories/principals';

test('radar migration rolls back only its empty objects and can be reapplied', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    db.exec("CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('kept')");
    assert.throws(() => rollbackReplicationRadar(db), /later migration/, '053 must be rolled back first');
    rollbackRadarSnapshotOwnerTransfer(db);
    rollbackReplicationRadar(db);
    assert.deepEqual(db.prepare('SELECT value FROM unrelated').all(), [{ value: 'kept' }]);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'replication_radar_snapshots%'").all().length, 0);
    assert.equal(db.prepare("SELECT id FROM schema_migrations WHERE id = '052_replication_radar'").get(), undefined);
    assert.deepEqual(runMigrations(db).applied, ['052_replication_radar', '053_radar_snapshot_owner_transfer']);
  } finally { db.close(); }
});

test('radar snapshots are immutable and prevent a destructive rollback', () => {
  const db = new Database(':memory:');
  try {
    runMigrations(db);
    db.prepare('INSERT INTO replication_radar_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('fixture', 'owner', 'hash', '{}', '[]', '[]', '{}', '2026-01-01T00:00:00Z');
    assert.throws(() => db.exec("UPDATE replication_radar_snapshots SET result_json = 'changed'"), /Immutable radar snapshot/);
    assert.throws(() => db.exec('DELETE FROM replication_radar_snapshots'), /Retain radar snapshot/);
    assert.throws(() => rollbackReplicationRadar(db), /later migration/, '053 sits above 052');
    rollbackRadarSnapshotOwnerTransfer(db);   // allowed with data: it restores the 052 trigger and touches no rows
    assert.throws(() => rollbackReplicationRadar(db), /populated/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM replication_radar_snapshots').get() as { n: number }).n, 1);
    assert.ok(db.prepare("SELECT id FROM schema_migrations WHERE id = '052_replication_radar'").get());
  } finally { db.close(); }
});

test('a later migration prevents out-of-order radar rollback', () => {
  const db = new Database(':memory:');
  try {
    runMigrations(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run('054_fixture', '2026-01-01T00:00:00Z');
    assert.throws(() => rollbackReplicationRadar(db), /later migration/);
    assert.throws(() => rollbackRadarSnapshotOwnerTransfer(db), /later migration/);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'replication_radar_snapshots'").get());
  } finally { db.close(); }
});

const insertSnapshot = (db: Database.Database, id: string, owner: string) => db.prepare('INSERT INTO replication_radar_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  .run(id, owner, `hash-${id}`, '{}', '[]', '[]', '{}', '2026-01-01T00:00:00Z');

test('local-user hand-over moves radar snapshots to the account; content stays immutable and an account-owned snapshot cannot be re-assigned', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    const repo = new PrincipalRepository(db);
    repo.upsertOnSignIn({ id: 'google:s1', email: 'me@lab.example', displayName: 'Me', role: 'admin', identityProvenance: 'google-oidc', at: '2026-08-19T12:00:00.000Z' });
    insertSnapshot(db, 'old1', 'local-user'); insertSnapshot(db, 'old2', 'local-user'); insertSnapshot(db, 'other', 'someone-else');
    const moved = repo.migrateLocalUserRows('google:s1');   // used to abort the whole transaction on the 052 trigger
    assert.equal(moved.replication_radar_snapshots, 2);
    assert.deepEqual(db.prepare('SELECT id, owner_principal_id AS o FROM replication_radar_snapshots ORDER BY id').all(),
      [{ id: 'old1', o: 'google:s1' }, { id: 'old2', o: 'google:s1' }, { id: 'other', o: 'someone-else' }]);
    assert.ok(Object.values(repo.migrateLocalUserRows('google:s1')).every(n => n === 0), 'idempotent');
    // content columns and ownership of real accounts remain protected
    for (const col of ['id', 'input_hash', 'config_json', 'evidence_json', 'papers_json', 'result_json', 'created_at'])
      assert.throws(() => db.prepare(`UPDATE replication_radar_snapshots SET ${col} = 'x' WHERE id = 'old1'`).run(), /Immutable radar snapshot/, col);
    assert.throws(() => db.prepare("UPDATE replication_radar_snapshots SET owner_principal_id = 'thief' WHERE id = 'old1'").run(), /Immutable radar snapshot owner/);
    assert.throws(() => db.prepare("UPDATE replication_radar_snapshots SET owner_principal_id = 'local-user', result_json = 'x' WHERE id = 'old1'").run(), /Immutable radar snapshot/);
    assert.throws(() => db.exec('DELETE FROM replication_radar_snapshots'), /Retain radar snapshot/);
    // rolling back 053 is allowed with data present and restores the fully immutable 052 trigger
    rollbackRadarSnapshotOwnerTransfer(db);
    assert.throws(() => db.prepare("UPDATE replication_radar_snapshots SET owner_principal_id = 'x' WHERE id = 'other'").run(), /Immutable radar snapshot/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM replication_radar_snapshots').get() as { n: number }).n, 3);
  } finally { db.close(); }
});

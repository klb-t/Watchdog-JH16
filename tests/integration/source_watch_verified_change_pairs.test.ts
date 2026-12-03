import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { AutomationRepository } from '../../backend/watchdog_api/db/repositories/automation';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { SourceHistoryError } from '../../shared/source_history';
import { sourceSnapshot } from '../fixtures/source_history';

const owner = 'local-user';
const url = 'http://127.0.0.1/source-watch-fixture';
type Snapshot = Awaited<ReturnType<typeof sourceSnapshot>>;
type FixtureValue = { fixture: string };

function harness(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'watchdog-watch-pairs-'));
  const db = new Database(path.join(dir, 'watch.sqlite'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.pragma('foreign_keys=ON');
  runMigrations(db);
  const repo = new AutomationRepository(db, new LocalFileSystemStore(path.join(dir, 'store')));
  return { db, repo };
}

function subscribe(repo: AutomationRepository, id: string, anchor: number) {
  const { contextHash } = repo.history.contextAt(id, anchor);
  return repo.watches.subscribe(owner, id, anchor, contextHash, 10);
}

function referenceHash(id: string, value: FixtureValue) {
  return canonicalHash({ id, provider: 'pubchem', kind: 'properties', value });
}

function expectedObservation(snapshot: Snapshot, value: FixtureValue) {
  const contentHash = referenceHash(snapshot.id, value);
  const sha256 = createHash('sha256')
    .update(JSON.stringify({ fixture: 'FICTIONAL TEST DATA', value }))
    .digest('hex');
  assert.equal(snapshot.recordId, `reference-${contentHash}`);
  return {
    sequence: snapshot.sequence,
    recordId: snapshot.recordId,
    contentHash,
    origin: 'recorded',
    receipt: { ...snapshot.receipt, sha256 },
  };
}

test('verified change pairs preserve exact retained provenance, append order and read cursors', async t => {
  const { db, repo } = harness(t);
  const initial = { fixture: 'Initial version' };
  const changed = { fixture: 'Second version' };
  const final = { fixture: 'Third version' };
  const start = await sourceSnapshot(db, repo, initial, { url, at: '2026-09-10T00:00:00Z' });
  const watch = subscribe(repo, start.id, start.sequence);
  const repeatInitial = await sourceSnapshot(db, repo, initial, { url, at: '2026-09-11T00:00:00Z' });
  const late = await sourceSnapshot(db, repo, changed, { url, at: '2026-09-02T00:00:00Z' });
  const repeatChanged = await sourceSnapshot(db, repo, changed, { url, at: '2026-09-12T00:00:00Z' });
  const next = await sourceSnapshot(db, repo, final, { url, at: '2026-09-01T00:00:00Z' });
  const repeatFinal = await sourceSnapshot(db, repo, final, { url, at: '2026-09-13T00:00:00Z' });

  const firstPair = {
    from: expectedObservation(repeatInitial, initial),
    to: expectedObservation(late, changed),
  };
  const secondPair = {
    from: expectedObservation(repeatChanged, changed),
    to: expectedObservation(next, final),
  };
  assert.notEqual(repeatInitial.receipt.id, start.receipt.id);
  assert.notEqual(repeatChanged.receipt.id, late.receipt.id);
  assert.ok(late.receipt.fetchedAt > next.receipt.fetchedAt);

  const first = repo.watches.batch(owner, watch.id, 1);
  assert.deepEqual(first, {
    watch, entries: [firstPair], latestSequence: repeatFinal.sequence,
    checksSinceReview: 5, changesSinceReview: 2, through: late.sequence, hasMore: true,
  });
  assert.deepEqual(repo.watches.batch(owner, watch.id, 1), first);
  assert.deepEqual(repo.watches.get(owner, watch.id), watch);

  const reviewed = repo.watches.update(owner, watch.id, { revision: watch.revision, through: first.through });
  assert.equal(reviewed.reviewedThrough, late.sequence);
  const second = repo.watches.batch(owner, watch.id, 1);
  assert.deepEqual(second, {
    watch: reviewed, entries: [secondPair], latestSequence: repeatFinal.sequence,
    checksSinceReview: 3, changesSinceReview: 1, through: repeatFinal.sequence, hasMore: false,
  });
  assert.deepEqual(repo.watches.get(owner, watch.id), reviewed);
});

// Seed inconsistent retained data in the isolated fixture without altering any existing row.
async function inconsistentObservation(
  { db, repo }: ReturnType<typeof harness>, base: Snapshot, label: string, valueJson: string,
) {
  const value = { fixture: label };
  const contentHash = referenceHash(base.id, value);
  const recordId = `reference-${contentHash}`;
  const receipt = await repo.receipt(base.jobId, 'pubchem', url, 200,
    Buffer.from(JSON.stringify(value)), 'Fictional test fixture');
  return db.transaction(() => {
    db.prepare(`INSERT INTO substance_reference_records
      (id, substance_id, provider, kind, value_json, content_hash, receipt_id, created_at)
      VALUES (?, ?, 'pubchem', 'properties', ?, ?, ?, ?)`)
      .run(recordId, base.id, valueJson, contentHash, receipt.id, receipt.fetchedAt);
    const { lastInsertRowid } = db.prepare(`INSERT INTO substance_reference_observations
      (record_id, receipt_id, source_profile_hash, origin)
      SELECT ?, ?, profile_hash, 'recorded' FROM automation_jobs WHERE id=?`)
      .run(recordId, receipt.id, base.jobId);
    return Number(lastInsertRowid);
  })();
}

function assertRejectedBatch(repo: AutomationRepository, watch: ReturnType<typeof subscribe>, limit: number) {
  assert.throws(() => repo.watches.batch(owner, watch.id, limit), {
    constructor: SourceHistoryError,
    code: 'source_history_error',
    status: 409,
  });
  assert.deepEqual(repo.watches.get(owner, watch.id), watch);
}

test('an inconsistent before observation refuses its change page and preserves the stored cursor', async t => {
  const h = harness(t);
  const seed = await sourceSnapshot(h.db, h.repo, { fixture: 'Before-side seed' }, { url });
  const before = await inconsistentObservation(h, seed, 'Inconsistent before observation',
    JSON.stringify({ fixture: 'Different retained before content' }));
  const watch = subscribe(h.repo, seed.id, before);
  assert.equal(watch.reviewedThrough, before);
  await sourceSnapshot(h.db, h.repo, { fixture: 'Verified after observation' }, { url });

  assertRejectedBatch(h.repo, watch, 1);
});

for (const [label, valueJson] of [
  ['Inconsistent after observation', JSON.stringify({ fixture: 'Different retained after content' })],
  ['Unreadable after observation', '{"fixture":"Incomplete retained JSON"'],
]) {
  test(`${label} refuses the entire change page and preserves the stored cursor`, async t => {
    const h = harness(t);
    const start = await sourceSnapshot(h.db, h.repo, { fixture: 'After-side seed' }, { url });
    const watch = subscribe(h.repo, start.id, start.sequence);
    const verified = await sourceSnapshot(h.db, h.repo, { fixture: 'Verified first change' }, { url });
    await inconsistentObservation(h, start, label, valueJson);

    const first = h.repo.watches.batch(owner, watch.id, 1);
    assert.equal(first.entries.length, 1);
    assert.equal(first.through, verified.sequence);
    assert.equal(first.hasMore, true);
    assertRejectedBatch(h.repo, watch, 2);
  });
}

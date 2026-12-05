import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import express from 'express';
import { buildMemoryRouter } from '../../backend/watchdog_api/api/automation_routes';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { AutomationRepository } from '../../backend/watchdog_api/db/repositories/automation';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { SourceHistoryError } from '../../shared/source_history';
import { inconsistentSourceObservation, sourceSnapshot } from '../fixtures/source_history';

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

async function watchEndpoint(t: TestContext, repo: AutomationRepository) {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.principal = { id: owner, roles: ['responder'], email: null, identityProvenance: 'fixture' };
    next();
  });
  app.use('/api/memory', buildMemoryRouter(repo));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}/api/memory/watches`;
}

test('subscribing from an older history starts at the latest observation in the validated context', async t => {
  const { db, repo } = harness(t);
  const start = await sourceSnapshot(db, repo, { fixture: 'Previously opened history' }, { url });
  const { contextHash } = repo.history.contextAt(start.id, start.sequence);
  await inconsistentSourceObservation(db, repo, start, 'Older inconsistent observation', '{"fixture":"Mismatched value"}');
  const latest = await sourceSnapshot(db, repo, { fixture: 'Latest before subscribing' }, { url });
  const otherUrl = `${url}-other`;
  const other = await sourceSnapshot(db, repo, { fixture: 'Different context' }, { url: otherUrl });
  const endpoint = await watchEndpoint(t, repo);
  const subscribeAt = (hash: string) => fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ substanceId: start.id, anchor: start.sequence, contextHash: hash }),
  });
  const otherHash = repo.history.contextAt(other.id, other.sequence).contextHash;
  assert.equal((await subscribeAt(otherHash)).status, 409);
  assert.deepEqual(repo.watches.list(owner), []);

  const created = await subscribeAt(contextHash);
  assert.equal(created.status, 201);
  const { watch } = await created.json();
  assert.equal(watch.contextAnchor, start.sequence);
  assert.equal(watch.reviewedThrough, latest.sequence);
  const readBatch = async () => {
    const response = await fetch(`${endpoint}/${watch.id}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await readBatch()).entries, []);

  const next = await sourceSnapshot(db, repo, { fixture: 'First change after subscribing' }, { url });
  assert.deepEqual((await readBatch()).entries.map((entry: { from: { sequence: number }; to: { sequence: number } }) =>
    [entry.from.sequence, entry.to.sequence]), [[latest.sequence, next.sequence]]);
});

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
  const before = await inconsistentSourceObservation(h.db, h.repo, seed, 'Inconsistent before observation',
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
    await inconsistentSourceObservation(h.db, h.repo, start, label, valueJson);

    const first = h.repo.watches.batch(owner, watch.id, 1);
    assert.equal(first.entries.length, 1);
    assert.equal(first.through, verified.sequence);
    assert.equal(first.hasMore, true);
    assertRejectedBatch(h.repo, watch, 2);
  });
}

test('watch HTTP list remains available when one detail refuses an inconsistent observation', async t => {
  const { db, repo } = harness(t);
  const damaged = await sourceSnapshot(db, repo, { fixture: 'Damaged source baseline' }, { url });
  const healthyOptions = { url, cid: 999999992 };
  const healthy = await sourceSnapshot(db, repo, { fixture: 'Healthy source baseline' }, healthyOptions);
  const damagedWatch = subscribe(repo, damaged.id, damaged.sequence);
  const healthyWatch = subscribe(repo, healthy.id, healthy.sequence);
  await inconsistentSourceObservation(db, repo, damaged, 'Damaged change', '{"fixture":"Nonmatching content"}');
  const verified = await sourceSnapshot(db, repo, { fixture: 'Healthy change' }, healthyOptions);

  const app = express();
  app.use((req, _res, next) => {
    req.principal = { id: owner, roles: ['responder'], email: null, identityProvenance: 'fixture' };
    next();
  });
  app.use('/api/memory', buildMemoryRouter(repo));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = `http://127.0.0.1:${address.port}/api/memory/watches`;
    const list = await fetch(endpoint);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const { watches } = await list.json();
    assert.equal(watches.length, 2);
    for (const watch of [damagedWatch, healthyWatch]) {
      const summary = watches.find((row: { id: string }) => row.id === watch.id);
      assert.equal(summary.changesSinceReview, 1);
      assert.equal(summary.checksSinceReview, 1);
      assert.equal('entries' in summary, false);
    }

    const failed = await fetch(`${endpoint}/${damagedWatch.id}`);
    assert.equal(failed.status, 409);
    const error = await failed.json();
    assert.equal(error.error, 'source_history_error');
    assert.equal('entries' in error, false);
    assert.equal('through' in error, false);

    const passed = await fetch(`${endpoint}/${healthyWatch.id}`);
    assert.equal(passed.status, 200);
    const batch = await passed.json();
    assert.equal(batch.watch.id, healthyWatch.id);
    assert.deepEqual(batch.entries.map((entry: { to: { sequence: number } }) => entry.to.sequence), [verified.sequence]);
    assert.deepEqual(repo.watches.get(owner, damagedWatch.id), damagedWatch);
    assert.deepEqual(repo.watches.get(owner, healthyWatch.id), healthyWatch);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

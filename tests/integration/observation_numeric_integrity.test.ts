import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { ObservationRepository } from '../../backend/watchdog_api/db/repositories/data';
import { RunRepository } from '../../backend/watchdog_api/db/repositories/runs';
import archivedRun from '../../docs/history/evidence/2026-10-25-jh16/R3_faithful_export.json';
import type { Observation, QualityFlag } from '../../backend/watchdog_api/domain/observation';

let sqlite: Database.Database;
let observations: ObservationRepository;
let runId: string;
const metadata = {
  seriesId: '', entityId: 'test-entity', queryRole: 'signal', sourceId: 'test-source',
  sourceAdapterVersion: '1', retrievedAt: '2026-11-30T00:00:00Z', language: 'en',
  queryExpansionMode: 'STRICT_CANONICAL', qualityFlags: [] as const,
};

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  runMigrations(sqlite);
  const db = drizzle(sqlite);
  observations = new ObservationRepository(db);
  runId = new RunRepository(db).createRun({ runType: 'ACQUISITION', config: {} });
});
afterEach(() => sqlite.close());

test('stored zero, signed finite values and reasoned missingness retain distinct meanings', () => {
  const input: Observation[] = [
    { ...metadata, queryText: 'zero', isMissing: false, numericValue: 0 },
    { ...metadata, queryText: 'negative', isMissing: false, numericValue: -3.25 },
    { ...metadata, queryText: 'positive', isMissing: false, numericValue: 0.125 },
    { ...metadata, queryText: 'missing', isMissing: true, numericValue: null, missingReason: 'RATE_LIMITED' },
  ];
  observations.insertMany(runId, input);
  const stored = observations.getByRunId(runId);
  assert.equal(stored.length, input.length);
  for (const original of input) {
    const row = stored.find(entry => entry.queryText === original.queryText);
    assert.ok(row);
    assert.ok(row.seriesId);
    assert.equal(row.isMissing, original.isMissing);
    assert.equal(row.numericValue, original.numericValue);
    assert.equal(row.missingReason, original.missingReason);
  }
});

test('all present counts in the retained JH16 faithful export survive a repository round trip', () => {
  const readings = archivedRun.observations.map(row => {
    assert.equal(row.is_missing, false);
    return {
      seriesId: '', entityId: row.entity_id, queryRole: row.query_role, queryText: row.query_text,
      sourceId: archivedRun.run.source_id, providerId: row.provider_id, retrievedAt: row.retrieved_at,
      sourceAdapterVersion: 'unknown', language: 'unknown', queryExpansionMode: 'unknown',
      qualityFlags: row.quality_flags as QualityFlag[], isMissing: false as const, numericValue: row.value_numeric,
    };
  });
  observations.insertMany(runId, readings);
  const stored = observations.getByRunId(runId);
  assert.equal(stored.length, archivedRun.observations.length);
  for (const original of archivedRun.observations) {
    const row = stored.find(entry => entry.entityId === original.entity_id && entry.queryRole === original.query_role);
    assert.ok(row);
    assert.equal(row.numericValue, original.value_numeric);
    assert.equal(row.isMissing, original.is_missing);
    assert.deepEqual(row.qualityFlags, original.quality_flags);
  }
});

test('one invalid last observation prevents every write, including new series', () => {
  const first: Observation = { ...metadata, queryText: 'first', isMissing: false, numericValue: 1 };
  const invalid = [
    ...[null, undefined, '0', false, NaN, Infinity, -Infinity].map(numericValue => ({ isMissing: false, numericValue })),
    { isMissing: true, numericValue: null, missingReason: '' },
    { isMissing: true, numericValue: null },
    { isMissing: true, numericValue: 0, missingReason: 'PARSE_FAILED' },
  ];
  for (const bad of invalid) {
    const last = { ...metadata, entityId: 'last-entity', queryText: 'last', ...bad } as unknown as Observation;
    const changes = () => sqlite.prepare('SELECT total_changes()').pluck().get();
    const before = changes();
    assert.throws(() => observations.insertMany(runId, [first, last]));
    assert.equal(changes(), before, 'no insertion should be attempted before the entire batch has been validated');
    assert.equal(sqlite.prepare('SELECT count(*) FROM series').pluck().get(), 0);
    assert.equal(sqlite.prepare('SELECT count(*) FROM observations').pluck().get(), 0);
  }
});

test('a failed database insert rolls back series created by that batch', () => {
  const reading: Observation = { ...metadata, queryText: 'a', isMissing: false, numericValue: 4 };
  assert.throws(() => observations.insertMany(runId, [reading, { ...reading, seriesId: 'absent-series' }]),
    /FOREIGN KEY/i);
  assert.equal(sqlite.prepare('SELECT count(*) FROM series').pluck().get(), 0);
  assert.equal(sqlite.prepare('SELECT count(*) FROM observations').pluck().get(), 0);
});

for (const legacy of [
  { title: 'present NULL', missing: 0, value: null, reason: null },
  { title: 'present nonnumeric SQLite text', missing: 0, value: 'unavailable', reason: null },
  { title: 'present infinity', missing: 0, value: Infinity, reason: null },
  { title: 'missing without a recorded reason', missing: 1, value: null, reason: '' },
]) {
  test(`reading a legacy ${legacy.title} observation fails and preserves the original record`, () => {
    const seriesId = observations.ensureSeries(metadata);
    sqlite.prepare(`INSERT INTO observations
      (id, series_id, run_id, retrieved_at, numeric_value, is_missing, missing_reason, created_at)
      VALUES ('old-observation', ?, ?, ?, ?, ?, ?, ?)`)
      .run(seriesId, runId, metadata.retrievedAt, legacy.value, legacy.missing, legacy.reason, metadata.retrievedAt);
    const old = sqlite.prepare("SELECT * FROM observations WHERE id='old-observation'");
    const before = old.get();
    assert.throws(() => observations.getByRunId(runId));
    assert.deepEqual(old.get(), before);
  });
}

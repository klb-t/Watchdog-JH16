import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { RunRepository } from '../../backend/watchdog_api/db/repositories/runs';
import { AcquisitionRepository } from '../../backend/watchdog_api/db/repositories/acquisition';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { OwnerPaperRepository, FrozenFetchRepository } from '../../backend/watchdog_api/db/repositories/radar_inputs';
import { frozenSearchEvidenceProvider, loadRadarEvidenceLink } from '../../backend/watchdog_api/services/radar_frozen_evidence';
import type { PaperRecord } from '../../shared/automation';

// Synthetic in-memory database and temp directory; invented papers and responses, no provider is called.
const paper = (id: string, doi: string | null): PaperRecord => ({ id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi, url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null, geography: null, receiptId: 'r', screening: { version: 'v', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false } });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-inputs-'));
  const sqlite = new Database(':memory:');
  runMigrations(sqlite);
  sqlite.pragma('foreign_keys = OFF');
  const db = drizzle(sqlite), store = new LocalFileSystemStore(dir);
  return { dir, sqlite, db, store, acquisition: new AcquisitionRepository(db, store), runs: new RunRepository(db) };
}
const done = (s: ReturnType<typeof setup>) => { s.sqlite.close(); fs.rmSync(s.dir, { recursive: true, force: true }); };

test('OwnerPaperRepository returns ALL papers of one owner (no 500 cap) and none of another owner', () => {
  const s = setup();
  try {
    const ins = s.sqlite.prepare('INSERT INTO paper_discoveries VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 620; i++) ins.run(`a${i}`, 'alice', 'arxiv', `s${i}`, `h${i}`, JSON.stringify(paper(`a${i}`, null)), 'rc', `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`);
    ins.run('b1', 'bob', 'arxiv', 's', 'h', JSON.stringify(paper('b1', null)), 'rc', '2026-01-01T00:00:00Z');
    const repo = new OwnerPaperRepository(s.sqlite);
    assert.equal(repo.allPapers('alice').length, 620);
    assert.deepEqual(repo.allPapers('bob').map(p => p.id), ['b1']);
    assert.deepEqual(repo.allPapers('nobody'), []);
  } finally { done(s); }
});

async function archive(s: ReturnType<typeof setup>, owner: string, q: string, body: string, status = 'SUCCESS') {
  const runId = s.runs.createRun({ runType: 'ACQUISITION', config: {}, ownerPrincipalId: owner });
  await s.acquisition.recordFetch({ runId, sourceId: 'serpapi_records', payload: Buffer.from(body), status, providerId: 'serpapi_google_scholar',
    provenance: { parameters: { q }, result_path: 'organic_results', status } });
}

test('frozen search evidence: owner-scoped, linked only by the configured parameter, sha verified, read-only', async () => {
  const s = setup();
  try {
    const body = JSON.stringify({ organic_results: [{ title: 'one', replication_cost: 3 }, { title: 'two' }] });
    await archive(s, 'alice', '10.1000/X', body);
    await archive(s, 'bob', '10.1000/x', JSON.stringify({ organic_results: [{ title: 'bobs' }] }));
    await archive(s, 'alice', '10.1000/other', body, 'FETCH_FAILED');
    const config = loadRadarEvidenceLink();
    const before = s.sqlite.prepare('SELECT (SELECT COUNT(*) FROM fetch_events) e,(SELECT COUNT(*) FROM raw_blobs) b').get();
    const mk = (ownerId: string) => frozenSearchEvidenceProvider({ repository: new FrozenFetchRepository(s.sqlite), store: s.store, config, ownerId });

    const mine = await mk('alice').getRecordsForPaper(paper('p1', '10.1000/x'));
    assert.equal(mine.length, 2, 'both items of alice\'s linked response; bob\'s response and the failed fetch are not used');
    assert.deepEqual(mine.map(r => r.fields.title), ['one', 'two']);
    assert.ok(mine.every(r => /^[0-9a-f]{64}$/.test(r.responseSha256) && r.contentKind === 'observation'));
    assert.deepEqual((await mk('bob').getRecordsForPaper(paper('p1', '10.1000/x'))).map(r => r.fields.title), ['bobs']);
    assert.deepEqual(await mk('alice').getRecordsForPaper(paper('p2', null)), [], 'a paper without the linked field has no evidence (explicit missing, no guess)');
    assert.deepEqual(await mk('alice').getRecordsForPaper(paper('p3', '10.1000/unrelated')), []);
    assert.deepEqual(await mk('carol').getRecordsForPaper(paper('p1', '10.1000/x')), []);
    assert.deepEqual(s.sqlite.prepare('SELECT (SELECT COUNT(*) FROM fetch_events) e,(SELECT COUNT(*) FROM raw_blobs) b').get(), before, 'reading writes nothing');
  } finally { done(s); }
});

test('frozen search evidence refuses bytes that no longer match their stored sha256', async () => {
  const s = setup();
  try {
    await archive(s, 'alice', 'k', JSON.stringify({ organic_results: [{ a: 1 }] }));
    const row = s.sqlite.prepare('SELECT object_uri FROM raw_blobs').get() as { object_uri: string };
    s.sqlite.prepare('UPDATE raw_blobs SET sha256=?').run('0'.repeat(64));
    const provider = frozenSearchEvidenceProvider({ repository: new FrozenFetchRepository(s.sqlite), store: s.store, config: { providerId: 'serpapi_google_scholar', links: [{ parameter: 'q', paperField: 'doi' }] }, ownerId: 'alice' });
    assert.ok(row.object_uri);
    await assert.rejects(provider.getRecordsForPaper(paper('p', 'k')), /sha256 mismatch/);
  } finally { done(s); }
});

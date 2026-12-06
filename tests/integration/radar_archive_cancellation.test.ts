import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import express from 'express';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { AcquisitionRepository } from '../../backend/watchdog_api/db/repositories/acquisition';
import { AutomationRepository } from '../../backend/watchdog_api/db/repositories/automation';
import { FrozenFetchRepository, OwnerPaperRepository } from '../../backend/watchdog_api/db/repositories/radar_inputs';
import { RunRepository } from '../../backend/watchdog_api/db/repositories/runs';
import { LOCAL_USER } from '../../backend/watchdog_api/domain/principal';
import { buildRadarMount } from '../../backend/watchdog_api/services/radar_wiring';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('disconnecting during an archived response stops the mounted Radar within that paper', { timeout: 10000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config', 'replication');
  fs.mkdirSync(config, { recursive: true });
  const providerId = 'fixture-search';
  fs.writeFileSync(path.join(config, 'radar_evidence_link.json'), JSON.stringify({
    providerId, links: [{ parameter: 'q', paperField: 'doi' }],
  }));
  fs.writeFileSync(path.join(config, 'radar.json'), JSON.stringify({
    enabled: true, concurrency: { maxGlobal: 1 }, queue: null,
    dimensions: [{ id: 'cost', source: { contentKind: 'observation', field: ['cost'] },
      reducer: 'mean', function: { kind: 'affine', scale: 1, offset: 0 } }],
  }));

  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  runMigrations(sqlite);
  sqlite.pragma('foreign_keys = OFF'); // Synthetic discovery receipt.
  const db = drizzle(sqlite);
  const store = new LocalFileSystemStore(path.join(root, 'objects'));
  const doi = '10.1000/radar-fixture';
  const paperId = new AutomationRepository(sqlite, store).paper(LOCAL_USER.id, {
    provider: 'arxiv', sourceId: 'fixture', title: 'Fixture paper', doi, url: 'https://example.test/fixture',
    abstract: null, authors: [], publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null,
    geography: null, receiptId: 'fixture', screening: { version: 'v', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false },
  });
  const runId = new RunRepository(db).createRun({ runType: 'ACQUISITION', config: {}, ownerPrincipalId: LOCAL_USER.id });
  const archive = new AcquisitionRepository(db, store);
  for (const cost of [3, 6, 9]) {
    await archive.recordFetch({ runId, sourceId: 'fixture', providerId, status: 'SUCCESS',
      payload: Buffer.from(JSON.stringify({ records: [{ cost }] })),
      provenance: { parameters: { q: doi }, result_path: 'records' } });
  }
  const frozen = new FrozenFetchRepository(sqlite);
  const uris = frozen.forOwner(LOCAL_USER.id, providerId).map(row => row.objectUri);
  assert.equal(new Set(uris).size, 3);

  const reads: string[] = [];
  const readingSecond = latch(), finishRead = latch(), closed = latch();
  const observedStore = {
    async get(uri: string) {
      reads.push(uri);
      const payload = await store.get(uri);
      if (reads.length === 2) {
        readingSecond.release();
        await finishRead.wait;
      }
      return payload;
    },
  };
  const app = express();
  let firstResponse: express.Response;
  app.use((req, res, next) => {
    req.principal = { ...LOCAL_USER, roles: ['researcher'] };
    if (!firstResponse) {
      firstResponse = res;
      res.once('close', closed.release);
    }
    next();
  });
  const route = '/api/replication-radar';
  app.use(route, buildRadarMount({ papers: new OwnerPaperRepository(sqlite), frozen, store: observedStore, root }));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    finishRead.release();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`;
  const client = new AbortController();
  const request = fetch(url, { signal: client.signal });
  await Promise.race([
    readingSecond.wait,
    request.then(res => assert.fail(`Radar returned HTTP ${res.status} before the second archive read`)),
  ]);
  client.abort();
  await assert.rejects(request, { name: 'AbortError' });
  await closed.wait;

  const busy = await fetch(url);
  assert.equal(busy.status, 429);
  assert.equal((await busy.json()).scope, 'global');
  assert.deepEqual(reads, uris.slice(0, 2));
  finishRead.release();

  const retry = await fetch(url);
  assert.equal(retry.status, 200);
  const { candidates, page } = await retry.json();
  assert.deepEqual(reads, [...uris.slice(0, 2), ...uris], 'only the retry reads the final response');
  assert.equal(firstResponse.headersSent, false);
  assert.equal(firstResponse.writableEnded, false);
  assert.equal(page.complete, true);
  assert.equal(page.evidence.responsesRead, 3);
  assert.equal(candidates[0].paperId, paperId);
  assert.equal(candidates[0].dimensions[0].value, 6);
});

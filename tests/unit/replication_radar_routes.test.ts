import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import shippedConfig from '../../config/replication/radar.json';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import type { PaperRecord } from '../../shared/automation';
import type { RadarConfig } from '../../shared/replication_radar';
import { buildReplicationRadarRouter } from '../../backend/watchdog_api/services/replication_radar_routes';

// Synthetic publications; the request never calls a search provider.
const syntheticPaper = (id: string): PaperRecord => ({ id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi: null, url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null, geography: null, receiptId: 'receipt', screening: { version: 'example', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false } });
const cfg: RadarConfig = { enabled: false, dimensions: [], queue: null };

async function withRouter(enabled: boolean, run: (base: string, seen: string[]) => Promise<void>) {
  const seen: string[] = [];
  const app = express();
  app.use((req, _res, next) => {
    const id = req.header('x-test-principal');
    if (id) req.principal = { id, roles: (req.header('x-test-roles') ?? 'researcher').split(','), email: null, identityProvenance: 'test' } as any;
    next();
  });
  app.use('/radar', buildReplicationRadarRouter({
    config: { ...cfg, enabled },
    repository: { papers(owner: string) { seen.push(`papers:${owner}`); return [syntheticPaper(owner)]; } },
    providerForOwner(owner: string) { seen.push(`provider:${owner}`); return { async getRecordsForPaper() { return []; } }; },
  }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/radar`, seen); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('radar route is disabled by default and does not consult the data source', async () => {
  assert.equal(shippedConfig.enabled, false);
  await withRouter(false, async (url, seen) => {
    const response = await fetch(url, { headers: { 'x-test-principal': 'alice' } });
    assert.equal(response.status, 404);
    assert.deepEqual(seen, []);
  });
});

test('enabled read-only route requires authorization and scopes papers and evidence to the requester', async () => {
  await withRouter(true, async (url, seen) => {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { 'x-test-principal': 'alice', 'x-test-roles': 'viewer' } })).status, 403);
    assert.deepEqual(seen, []);
    const response = await fetch(url, { headers: { 'x-test-principal': 'alice' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = await response.json() as { candidates: Array<{ paperId: string }> };
    assert.deepEqual(body.candidates.map(c => c.paperId), ['alice']);
    assert.deepEqual(seen, ['papers:alice', 'provider:alice']);
    const rejected = await fetch(url, { method: 'POST', headers: { 'x-test-principal': 'alice' } });
    assert.ok([404, 405].includes(rejected.status));
    assert.deepEqual(seen, ['papers:alice', 'provider:alice']);
  });
});

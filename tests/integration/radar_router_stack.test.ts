import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { RunRepository } from '../../backend/watchdog_api/db/repositories/runs';
import { AcquisitionRepository } from '../../backend/watchdog_api/db/repositories/acquisition';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { OwnerPaperRepository, FrozenFetchRepository } from '../../backend/watchdog_api/db/repositories/radar_inputs';
import { buildRadarMount } from '../../backend/watchdog_api/services/radar_wiring';
import { buildReplicationRadarRouter } from '../../backend/watchdog_api/services/replication_radar_routes';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import type { PaperRecord } from '../../shared/automation';

// The real router + real frozen-evidence adapter + real (in-memory, migrated) database. Papers, DOIs and responses are SYNTHETIC; no provider is called.
const paper = (id: string, doi: string | null): PaperRecord => ({ id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi, url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null, geography: null, receiptId: 'r', screening: { version: 'v', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false } });
const dimension = { id: 'cost', source: { field: ['replication_cost'], contentKind: 'observation' }, reducer: 'single', function: { kind: 'affine', scale: 1, offset: 0 } };
const LINK = { providerId: 'serpapi_google_scholar', links: [{ parameter: 'q', paperField: 'doi' }] };

async function stack(radar: Record<string, unknown>, run: (ctx: { get: (who?: string, query?: string, roles?: string) => Promise<{ status: number; body: any }>; sqlite: Database.Database; reads: { papers: number; frozen: number }; archive: (owner: string, q: string, body: string) => Promise<void>; addPaper: (owner: string, p: PaperRecord) => void }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-stack-'));
  fs.mkdirSync(path.join(dir, 'config', 'replication'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'replication', 'radar.json'), JSON.stringify(radar));
  fs.writeFileSync(path.join(dir, 'config', 'replication', 'radar_evidence_link.json'), JSON.stringify(LINK));
  const sqlite = new Database(':memory:'); runMigrations(sqlite); sqlite.pragma('foreign_keys = OFF');
  const db = drizzle(sqlite), store = new LocalFileSystemStore(path.join(dir, 'objects'));
  const acquisition = new AcquisitionRepository(db, store), runs = new RunRepository(db);
  const reads = { papers: 0, frozen: 0 };
  const papers = new OwnerPaperRepository(sqlite), frozen = new FrozenFetchRepository(sqlite);
  const spyPapers = Object.assign(Object.create(papers), { allPapers: (o: string) => { reads.papers++; return papers.allPapers(o); } }) as OwnerPaperRepository;
  const spyFrozen = Object.assign(Object.create(frozen), { forOwner: (o: string, p: string) => { reads.frozen++; return frozen.forOwner(o, p); } }) as FrozenFetchRepository;
  const app = express();
  app.use((req, _res, next) => { const id = req.header('x-test-principal'); if (id) req.principal = { id, roles: (req.header('x-test-roles') ?? 'researcher').split(','), email: null, identityProvenance: 'test' } as any; next(); });
  app.use('/api/replication-radar', buildRadarMount({ papers: spyPapers, frozen: spyFrozen, store, root: dir, log: () => {} }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/replication-radar`;
  const ins = sqlite.prepare('INSERT INTO paper_discoveries VALUES (?,?,?,?,?,?,?,?)');
  try {
    await run({
      sqlite, reads,
      get: async (who, query = '', roles) => { const headers: Record<string, string> = {}; if (who) headers['x-test-principal'] = who; if (roles) headers['x-test-roles'] = roles; const r = await fetch(base + query, { headers }); return { status: r.status, body: await r.json().catch(() => null) }; },
      addPaper: (owner, p) => { ins.run(p.id, owner, 'arxiv', p.sourceId, `h-${p.id}`, JSON.stringify(p), 'rc', '2026-01-01T00:00:00Z'); },
      archive: async (owner, q, body) => { const runId = runs.createRun({ runType: 'ACQUISITION', config: {}, ownerPrincipalId: owner });
        await acquisition.recordFetch({ runId, sourceId: 'serpapi_records', payload: Buffer.from(body), status: 'SUCCESS', providerId: LINK.providerId, provenance: { parameters: { q }, result_path: 'organic_results', status: 'SUCCESS' } }); },
    });
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); sqlite.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

const ENABLED = { enabled: true, dimensions: [dimension], queue: null, limits: { maxPapers: 1, maxEvidenceBytes: null, maxDurationMs: null } };

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

// Hold just one ordinary evidence read per selected owner at a known point.
// The provider deliberately lets pending I/O finish after a client disconnects.
async function admissionStack(t: TestContext, maxGlobal: number) {
  const app = express();
  const repositoryReads: string[] = [];
  const evidenceReads: string[] = [];
  const gates = new Map<string, { started: ReturnType<typeof latch>; finish: ReturnType<typeof latch>; signal?: AbortSignal; error?: Error }>();
  const makeGate = (owner: string, error?: Error) => {
    const gate = { started: latch(), finish: latch(), signal: undefined as AbortSignal | undefined, error };
    gates.set(owner, gate);
    t.after(() => gate.finish.release());
    return gate;
  };
  app.use((req, _res, next) => {
    req.principal = { id: req.header('x-test-principal')!, roles: ['researcher'], email: null, identityProvenance: 'test' } as any;
    next();
  });
  app.use('/api/replication-radar', buildReplicationRadarRouter({
    config: { enabled: true, queue: null, dimensions: [], concurrency: { maxPerOwner: 1, maxGlobal, retryAfterSeconds: 7 } },
    repository: { papers(owner) {
      repositoryReads.push(owner);
      return [paper('first', null), paper('second', null)];
    } },
    providerForOwner(owner, budget) {
      return { async getRecordsForPaper(p) {
        evidenceReads.push(`${owner}:${p.id}`);
        const gate = gates.get(owner);
        if (gate) {
          gates.delete(owner);
          gate.signal = budget.signal;
          gate.started.release();
          await gate.finish.wait;
          if (gate.error) throw gate.error;
        }
        return [];
      } };
    },
  }));
  app.use((_error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: 'test_provider_failure' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/replication-radar`;
  const get = (owner: string, signal?: AbortSignal) => fetch(url, { headers: { 'x-test-principal': owner }, signal });
  return { makeGate, get, repositoryReads, evidenceReads };
}

async function expectLimited(response: Response, scope: 'owner' | 'global') {
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '7');
  const body = await response.json();
  assert.equal(body.error, 'radar_concurrency_limit');
  assert.equal(body.scope, scope);
  assert.equal(body.retryAfterSeconds, 7);
}

test('HTTP admission limits active requests per owner and globally before reading any paper', { timeout: 5000 }, async t => {
  const ctx = await admissionStack(t, 2);
  const alice = ctx.makeGate('alice');
  const first = ctx.get('alice');
  await alice.started.wait;
  await expectLimited(await ctx.get('alice'), 'owner');
  const bob = ctx.makeGate('bob');
  const second = ctx.get('bob');
  await bob.started.wait;
  await expectLimited(await ctx.get('charlie'), 'global');
  assert.deepEqual(ctx.repositoryReads, ['alice', 'bob']);
  assert.deepEqual(ctx.evidenceReads, ['alice:first', 'bob:first']);
  bob.finish.release();
  assert.equal((await second).status, 200);
  assert.equal((await ctx.get('charlie')).status, 200);
  alice.finish.release();
  assert.equal((await first).status, 200);
  assert.equal((await ctx.get('alice')).status, 200);
});

test('a provider error releases the owner and global HTTP admission slots', { timeout: 5000 }, async t => {
  const ctx = await admissionStack(t, 1);
  const gate = ctx.makeGate('alice', new Error('test read failed'));
  const request = ctx.get('alice');
  await gate.started.wait;
  gate.finish.release();
  assert.equal((await request).status, 500);
  assert.equal((await ctx.get('alice')).status, 200);
});

test('a disconnected request stops before the next paper and holds its slot until pending I/O settles', { timeout: 5000 }, async t => {
  const ctx = await admissionStack(t, 1);
  const gate = ctx.makeGate('alice');
  const client = new AbortController();
  const request = ctx.get('alice', client.signal);
  await gate.started.wait;
  assert.ok(gate.signal);
  const cancelled = once(gate.signal, 'abort', { signal: AbortSignal.timeout(3000) });
  const disconnected = assert.rejects(request, { name: 'AbortError' });
  client.abort();
  await Promise.all([cancelled, disconnected]);
  await expectLimited(await ctx.get('bob'), 'global');
  assert.deepEqual(ctx.repositoryReads, ['alice']);
  gate.finish.release();
  assert.equal((await ctx.get('bob')).status, 200);
  assert.deepEqual(ctx.evidenceReads, ['alice:first', 'bob:first', 'bob:second']);
  assert.equal((await ctx.get('alice')).status, 200);
});

test('disabled radar: 404 for everyone and not a single paper or archive row is read', async () => {
  await stack({ ...ENABLED, enabled: false }, async ctx => {
    ctx.addPaper('alice', paper('p1', '10.1000/x'));
    assert.equal((await ctx.get('alice')).status, 404);
    assert.equal((await ctx.get()).status, 404);
    assert.deepEqual(ctx.reads, { papers: 0, frozen: 0 });
  });
});

test('enabled radar: the capability gate holds and the queue is scoped to the signed-in owner with traceable provenance', async () => {
  await stack(ENABLED, async ctx => {
    ctx.addPaper('alice', paper('p1', '10.1000/x')); ctx.addPaper('bob', paper('b1', '10.1000/x'));
    await ctx.archive('alice', '10.1000/X', JSON.stringify({ organic_results: [{ title: 'one', replication_cost: 3 }, { title: 'two' }] }));
    await ctx.archive('bob', '10.1000/x', JSON.stringify({ organic_results: [{ title: 'bobs', replication_cost: 99 }] }));
    assert.equal((await ctx.get()).status, 401);
    assert.equal((await ctx.get('alice', '', 'viewer')).status, 403);
    assert.deepEqual(ctx.reads, { papers: 0, frozen: 0 }, 'refused requests read nothing');
    const before = ctx.sqlite.prepare('SELECT (SELECT COUNT(*) FROM fetch_events) e,(SELECT COUNT(*) FROM raw_blobs) b,(SELECT COUNT(*) FROM replication_radar_snapshots) s').get();
    const { status, body } = await ctx.get('alice');
    assert.equal(status, 200);
    assert.deepEqual(body.candidates.map((c: any) => c.paperId), ['p1']);
    const cost = body.candidates[0].dimensions[0];
    assert.equal(cost.status, 'observed'); assert.equal(cost.value, 3, 'alice\'s response, not bob\'s 99');
    assert.equal(cost.provenance.length, 1); assert.match(cost.provenance[0].responseSha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(cost.provenance[0].field, ['replication_cost']);
    assert.equal(body.page.complete, true); assert.equal(body.page.totalPapers, 1); assert.equal(body.page.rankingScope, 'this_page_only');
    assert.deepEqual(ctx.sqlite.prepare('SELECT (SELECT COUNT(*) FROM fetch_events) e,(SELECT COUNT(*) FROM raw_blobs) b,(SELECT COUNT(*) FROM replication_radar_snapshots) s').get(), before, 'a GET writes nothing');
    assert.deepEqual((await ctx.get('bob')).body.candidates[0].dimensions[0].value, 99);
  });
});

test('enabled radar: a paper without a linked archived response is explicit missing data; pages walk every paper once via the cursor', async () => {
  await stack(ENABLED, async ctx => {   // maxPapers = 1
    ctx.addPaper('alice', paper('p1', '10.1000/x')); ctx.addPaper('alice', paper('p2', null)); ctx.addPaper('alice', paper('p3', '10.1000/none'));
    await ctx.archive('alice', '10.1000/x', JSON.stringify({ organic_results: [{ replication_cost: 5 }] }));
    const seen: Array<[string, string]> = []; let after: string | null = null;
    for (let i = 0; i < 5; i++) {
      const { status, body } = await ctx.get('alice', after ? `?after=${after}` : '');
      assert.equal(status, 200);
      for (const c of body.candidates) seen.push([c.paperId, c.dimensions[0].status]);
      if (body.page.complete) break;
      assert.equal(body.page.stopReason, 'page_limit'); after = body.page.nextAfter;
    }
    assert.deepEqual(seen, [['p1', 'observed'], ['p2', 'missing'], ['p3', 'missing']]);
  });
});

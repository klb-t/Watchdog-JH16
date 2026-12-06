import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import type { PaperRecord } from '../../shared/automation';
import type { RadarConfig, RadarEvidenceProvider, RadarLimits } from '../../shared/replication_radar';
import { buildReplicationRadarRouter } from '../../backend/watchdog_api/services/replication_radar_routes';
import { buildReplicationRadar } from '../../backend/watchdog_api/services/replication_radar';
import { RadarBudgetError } from '../../backend/watchdog_api/services/radar_budget';

// Synthetic papers and evidence only; no provider is called.
const paper = (id: string): PaperRecord => ({ id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi: null, url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null, geography: null, receiptId: 'receipt', screening: { version: 'example', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false } });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i).padStart(3, '0')}`);
const cfg = (limits?: RadarLimits): RadarConfig => ({ enabled: true, dimensions: [], queue: null, ...(limits ? { limits } : {}) });

async function withRouter(options: { papers: string[]; limits?: RadarLimits; provider?: (budget: { maxEvidenceBytes: number | null }) => RadarEvidenceProvider; now?: () => number }, run: (get: (query?: string) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const app = express();
  app.use((req, _res, next) => { req.principal = { id: 'alice', roles: ['researcher'], email: null, identityProvenance: 'test' } as any; next(); });
  app.use('/radar', buildReplicationRadarRouter({
    config: cfg(options.limits), now: options.now,
    repository: { papers: () => options.papers.map(paper).reverse() },
    providerForOwner: (_owner, budget) => options.provider?.(budget) ?? { async getRecordsForPaper() { return []; } },
  }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/radar`;
  try { await run(async (query = '') => { const r = await fetch(base + query); return { status: r.status, body: await r.json() }; }); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('no limits: one complete page with explicit page information', async () => {
  await withRouter({ papers: ids(5) }, async get => {
    const { status, body } = await get();
    assert.equal(status, 200);
    assert.equal(body.candidates.length, 5);
    assert.equal(body.page.complete, true); assert.equal(body.page.nextAfter, null); assert.equal(body.page.stopReason, null);
    assert.equal(body.page.totalPapers, 5); assert.equal(body.page.rankingScope, 'this_page_only');
  });
});

test('page size: configured maximum applies, a request may ask for less, cursor walks every paper exactly once', async () => {
  await withRouter({ papers: ids(7), limits: { maxPapers: 3, maxEvidenceBytes: null, maxDurationMs: null } }, async get => {
    const seen: string[] = [];
    let after: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const { body } = await get(after ? `?after=${after}` : '');
      seen.push(...body.candidates.map((c: any) => c.paperId));
      if (body.page.complete) { assert.equal(body.page.nextAfter, null); break; }
      assert.equal(body.page.stopReason, 'page_limit');
      after = body.page.nextAfter;
    }
    assert.deepEqual(seen, ids(7));
    const asked = await get('?limit=2');
    assert.equal(asked.body.candidates.length, 2);
    assert.equal(asked.body.page.remainingPapers, 5);
    assert.equal((await get('?limit=50')).body.candidates.length, 3, 'a request cannot exceed the configured maximum');
    assert.equal((await get('?limit=0')).status, 400);
    assert.equal((await get('?limit=abc')).status, 400);
    assert.equal((await get('?after=a&after=b')).status, 400);
  });
});

test('time budget: the answer is partial, says why, and continues from the next paper', async () => {
  let t = 0;
  await withRouter({ papers: ids(6), limits: { maxPapers: null, maxEvidenceBytes: null, maxDurationMs: 25 }, now: () => t,
    provider: () => ({ async getRecordsForPaper() { t += 10; return []; } }) }, async get => {
    const { body } = await get();
    assert.deepEqual(body.candidates.map((c: any) => c.paperId), ['p000', 'p001', 'p002'], '3 x 10 ms spent, 30 > 25: stop before the 4th');
    assert.equal(body.page.complete, false); assert.equal(body.page.stopReason, 'time_budget');
    assert.equal(body.page.nextAfter, body.candidates[body.candidates.length - 1].paperId);
    assert.equal(body.page.processedPapers + body.page.remainingPapers, 6);
    assert.equal(body.stoppedBefore.reason, 'time_budget');
  });
});

test('evidence budget: partial on a later paper, 413 with the paper id when the first paper alone is over', async () => {
  const mk = (overFrom: number) => (budget: { maxEvidenceBytes: number | null }): RadarEvidenceProvider => {
    assert.equal(budget.maxEvidenceBytes, 1000, 'the configured byte budget reaches the provider');
    let calls = 0;
    return { async getRecordsForPaper() { if (++calls > overFrom) throw new RadarBudgetError('evidence_bytes_budget'); return []; }, usage: () => ({ indexedResponses: 9, responsesRead: calls, evidenceBytes: 10 * calls }) };
  };
  const limits = { maxPapers: null, maxEvidenceBytes: 1000, maxDurationMs: null };
  await withRouter({ papers: ids(5), limits, provider: mk(2) }, async get => {
    const { status, body } = await get();
    assert.equal(status, 200);
    assert.deepEqual(body.candidates.map((c: any) => c.paperId), ['p000', 'p001']);
    assert.equal(body.page.stopReason, 'evidence_bytes_budget'); assert.equal(body.page.complete, false); assert.equal(body.page.nextAfter, 'p001');
    assert.equal(body.page.evidence.evidenceBytes, 30, 'usage is reported');
  });
  await withRouter({ papers: ids(5), limits, provider: mk(0) }, async get => {
    const { status, body } = await get('?after=p001');
    assert.equal(status, 413);
    assert.equal(body.error, 'radar_paper_evidence_over_budget'); assert.equal(body.paperId, 'p002');
  });
});

test('engine: stop hook and budget error end a run before a later paper, never half-processing it; invalid limits are rejected', async () => {
  const provider: RadarEvidenceProvider = { async getRecordsForPaper(p) { if (p.id === 'p002') throw new RadarBudgetError('evidence_bytes_budget'); return []; } };
  const r = await buildReplicationRadar(ids(4).map(paper), provider, cfg());
  assert.deepEqual(r.candidates.map(c => c.paperId), ['p000', 'p001']);
  assert.deepEqual(r.stoppedBefore, { paperId: 'p002', reason: 'evidence_bytes_budget' });
  const full = await buildReplicationRadar(ids(2).map(paper), { async getRecordsForPaper() { return []; } }, cfg());
  assert.equal(r.sha256, full.sha256, 'the hash covers exactly the processed papers');
  assert.equal(full.stoppedBefore, undefined);
  await assert.rejects(() => buildReplicationRadar([], { async getRecordsForPaper() { return []; } }, cfg({ maxPapers: 0, maxEvidenceBytes: null, maxDurationMs: null })), /Invalid radar limits/);
  const single = await buildReplicationRadar(ids(1).map(paper), { async getRecordsForPaper() { return []; } }, cfg(), { stopReason: () => 'time_budget' });
  assert.equal(single.candidates.length, 1, 'the first paper is always processed, so every page makes progress');
  assert.equal(single.stoppedBefore, undefined);
});

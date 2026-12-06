import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { frozenSearchEvidenceProvider, type RadarEvidenceLink } from '../../backend/watchdog_api/services/radar_frozen_evidence';
import { RadarBudgetError } from '../../backend/watchdog_api/services/radar_budget';
import type { FrozenFetchRepository, FrozenFetchRow } from '../../backend/watchdog_api/db/repositories/radar_inputs';
import type { PaperRecord } from '../../shared/automation';

// ALL data below is SYNTHETIC (invented DOIs and responses); no provider is called and no database is used.
const paper = (id: string, doi: string | null): PaperRecord => ({ id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi, url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null, geography: null, receiptId: 'r', screening: { version: 'v', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false } });
const link: RadarEvidenceLink = { providerId: 'serpapi_google_scholar', links: [{ parameter: 'q', paperField: 'doi' }] };

function synthetic(rowCount: number, linkedEvery = 1) {
  const reads = { metadata: 0, forOwner: 0, get: 0 };
  const payload = Buffer.from(JSON.stringify({ organic_results: [{ title: 't', replication_cost: 3 }, { title: 'u' }] }));
  const sha = createHash('sha256').update(payload).digest('hex');
  const rows: FrozenFetchRow[] = [];
  for (let i = 0; i < rowCount; i++) {
    const meta = JSON.stringify({ parameters: { q: i % linkedEvery === 0 ? `10.1000/D${i}` : `no-paper-${i}` }, result_path: 'organic_results' });
    rows.push({ eventId: `e${i}`, status: 'SUCCESS', sha256: sha, objectUri: `obj/${i}`,
      get metadataJson() { reads.metadata++; return meta; } });
  }
  const repository = { forOwner() { reads.forOwner++; return rows; } } as unknown as FrozenFetchRepository;
  const store = { async get() { reads.get++; return payload; } };
  return { reads, repository, store, payload };
}

test('v3 cost: 2 000 papers x 4 000 responses parse each metadata once, read each linked response once, in seconds', async () => {
  const s = synthetic(4000, 2);   // rows 0,2,4.. are linked to paper D<i>; odd rows are distractors
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store: s.store, config: link, ownerId: 'alice' });
  const started = Date.now();
  let total = 0;
  for (let i = 0; i < 2000; i++) total += (await provider.getRecordsForPaper(paper(`p${i}`, `10.1000/D${i * 2}`))).length;
  const elapsed = Date.now() - started;
  assert.equal(total, 2000 * 2, 'two items from each paper\'s own response');
  assert.equal(s.reads.forOwner, 1, 'one query per provider');
  assert.equal(s.reads.metadata, 4000, 'every metadata JSON is parsed exactly once, not once per paper-response pair (8 000 000)');
  assert.equal(s.reads.get, 2000, 'each linked response is fetched once; distractors never');
  assert.ok(elapsed < 10_000, `took ${elapsed} ms`);
  assert.equal(provider.usage!().responsesRead, 2000);
  assert.equal(provider.usage!().evidenceBytes, 2000 * s.payload.length);
  assert.equal(provider.usage!().indexedResponses, 4000);
});

test('v3 cost: a response linked from several papers or links is fetched, verified and parsed once; order and ids are unchanged', async () => {
  const s = synthetic(3);
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store: s.store, config: link, ownerId: 'alice' });
  const a = await provider.getRecordsForPaper(paper('p1', ' 10.1000/d1 '));
  const b = await provider.getRecordsForPaper(paper('p2', '10.1000/D1'));
  assert.deepEqual(a.map(r => r.id), ['e1:0', 'e1:1']);
  assert.deepEqual(b, a);
  assert.equal(s.reads.get, 1);
  assert.deepEqual(await provider.getRecordsForPaper(paper('p3', null)), []);
  assert.deepEqual(await provider.getRecordsForPaper(paper('p4', '10.1000/D99')), []);
});

test('v3 memory budget: crossing maxEvidenceBytes throws RadarBudgetError before the bytes are kept', async () => {
  const s = synthetic(10);
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store: s.store, config: link, ownerId: 'alice', maxEvidenceBytes: s.payload.length * 3 + 1 });
  for (let i = 0; i < 3; i++) assert.equal((await provider.getRecordsForPaper(paper(`p${i}`, `10.1000/D${i}`))).length, 2);
  await assert.rejects(() => provider.getRecordsForPaper(paper('p3', '10.1000/D3')), (e: any) => e instanceof RadarBudgetError && e.reason === 'evidence_bytes_budget');
  assert.equal(provider.usage!().evidenceBytes, s.payload.length * 3, 'the over-budget response was not counted or kept');
  assert.equal((await provider.getRecordsForPaper(paper('again', '10.1000/D0'))).length, 2, 'already read responses stay available');
});

test('v3 integrity: a response whose bytes differ from the stored sha256 is still a loud error', async () => {
  const s = synthetic(1);
  const bad = { ...s.store, async get() { return Buffer.from('{"organic_results":[]}'); } };
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store: bad, config: link, ownerId: 'alice' });
  await assert.rejects(() => provider.getRecordsForPaper(paper('p', '10.1000/D0')), /sha256 mismatch/);
});

test('a request already cancelled leaves the frozen index and objects unread', async () => {
  const s = synthetic(1);
  const signal = AbortSignal.abort();
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store: s.store, config: link, ownerId: 'alice', signal });

  await assert.rejects(() => provider.getRecordsForPaper(paper('p', '10.1000/D0')), error => error === signal.reason);
  assert.deepEqual(s.reads, { metadata: 0, forOwner: 0, get: 0 });
});

test('cancellation during an object read discards its bytes before decoding and skips the next linked response', async t => {
  const s = synthetic(2);
  const controller = new AbortController();
  const reads: string[] = [];
  const decode = t.mock.method(s.payload, 'toString');
  const store = {
    async get(uri: string) {
      reads.push(uri);
      // The local filesystem store returns an already-resolved promise. A socket
      // close is delivered by the event loop, after the read's microtasks.
      setImmediate(() => controller.abort());
      return s.payload;
    },
  };
  // Both archived queries match this paper, through its DOI and its source ID respectively.
  const config: RadarEvidenceLink = { ...link, links: [...link.links, { parameter: 'q', paperField: 'sourceId' }] };
  const provider = frozenSearchEvidenceProvider({ repository: s.repository, store, config, ownerId: 'alice', signal: controller.signal });

  await assert.rejects(() => provider.getRecordsForPaper(paper('10.1000/D1', '10.1000/D0')), error => error === controller.signal.reason);
  assert.deepEqual(reads, ['obj/0']);
  assert.equal(decode.mock.callCount(), 0);
});

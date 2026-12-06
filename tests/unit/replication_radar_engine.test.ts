import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PaperRecord } from '../../shared/automation';
import type { RadarConfig, RadarEvidenceRecord } from '../../shared/replication_radar';
import { buildReplicationRadar } from '../../backend/watchdog_api/services/replication_radar';

// Synthetic records: no live search or scientific result is represented here.
const paper = (id: string): PaperRecord => ({
  id, provider: 'arxiv', sourceId: id, title: `Synthetic ${id}`, abstract: null,
  authors: [], doi: null, url: `https://example.test/${id}`, publishedAt: null,
  updatedAt: null, categories: [], sourceLanguage: null, geography: null,
  receiptId: `receipt-${id}`, screening: { version: 'example', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false },
});
const record = (id: string, fields: Record<string, unknown>, contentKind: 'observation' | 'inference' = 'observation'): RadarEvidenceRecord => ({
  id, responseSha256: (id === 'r1' ? 'a' : 'b').repeat(64), contentKind, fields,
});
const dimension = (id: string, field = id) => ({
  id, reducer: 'mean' as const, source: { field: [field], contentKind: 'observation' as const },
  function: { kind: 'affine' as const, scale: 1, offset: 0 },
});
const config = (dimensions: RadarConfig['dimensions']): RadarConfig => ({ enabled: false, dimensions, queue: null });
const provider = (records: Record<string, RadarEvidenceRecord[]>) => ({
  async getRecordsForPaper(p: PaperRecord) { return records[p.id] ?? []; },
});

test('observed values retain their frozen field and uncertainty', async () => {
  const result = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: { value: 0.4, lower: 0.2, upper: 0.7 } })] }), config([dimension('x')]));
  const feature = result.candidates[0].dimensions[0];
  assert.equal(feature.status, 'observed');
  assert.equal(feature.value, 0.4);
  assert.deepEqual(feature.uncertainty, { lower: 0.2, upper: 0.7 });
  assert.deepEqual(feature.provenance, [{ recordId: 'r1', responseSha256: 'a'.repeat(64), field: ['x'] }]);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
});

test('missing evidence is distinct from a measured zero and inference is not an observation', async () => {
  const result = await buildReplicationRadar([paper('empty'), paper('zero'), paper('inferred')], provider({
    zero: [record('r1', { x: 0 })], inferred: [record('r2', { x: 7 }, 'inference')],
  }), config([dimension('x')]));
  const get = (id: string) => result.candidates.find(c => c.paperId === id)!.dimensions[0];
  assert.equal(get('zero').value, 0);
  assert.equal(get('zero').status, 'observed');
  for (const id of ['empty', 'inferred']) {
    assert.equal(get(id).status, 'missing');
    assert.equal(get(id).value, null);
    assert.equal(get(id).uncertainty, null);
    assert.deepEqual(get(id).provenance, []);
  }
});

test('queue and hash do not change under permutations of publications and evidence', async () => {
  const papers = [paper('a'), paper('b'), paper('c')];
  const records = { a: [record('r1', { x: 0.2 }), record('r2', { x: 0.8 })], b: [record('r1', { x: 0.6 })], c: [] };
  const cfg = config([dimension('x')]);
  const reference = await buildReplicationRadar(papers, provider(records), cfg);
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const permuted = await buildReplicationRadar(order.map(i => papers[i]), provider({ ...records, a: [...records.a].reverse() }), cfg);
    assert.deepEqual(permuted.candidates, reference.candidates);
    assert.equal(permuted.sha256, reference.sha256);
  }
});

test('an open number of dimensions, including one and a hundred, retains the full vector', async () => {
  for (const count of [1, 100]) {
    const dimensions = Array.from({ length: count }, (_, i) => dimension(`d${i}`, `f${i}`));
    const fields = Object.fromEntries(dimensions.map((_, i) => [`f${i}`, i / 100]));
    const result = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', fields)] }), config(dimensions));
    assert.equal(result.candidates[0].dimensions.length, count);
    for (let i = 0; i < count; i++) {
      const feature = result.candidates[0].dimensions.find(d => d.id === `d${i}`)!;
      assert.equal(feature.value, i / 100);
      assert.deepEqual(feature.provenance[0].field, [`f${i}`]);
    }
  }
});

test('configuration and evidence changes alter the reproducibility hash', async () => {
  const base = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: 1 })] }), config([dimension('x')]));
  const changedEvidence = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: 2 })] }), config([dimension('x')]));
  const changedConfig = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: 1 })] }), config([{ ...dimension('x'), function: { kind: 'affine', scale: 2, offset: 0 } }]));
  assert.notEqual(base.sha256, changedEvidence.sha256);
  assert.notEqual(base.sha256, changedConfig.sha256);
});

test('the optional ratio view does not turn a missing or zero denominator into a priority', async () => {
  const cfg: RadarConfig = { enabled: false, dimensions: [dimension('benefit'), dimension('effort')],
    queue: { kind: 'weighted_ratio', numerator: [{ dimension: 'benefit', weight: 2 }], denominator: 'effort' } };
  const result = await buildReplicationRadar([paper('ok'), paper('missing'), paper('zero')], provider({
    ok: [record('r1', { benefit: 0.6, effort: 2 })],
    missing: [record('r1', { benefit: 0.6 })], zero: [record('r1', { benefit: 0.6, effort: 0 })],
  }), cfg);
  const get = (id: string) => result.candidates.find(c => c.paperId === id)!;
  assert.equal(get('ok').score?.value, 0.6);
  assert.equal(get('missing').score?.value, null);
  assert.equal(get('zero').score?.value, null);
  assert.equal(get('missing').dimensions.find(d => d.id === 'effort')?.status, 'missing');
});

test('affine parameters propagate interval bounds, including a negative scale', async () => {
  const d = { ...dimension('x'), function: { kind: 'affine' as const, scale: -2, offset: 3 } };
  const result = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: { value: 1, lower: 0.5, upper: 2 } })] }), config([d]));
  assert.equal(result.candidates[0].dimensions[0].value, 1);
  assert.deepEqual(result.candidates[0].dimensions[0].uncertainty, { lower: -1, upper: 2 });
});

test('single requires unambiguous evidence while mean must be explicitly selected', async () => {
  const records = provider({ p: [record('r1', { x: 1 }), record('r2', { x: 3 })] });
  const one = { ...dimension('x'), reducer: 'single' as const };
  await assert.rejects(() => buildReplicationRadar([paper('p')], records, config([one])), /exactly one/);
  const result = await buildReplicationRadar([paper('p')], records, config([dimension('x')]));
  assert.equal(result.candidates[0].dimensions[0].value, 2);
  assert.equal(result.candidates[0].dimensions[0].provenance.length, 2);
});

test('a denominator interval containing zero makes the ratio unavailable', async () => {
  const cfg: RadarConfig = { enabled: false, dimensions: [dimension('a'), dimension('b')],
    queue: { kind: 'weighted_ratio', numerator: [{ dimension: 'a', weight: 1 }], denominator: 'b' } };
  const result = await buildReplicationRadar([paper('p')], provider({
    p: [record('r1', { a: { value: 2, lower: 1, upper: 3 }, b: { value: 1, lower: -1, upper: 2 } })],
  }), cfg);
  assert.deepEqual(result.candidates[0].score, { value: null, uncertainty: null });
});

test('invalid intervals and duplicate identities fail visibly', async () => {
  const cfg = config([dimension('x')]);
  await assert.rejects(() => buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: { value: 1, lower: 2, upper: 3 } })] }), cfg));
  await assert.rejects(() => buildReplicationRadar([paper('p'), paper('p')], provider({}), cfg));
  await assert.rejects(() => buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: 1 }), record('r1', { x: 1 })] }), cfg));
});

test('a configured model-inference source is reserved and contributes no computed value', async () => {
  const d = { ...dimension('x'), source: { field: ['x'], contentKind: 'inference' as const } };
  const result = await buildReplicationRadar([paper('p')], provider({ p: [record('r1', { x: 4 }, 'inference')] }), config([d]));
  assert.equal(result.candidates[0].dimensions[0].status, 'missing');
  assert.equal(result.candidates[0].dimensions[0].sourceKind, 'inference');
  assert.equal(result.candidates[0].dimensions[0].value, null);
});

test('the configured ratio orders scored candidates ahead of missing scores', async () => {
  const cfg: RadarConfig = { enabled: false, dimensions: [dimension('a'), dimension('b')],
    queue: { kind: 'weighted_ratio', numerator: [{ dimension: 'a', weight: 1 }], denominator: 'b' } };
  const result = await buildReplicationRadar([paper('missing'), paper('low'), paper('high')], provider({
    low: [record('r1', { a: 1, b: 4 })], high: [record('r1', { a: 2, b: 1 })],
  }), cfg);
  assert.deepEqual(result.candidates.map(c => c.paperId), ['high', 'low', 'missing']);
});

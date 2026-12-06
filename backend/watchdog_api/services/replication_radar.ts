import { createHash } from 'node:crypto';
import type { PaperRecord } from '../../../shared/automation';
import type { RadarCandidate, RadarConfig, RadarDimension, RadarEvidenceProvider, RadarEvidenceRecord, RadarInterval, RadarResult, RadarStopReason } from '../../../shared/replication_radar';
import { RadarBudgetError } from './radar_budget';

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Canonical JSON also rejects values which cannot be frozen and faithfully replayed. */
function canonical(value: unknown, ancestors = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (finite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || value === null || ancestors.has(value)) throw new Error('Radar input must be finite, acyclic JSON');
  const object = value as object;
  if (!Array.isArray(object) && Object.getPrototypeOf(object) !== Object.prototype && Object.getPrototypeOf(object) !== null) throw new Error('Radar input must be plain JSON');
  ancestors.add(object);
  const result = Array.isArray(value)
    ? '[' + Array.from(value, v => canonical(v, ancestors)).join(',') + ']'
    : '{' + Object.keys(value).sort(compare).map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key], ancestors)).join(',') + '}';
  ancestors.delete(object);
  return result;
}

function validateConfig(config: RadarConfig): void {
  if (!config || typeof config.enabled !== 'boolean' || !Array.isArray(config.dimensions)) throw new Error('Invalid radar configuration');
  const ids = new Set<string>();
  for (const d of config.dimensions) {
    if (!d || typeof d.id !== 'string' || !d.id || ids.has(d.id) || !d.source || !Array.isArray(d.source.field) || !d.source.field.length || d.source.field.some(p => typeof p !== 'string' || !p) || !['observation', 'inference'].includes(d.source.contentKind) || !['single', 'mean'].includes(d.reducer) || !d.function || d.function.kind !== 'affine' || !finite(d.function.scale) || !finite(d.function.offset)) throw new Error('Invalid radar dimension');
    ids.add(d.id);
  }
  if (config.limits !== undefined) {
    const l = config.limits as unknown as Record<string, unknown>;
    if (!l || typeof l !== 'object' || ['maxPapers', 'maxEvidenceBytes', 'maxDurationMs'].some(k => l[k] !== null && !(typeof l[k] === 'number' && Number.isInteger(l[k]) && (l[k] as number) > 0))) throw new Error('Invalid radar limits');
  }
  if (config.queue !== null) {
    const q = config.queue;
    if (!q || q.kind !== 'weighted_ratio' || !Array.isArray(q.numerator) || !q.numerator.length || !ids.has(q.denominator) || q.numerator.some(n => !n || !ids.has(n.dimension) || !finite(n.weight))) throw new Error('Invalid radar queue function');
  }
}

function readField(fields: Record<string, unknown>, path: string[]): unknown {
  let value: unknown = fields;
  for (const part of path) {
    if (value === null || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}
function measurement(raw: unknown): { value: number; uncertainty: RadarInterval | null } | null {
  if (finite(raw)) return { value: raw, uncertainty: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (!finite(item.value)) return null;
  const hasLower = Object.prototype.hasOwnProperty.call(item, 'lower');
  const hasUpper = Object.prototype.hasOwnProperty.call(item, 'upper');
  if (!hasLower && !hasUpper) return { value: item.value, uncertainty: null };
  if (!finite(item.lower) || !finite(item.upper) || item.lower > item.value || item.value > item.upper) throw new Error('Invalid radar uncertainty interval');
  return { value: item.value, uncertainty: { lower: item.lower, upper: item.upper } };
}
function transformInterval(interval: RadarInterval, scale: number, offset: number): RadarInterval {
  const a = interval.lower * scale + offset, b = interval.upper * scale + offset;
  if (!finite(a) || !finite(b)) throw new Error('Radar arithmetic overflow');
  return { lower: Math.min(a, b), upper: Math.max(a, b) };
}
function dimension(config: RadarConfig['dimensions'][number], records: RadarEvidenceRecord[]): RadarDimension {
  const samples: Array<{value: number; uncertainty: RadarInterval | null; record: RadarEvidenceRecord}> = [];
  // Model inference is a reserved source, never an observation or a numerical input.
  if (config.source.contentKind === 'observation') for (const record of records) {
    if (record.contentKind !== 'observation') continue;
    const m = measurement(readField(record.fields, config.source.field));
    if (m) samples.push({ ...m, record });
  }
  if (!samples.length) return { id: config.id, sourceKind: config.source.contentKind, status: 'missing', value: null, uncertainty: null, provenance: [] };
  if (config.reducer === 'single' && samples.length !== 1) throw new Error('Radar dimension requires exactly one observation');
  const { scale, offset } = config.function;
  // Equal-weight averaging is the defined reducer for multiple observations; every input is retained in provenance.
  const value = samples.reduce((sum, s) => sum + s.value / samples.length, 0) * scale + offset;
  let uncertainty: RadarInterval | null = null;
  if (samples.every(s => s.uncertainty !== null)) {
    const mean = samples.reduce((acc, s) => ({ lower: acc.lower + s.uncertainty!.lower / samples.length, upper: acc.upper + s.uncertainty!.upper / samples.length }), { lower: 0, upper: 0 });
    uncertainty = transformInterval(mean, scale, offset);
  }
  if (!finite(value)) throw new Error('Radar arithmetic overflow');
  return { id: config.id, sourceKind: config.source.contentKind, status: 'observed', value, uncertainty, provenance: samples.map(s => ({ recordId: s.record.id, responseSha256: s.record.responseSha256, field: [...config.source.field] })) };
}
function score(dimensions: RadarDimension[], q: NonNullable<RadarConfig['queue']>): RadarCandidate['score'] {
  const byId = new Map(dimensions.map(d => [d.id, d]));
  const denominator = byId.get(q.denominator)!;
  const terms = q.numerator.map(n => ({ dimension: byId.get(n.dimension)!, weight: n.weight }));
  if (denominator.value === null || denominator.value === 0 || terms.some(t => t.dimension.value === null)) return { value: null, uncertainty: null };
  if (denominator.uncertainty && denominator.uncertainty.lower <= 0 && denominator.uncertainty.upper >= 0) return { value: null, uncertainty: null };
  const numerator = terms.reduce((sum, t) => sum + t.dimension.value! * t.weight, 0);
  const value = numerator / denominator.value;
  if (!finite(value)) throw new Error('Radar arithmetic overflow');
  let uncertainty: RadarInterval | null = null;
  if (denominator.uncertainty && terms.every(t => t.dimension.uncertainty)) {
    const d = denominator.uncertainty;
    if (!(d.lower <= 0 && d.upper >= 0)) {
      const n = terms.reduce((acc, t) => {
        const v = transformInterval(t.dimension.uncertainty!, t.weight, 0);
        return { lower: acc.lower + v.lower, upper: acc.upper + v.upper };
      }, { lower: 0, upper: 0 });
      const bounds = [n.lower / d.lower, n.lower / d.upper, n.upper / d.lower, n.upper / d.upper];
      if (bounds.some(x => !finite(x))) throw new Error('Radar arithmetic overflow');
      uncertainty = { lower: Math.min(...bounds), upper: Math.max(...bounds) };
    }
  }
  return { value, uncertainty };
}

export interface RadarRunOptions {
  /** Asked before every paper after the first of the run; a non-null answer ends the run early (partial result, stated in `stoppedBefore`). */
  stopReason?: () => RadarStopReason | null;
}

/** Only frozen inputs are read. The hash covers complete papers, records, configuration and result of the PROCESSED papers. */
export async function buildReplicationRadar(papers: PaperRecord[], provider: RadarEvidenceProvider, config: RadarConfig, options: RadarRunOptions = {}): Promise<RadarResult> {
  validateConfig(config);
  canonical(config);
  if (!Array.isArray(papers) || !provider || typeof provider.getRecordsForPaper !== 'function') throw new Error('Invalid radar input');
  const ordered = [...papers].sort((a, b) => compare(a.id, b.id));
  const seenPapers = new Set<string>();
  const inputs: Array<{ paper: PaperRecord; records: RadarEvidenceRecord[] }> = [];
  const candidates: RadarCandidate[] = [];
  let stoppedBefore: RadarResult['stoppedBefore'];
  for (const paper of ordered) {
    const early = inputs.length > 0 && options.stopReason ? options.stopReason() : null;
    if (early) { stoppedBefore = { paperId: paper?.id, reason: early }; break; }
    if (!paper || typeof paper.id !== 'string' || !paper.id || seenPapers.has(paper.id) || !paper.screening) throw new Error('Invalid or duplicate screened paper');
    seenPapers.add(paper.id);
    canonical(paper);
    let supplied: RadarEvidenceRecord[];
    try { supplied = await provider.getRecordsForPaper(paper); }
    catch (error) {
      // A budget hit on a later paper ends the run before it (that paper is not half-processed); on the first paper there is nothing to return.
      if (error instanceof RadarBudgetError && inputs.length > 0) { stoppedBefore = { paperId: paper.id, reason: error.reason }; break; }
      throw error;
    }
    if (!Array.isArray(supplied)) throw new Error('Invalid radar evidence response');
    const records = [...supplied].sort((a, b) => compare(a.id, b.id));
    const seen = new Set<string>();
    for (const record of records) {
      if (!record || typeof record.id !== 'string' || !record.id || seen.has(record.id) || typeof record.responseSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(record.responseSha256) || !['observation', 'inference'].includes(record.contentKind) || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) throw new Error('Invalid or duplicate radar evidence record');
      seen.add(record.id);
      canonical(record);
    }
    inputs.push({ paper, records });
    const dimensions = config.dimensions.map(d => dimension(d, records)).sort((a, b) => compare(a.id, b.id));
    candidates.push({ paperId: paper.id, dimensions, score: config.queue === null ? null : score(dimensions, config.queue) });
  }
  candidates.sort((a, b) => {
    const x = a.score?.value, y = b.score?.value;
    if (x == null && y != null) return 1;
    if (x != null && y == null) return -1;
    if (x != null && y != null && x !== y) return x > y ? -1 : 1;
    return compare(a.paperId, b.paperId);
  });
  const sha256 = createHash('sha256').update(canonical({ config, inputs, candidates })).digest('hex');
  return stoppedBefore ? { candidates, sha256, stoppedBefore } : { candidates, sha256 };
}

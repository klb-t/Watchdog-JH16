import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { PaperRecord } from '../../../shared/automation';
import type { RadarEvidenceProvider, RadarEvidenceRecord } from '../../../shared/replication_radar';
import type { FrozenFetchRepository, FrozenFetchRow } from '../db/repositories/radar_inputs';
import { RadarBudgetError } from './radar_budget';
import type { ObjectStore } from '../storage/object_store';

export interface RadarEvidenceLink { providerId: string; links: Array<{ parameter: string; paperField: keyof PaperRecord & string }> }
export const DEFAULT_RADAR_EVIDENCE_LINK_PATH = path.join(process.cwd(), 'config', 'replication', 'radar_evidence_link.json');
export function loadRadarEvidenceLink(file = DEFAULT_RADAR_EVIDENCE_LINK_PATH): RadarEvidenceLink {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof parsed.providerId !== 'string' || !Array.isArray(parsed.links)) throw new Error('Invalid radar evidence link configuration');
  return parsed;
}
const atPath = (obj: any, p: string): unknown => p.split('.').reduce((v, part) => v == null ? undefined : v[part], obj);

const linkKey = (parameter: string, value: string) => JSON.stringify([parameter, value.trim().toLowerCase()]);

/**
 * Owner-scoped, read-only provider of FROZEN search.records responses: bytes come from the archive and are verified against
 * their stored sha256 before use. It performs no search and writes nothing, so a GET on the radar cannot spend credits.
 *
 * Cost model (v3): papers x responses is NOT a nested loop. The first call builds, once, an index of the owner's usable
 * responses keyed by (request parameter, normalised value) - each metadata JSON is parsed exactly once - and a paper then
 * finds its responses by lookup. A response is fetched, sha-verified and parsed at most once per provider (one request),
 * however many papers link to it. `maxEvidenceBytes` bounds the bytes held for the request: reading a response that would
 * cross it throws RadarBudgetError (before the bytes are kept), which the engine turns into an explicit partial answer.
 */
export function frozenSearchEvidenceProvider(options: {
  repository: FrozenFetchRepository;
  store: Pick<ObjectStore, 'get'>;
  config: RadarEvidenceLink;
  ownerId: string;
  maxEvidenceBytes?: number | null;
  signal?: AbortSignal;
}): RadarEvidenceProvider {
  interface Indexed { row: FrozenFetchRow; resultPath: string }
  let index: { rows: Indexed[]; byKey: Map<string, number[]> } | undefined;
  const build = () => {
    const rows: Indexed[] = [], byKey = new Map<string, number[]>();
    for (const row of options.repository.forOwner(options.ownerId, options.config.providerId)) {
      if (row.status !== 'SUCCESS' || !row.sha256 || !row.objectUri) continue;
      const rawMeta = row.metadataJson;
      let meta: any; try { meta = rawMeta ? JSON.parse(rawMeta) : null; } catch { meta = null; }
      const params = meta?.parameters;
      if (!params || typeof params !== 'object') continue;
      const position = rows.length;
      rows.push({ row, resultPath: String(meta.result_path ?? '') });
      const keys = new Set<string>();
      for (const l of options.config.links) if (typeof params[l.parameter] === 'string' && params[l.parameter].trim() !== '') keys.add(linkKey(l.parameter, params[l.parameter]));
      for (const k of keys) { const list = byKey.get(k); if (list) list.push(position); else byKey.set(k, [position]); }
    }
    return { rows, byKey };
  };

  let evidenceBytes = 0, responsesRead = 0;
  type Item = Record<string, unknown>;
  const loaded = new Map<number, Promise<Array<Item | null> | null>>();
  const load = (position: number, entry: Indexed): Promise<Array<Item | null> | null> => {
    let pending = loaded.get(position);
    if (!pending) {
      pending = (async () => {
        const payload = await options.store.get(entry.row.objectUri!);
        // The local store reads synchronously. Let the server deliver pending
        // disconnects before hashing or decoding even an immediately ready blob.
        if (options.signal && !options.signal.aborted) await setImmediate();
        options.signal?.throwIfAborted();
        if (options.maxEvidenceBytes != null && evidenceBytes + payload.length > options.maxEvidenceBytes) throw new RadarBudgetError('evidence_bytes_budget');
        evidenceBytes += payload.length; responsesRead++;
        if (createHash('sha256').update(payload).digest('hex') !== entry.row.sha256) throw new Error('Frozen response sha256 mismatch');
        let parsed: any; try { parsed = JSON.parse(payload.toString('utf8')); } catch { return null; }
        const items = atPath(parsed, entry.resultPath);
        return Array.isArray(items) ? items.map(item => item && typeof item === 'object' && !Array.isArray(item) ? item as Item : null) : null;
      })();
      loaded.set(position, pending);
    }
    return pending;
  };

  return {
    usage: () => ({ indexedResponses: index?.rows.length ?? 0, responsesRead, evidenceBytes }),
    async getRecordsForPaper(paper: PaperRecord): Promise<RadarEvidenceRecord[]> {
      options.signal?.throwIfAborted();
      index ??= build();
      const positions = new Set<number>();
      for (const l of options.config.links) {
        const want = (paper as any)[l.paperField];
        if (typeof want !== 'string' || want.trim() === '') continue;
        for (const p of index.byKey.get(linkKey(l.parameter, want)) ?? []) positions.add(p);
      }
      const out: RadarEvidenceRecord[] = [];
      for (const position of [...positions].sort((a, b) => a - b)) {
        const entry = index.rows[position];
        const items = await load(position, entry);
        options.signal?.throwIfAborted();
        if (!items) continue;
        items.forEach((item, i) => {
          if (item) out.push({ id: `${entry.row.eventId}:${i}`, responseSha256: entry.row.sha256!, contentKind: 'observation', fields: item });
        });
      }
      return out;
    },
  };
}

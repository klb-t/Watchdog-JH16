import fs from 'node:fs';
import path from 'node:path';
import type { RadarConfig } from '../../../shared/replication_radar';
import type { FrozenFetchRepository, OwnerPaperRepository } from '../db/repositories/radar_inputs';
import type { ObjectStore } from '../storage/object_store';
import { frozenSearchEvidenceProvider, loadRadarEvidenceLink } from './radar_frozen_evidence';
import { buildReplicationRadarRouter } from './replication_radar_routes';

export const DISABLED_RADAR_CONFIG: RadarConfig = { enabled: false, dimensions: [], queue: null };

/**
 * Builds the radar router for server start-up.
 *
 * While the radar is disabled nothing but `radar.json` is read: a missing or damaged `radar_evidence_link.json` must not stop
 * the server (a switched-off feature cannot take the product down). A missing or unreadable `radar.json` is treated as
 * disabled and said so in the log (never silent). When the owner turns the radar ON, the evidence link is mandatory: a
 * missing or invalid link then fails start-up loudly instead of serving a radar without its evidence rule.
 */
export function buildRadarMount(options: { papers: OwnerPaperRepository; frozen: FrozenFetchRepository; store: Pick<ObjectStore, 'get'>; root?: string; log?: (message: string) => void }) {
  const root = options.root ?? process.cwd(), log = options.log ?? (m => console.warn(m));
  let config: RadarConfig = DISABLED_RADAR_CONFIG;
  try { config = JSON.parse(fs.readFileSync(path.join(root, 'config', 'replication', 'radar.json'), 'utf8')); }
  catch (error) { log(`[radar] radar.json unreadable (${(error as Error).message}); the replication radar stays disabled`); }
  const link = config.enabled === true ? loadRadarEvidenceLink(path.join(root, 'config', 'replication', 'radar_evidence_link.json')) : null;
  return buildReplicationRadarRouter({
    repository: { papers: owner => options.papers.allPapers(owner) },
    providerForOwner: (ownerId, { maxEvidenceBytes, signal }) => {
      if (!link) throw new Error('Radar evidence link is not loaded (radar disabled)');
      return frozenSearchEvidenceProvider({ repository: options.frozen, store: options.store, config: link, ownerId, maxEvidenceBytes, signal });
    },
    config,
  });
}

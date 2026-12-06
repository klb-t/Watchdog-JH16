import type { Database } from 'better-sqlite3';
import type { PaperRecord } from '../../../../shared/automation';

/** Read-only inputs of the replication radar. SQL lives here (rule D13), never in services. */

/** ALL screened papers of one owner. Unlike AutomationRepository.papers (a UI list capped at 500) nothing is cut off:
 *  a radar that silently ranks a truncated list would present a partial ranking as complete. */
export class OwnerPaperRepository {
  constructor(private readonly db: Database) {}
  allPapers(owner: string): PaperRecord[] {
    return (this.db.prepare('SELECT body_json FROM paper_discoveries WHERE owner_principal_id=? ORDER BY first_seen_at DESC,id')
      .all(owner) as { body_json: string }[]).map(r => JSON.parse(r.body_json));
  }
}

export interface FrozenFetchRow {
  eventId: string; status: string; metadataJson: string | null; sha256: string | null; objectUri: string | null;
}
/** Already archived fetch events of one owner's runs for one provider. Never writes, never fetches. */
export class FrozenFetchRepository {
  constructor(private readonly db: Database) {}
  forOwner(owner: string, providerId: string): FrozenFetchRow[] {
    return (this.db.prepare(
      `SELECT e.id AS eventId, e.status AS status, e.metadata_json AS metadataJson, b.sha256 AS sha256, b.object_uri AS objectUri
         FROM fetch_events e JOIN runs r ON r.id=e.run_id LEFT JOIN raw_blobs b ON b.id=e.raw_blob_id
        WHERE r.owner_principal_id=? AND e.provider_id=? ORDER BY e.created_at,e.id`).all(owner, providerId)) as FrozenFetchRow[];
  }
}

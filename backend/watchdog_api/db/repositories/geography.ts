import type { Database } from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { GcsError } from '../../storage/gcs';
import type { ObjectStore } from '../../storage/object_store';
import { canonicalHash, canonicalizeJson } from '../../domain/canonical';
import { validateGeometryLayer, type GeometryLayerRecord } from '../../../../shared/geography';
import { appendAudit } from './audit';
import { WorkbenchError } from './workbench_error';

interface GeometrySourceRow {
  content_hash: string;
  owner_principal_id: string;
  visibility: GeometryLayerRecord['visibility'];
  approved_hash: string | null;
  approved_by: string | null;
  approved_at: string | null;
  object_uri: string | null;
  raw_sha256: string | null;
}

function canReadGeometry(row: GeometrySourceRow, actor: string, review: boolean): boolean {
  const owner = row.owner_principal_id === actor;
  return (owner || row.visibility === 'shared_aggregate')
    && (row.approved_hash === row.content_hash || (owner && review));
}

export class GeographyRepository {
  constructor(private readonly db: Database, private readonly store: ObjectStore) {}
  async import(input: unknown, actor: string, requestId: string): Promise<GeometryLayerRecord> {
    const document = validateGeometryLayer(input), contentHash = canonicalHash(document), id = `geometry-${contentHash}-${canonicalHash(actor).slice(0, 10)}`;
    const bytes = Buffer.from(canonicalizeJson(document)), uri = await this.store.put(`raw/${contentHash}`, bytes);
    this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db.prepare('INSERT OR IGNORE INTO raw_blobs(id,sha256,object_uri,byte_size,media_type,retention_class,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(`geometry-raw-${contentHash}`, contentHash, uri, bytes.length, 'application/json', 'geometry-import', now);
      const blob = this.db.prepare('SELECT id FROM raw_blobs WHERE sha256=?').get(contentHash) as { id: string };
      this.db.prepare('INSERT OR IGNORE INTO geometry_layers(id,name,content_hash,raw_blob_id,owner_principal_id,created_at) VALUES (?,?,?,?,?,?)').run(id, document.name, contentHash, blob.id, actor, now);
      this.db.prepare('INSERT INTO geometry_import_events VALUES (?,?,?,?,?)').run(randomUUID(), id, blob.id, actor, now);
      appendAudit(this.db, actor, 'geometry.import', 'geometry_layer', id, requestId, { contentHash, features: document.features.length });
    })();
    return (await this.get(id, actor, true))!;
  }
  async get(id: string, actor: string, review = false): Promise<GeometryLayerRecord | null> {
    const source = this.db.prepare<[string], GeometrySourceRow>(`
      SELECT g.*, b.object_uri, b.sha256 AS raw_sha256
      FROM geometry_layers g LEFT JOIN raw_blobs b ON b.id=g.raw_blob_id WHERE g.id=?
    `);
    const row = source.get(id);
    if (!row || !canReadGeometry(row, actor, review)) return null;

    const uri = row.object_uri;
    const bytes = uri === null ? null : await this.store.get(uri).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
      // GCS reports a missing object with a specific message on its shared error type.
      if (error instanceof GcsError && error.message === `No object at ${uri}.`) return null;
      throw error;
    });
    const live = source.get(id);
    if (!live || !canReadGeometry(live, actor, review)) return null;
    if (bytes === null || live.object_uri === null) throw new WorkbenchError('Geometry source bytes are missing.', 409);

    const hash = createHash('sha256').update(bytes).digest('hex');
    if (live.object_uri !== uri || hash !== live.raw_sha256 || hash !== live.content_hash)
      throw new WorkbenchError('Geometry source integrity mismatch.', 409);

    let document: GeometryLayerRecord['document'];
    try {
      document = validateGeometryLayer(JSON.parse(bytes.toString('utf8')));
    } catch {
      throw new WorkbenchError('Geometry source is not a valid stored layer.', 409);
    }
    if (canonicalHash(document) !== hash) throw new WorkbenchError('Geometry source integrity mismatch.', 409);
    const approved = live.approved_hash === hash;
    return { id, document, contentHash: hash, ownerId: live.owner_principal_id, visibility: live.visibility,
      approvalState: approved ? 'APPROVED' : 'PROPOSED', approvedHash: live.approved_hash, approvedBy: live.approved_by, approvedAt: live.approved_at };
  }
  async list(actor: string, review: boolean) {
    const rows = this.db.prepare("SELECT id FROM geometry_layers WHERE owner_principal_id=? OR visibility='shared_aggregate' ORDER BY created_at DESC,id").all(actor) as { id: string }[];
    const records = await Promise.all(rows.map(r => this.get(r.id, actor, review)));
    return records.filter((r): r is GeometryLayerRecord => Boolean(r));
  }
  async approve(id: string, actor: string, expectedHash: string, share: boolean, requestId: string): Promise<GeometryLayerRecord> {
    const current = await this.get(id, actor, true);
    if (!current || current.contentHash !== expectedHash) throw new WorkbenchError('Geometry is unavailable or its review hash changed.', 409);
    if (current.ownerId !== actor) throw new WorkbenchError('Only the geometry owner can change its approval or sharing.', 403);
    const approvedAt = new Date().toISOString();
    const visibility = share ? 'shared_aggregate' : 'private';
    this.db.transaction(() => {
      const result = this.db.prepare(`
        UPDATE geometry_layers SET approved_hash=?,approved_by=?,approved_at=?,visibility=?
        WHERE id=? AND content_hash=? AND owner_principal_id=?
      `).run(expectedHash, actor, approvedAt, visibility, id, expectedHash, actor);
      if (result.changes !== 1) throw new WorkbenchError('Geometry is unavailable or its review hash changed.', 409);
      appendAudit(this.db, actor, 'geometry.approve', 'geometry_layer', id, requestId, { expectedHash, sharedAggregate: share });
    })();
    return { ...current, approvalState: 'APPROVED', visibility, approvedHash: expectedHash, approvedBy: actor, approvedAt };
  }
  async revoke(id: string, actor: string, requestId: string) {
    const current = await this.get(id, actor, true);
    if (!current || current.ownerId !== actor) throw new WorkbenchError('Geometry ownership required.', 403);
    this.db.transaction(() => {
      this.db.prepare('UPDATE geometry_layers SET approved_hash=NULL,approved_by=NULL,approved_at=NULL WHERE id=?').run(id);
      appendAudit(this.db, actor, 'geometry.revoke', 'geometry_layer', id, requestId, { previousHash: current.approvedHash });
    })();
  }
}

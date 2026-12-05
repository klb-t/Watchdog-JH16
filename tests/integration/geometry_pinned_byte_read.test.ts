import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { GeographyRepository } from '../../backend/watchdog_api/db/repositories/geography';
import { WorkbenchError } from '../../backend/watchdog_api/db/repositories/workbench_error';
import { canonicalizeJson } from '../../backend/watchdog_api/domain/canonical';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { testGeometry } from '../helpers/geography';

test('geometry reads verify the exact stored bytes and current access', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'wd-geometry-pinned-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  const store = new LocalFileSystemStore(directory);
  const geography = new GeographyRepository(db, store);
  const input = testGeometry();
  const layer = await geography.import(input, 'owner', 'fixture');
  const { id, contentHash } = layer;
  const raw = db.prepare<[string], { id: string; object_uri: string; sha256: string }>(`
    SELECT b.id, b.object_uri, b.sha256
    FROM geometry_layers g JOIN raw_blobs b ON b.id=g.raw_blob_id WHERE g.id=?
  `).get(id);
  assert.ok(raw);
  const bytes = await store.get(raw.object_uri);
  const object = new URL(raw.object_uri);
  const readShared = () => geography.get(id, 'reader');
  const isConflict = (error: unknown) => error instanceof WorkbenchError && error.status === 409;

  await t.test('reads the canonical import for owner review and shares it only after approval', async () => {
    assert.deepEqual(bytes, Buffer.from(canonicalizeJson(input)));
    assert.equal(raw.sha256, contentHash);
    assert.equal(layer.approvalState, 'PROPOSED');
    assert.deepEqual(await geography.get(id, 'owner', true), layer);
    assert.equal(await geography.get(id, 'owner'), null);
    assert.equal(await geography.get(id, 'reader', true), null);

    const approved = await geography.approve(id, 'owner', contentHash, true, 'fixture');
    assert.equal(approved?.approvalState, 'APPROVED');
    assert.equal(approved.approvedHash, contentHash);
    assert.deepEqual(await readShared(), approved);
  });

  await t.test('reports missing stored bytes as a typed conflict', async () => {
    rmSync(object);
    try {
      await assert.rejects(readShared, { code: 'workbench_error', status: 409, message: /missing/i });
    } finally {
      writeFileSync(object, bytes);
    }
  });

  await t.test('rejects a byte change that decodes to the same JSON', async () => {
    const changed = Buffer.concat([bytes, Buffer.from('\n')]);
    assert.deepEqual(JSON.parse(changed.toString()), JSON.parse(bytes.toString()));
    writeFileSync(object, changed);
    const updateHash = db.prepare('UPDATE raw_blobs SET sha256=? WHERE id=?');
    try {
      await assert.rejects(readShared, isConflict);
      // Matching only the raw hash still leaves the layer hash unsatisfied.
      updateHash.run(createHash('sha256').update(changed).digest('hex'), raw.id);
      await assert.rejects(readShared, isConflict);
    } finally {
      updateHash.run(raw.sha256, raw.id);
      writeFileSync(object, bytes);
    }
  });

  await t.test('rejects a raw hash mismatch even when the layer hash matches', async () => {
    const updateHash = db.prepare('UPDATE raw_blobs SET sha256=? WHERE id=?');
    updateHash.run('0'.repeat(64), raw.id);
    try {
      await assert.rejects(readShared, isConflict);
    } finally {
      updateHash.run(raw.sha256, raw.id);
    }
  });

  await t.test('preserves an unexpected storage error', async t => {
    const failure = Object.assign(new Error('Fixture storage I/O failure'), { code: 'EIO' });
    t.mock.method(store, 'get', async () => { throw failure; });
    await assert.rejects(readShared, error => error === failure);
  });

  await t.test('returns no layer if visibility changes during the read', async t => {
    const read = t.mock.method(store, 'get');
    const pending = readShared();
    assert.equal(read.mock.callCount(), 1);
    db.prepare("UPDATE geometry_layers SET visibility='private' WHERE id=?").run(id);
    assert.equal(await pending, null);
    assert.equal(await readShared(), null);
    assert.equal(read.mock.callCount(), 1);
  });
});

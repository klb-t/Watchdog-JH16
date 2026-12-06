import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import express from 'express';
import { requireInstallationAccess } from '../../backend/watchdog_api/api/auth_routes';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import { buildWorkbenchRouter } from '../../backend/watchdog_api/api/workbench_routes';
import { loadWorkbenchProfile } from '../../backend/watchdog_api/config/workbench';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { WorkbenchRepository } from '../../backend/watchdog_api/db/repositories/workbench';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { AccountSessionCodec, SessionIdentityProvider } from '../../backend/watchdog_api/identity/account_sessions';
import { LocalFileSystemStore } from '../../backend/watchdog_api/storage/object_store';
import { publicationSvg } from '../../backend/watchdog_api/workbench/publication';
import { WorkbenchService } from '../../backend/watchdog_api/workbench/service';
import { defaultFigure, type DatasetDocument, type DatasetRecord } from '../../shared/workbench';

const archive = fileURLToPath(new URL('../../docs/replication/WD_N05_NEW_DATA/noaa-temperature/', import.meta.url));
const script = fileURLToPath(new URL('../../scripts/noaa_workbench_dataset.ts', import.meta.url));
const inventory = 'inputs/ushcn-v2.5-stations.txt';
const stations = new Map([
  ['USH00370896', { latitude: 41.1667, longitude: -71.5833, inventory_line: 922 }],
  ['USH00374266', { latitude: 41.4906, longitude: -71.5414, inventory_line: 923 }],
  ['USH00376698', { latitude: 41.7219, longitude: -71.4325, inventory_line: 924 }],
]);

function convert(directory: string, ...flags: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...flags, directory], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the private NOAA station-map proposal retains every original observation and renders a month', async t => {
  const original = convert(archive);
  assert.equal(original.status, 0, original.stderr);
  // Captured from the prerequisite CLI, including its final newline.
  assert.equal(createHash('sha256').update(original.stdout).digest('hex'), '758ac9519a13b33617747ff3676303d04297e78b656c5a3b3030971c1b74214b');
  const monthly: DatasetDocument = JSON.parse(original.stdout);
  assert.equal(canonicalHash(monthly), 'e0695c621b3e4e1e7cc7a4af60fd6f9413349a0acc16b3d38f71ca8b35e4537d');

  const mapped = convert(archive, '--station-map');
  assert.equal(mapped.status, 0, mapped.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'wd-station-map-'));
  const db = new Database(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  const repo = new WorkbenchRepository(db, new LocalFileSystemStore(dir));
  const profile = loadWorkbenchProfile();
  const owner = { id: 'station-map-test', roles: ['researcher'], email: null, identityProvenance: 'test' };
  const codec = new AccountSessionCodec(randomBytes(32).toString('hex'));
  const identity = new SessionIdentityProvider(codec, (id, version) => id === owner.id && version === 1 ? owner : null);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(async (req, _res, next) => { req.principal = await identity.resolveOrNull(req); next(); });
  app.use('/api', requireInstallationAccess);
  app.use('/api/workbench', buildWorkbenchRouter(repo, new WorkbenchService(repo, profile)));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workbench`;
  const now = Date.now();
  const headers = { Cookie: 'watchdog_session=' + codec.sign({ pid: owner.id, sv: 1, iat: now, exp: now + 60_000 }), 'Content-Type': 'application/json' };
  const post = await fetch(endpoint + '/datasets', { method: 'POST', headers, body: mapped.stdout });
  const created = await post.json();
  assert.equal(post.status, 201, post.ok ? undefined : JSON.stringify(created));
  const get = await fetch(endpoint + '/datasets', { headers });
  assert.equal(get.status, 200);
  const { records } = await get.json() as { records: DatasetRecord[] };
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.id, created.record.id);
  assert.deepEqual([record.ownerId, record.visibility, record.approvalState, record.approvedHash, record.approvedBy, record.approvedAt],
    [owner.id, 'private', 'PROPOSED', null, null, null]);
  const doc = record.document;
  assert.equal(record.contentHash, canonicalHash(JSON.parse(mapped.stdout)));
  assert.notEqual(doc.key, monthly.key);
  assert.deepEqual(doc.rawInput, monthly.rawInput);
  const receipt = JSON.parse(readFileSync(join(archive, inventory + '.receipt.json'), 'utf8'));
  const inventoryBytes = readFileSync(join(archive, inventory));
  assert.equal(receipt.sha256, createHash('sha256').update(inventoryBytes).digest('hex'));
  assert.ok(doc.source.sourceRecordId.includes(monthly.source.sourceRecordId));
  assert.ok(doc.source.sourceRecordId.includes(inventory + '=' + receipt.sha256));
  const provenance = doc.columns.find(c => c.key === 'inventory_line')!.description;
  for (const field of [receipt.final_url, receipt.start_utc, receipt.sha256]) assert.ok(provenance.includes(field));
  const lines = inventoryBytes.toString('utf8').split('\n');
  assert.equal(doc.rows.length, 540);
  assert.equal(doc.rows.length, monthly.rows.length);
  assert.deepEqual(new Set(doc.rows.map(row => row.values.station)), new Set(stations.keys()));
  for (const [i, row] of doc.rows.entries()) {
    const { latitude, longitude, inventory_line, ...values } = row.values;
    assert.deepEqual({ ...row, values }, monthly.rows[i]); // IDs, all anomaly fields, flags and missing reasons
    assert.deepEqual({ latitude, longitude, inventory_line }, stations.get(String(values.station)));
    assert.equal(lines[Number(inventory_line) - 1].slice(0, 11), values.station);
  }

  const figure = defaultFigure(record, profile);
  figure.renderer = 'map';
  Object.assign(figure.channels, { x: 'longitude', y: 'latitude', z: null, color: 'anomaly_deg_C', label: 'station', time: 'month' });
  figure.filters = [{ column: 'year', operator: 'equals', values: [2011] }];
  figure.timeValue = 1;
  Object.assign(figure.camera, { centerLongitude: -71.5, centerLatitude: 41.5, zoom: 150 });
  const unapprovedExport = await fetch(endpoint + '/export', {
    method: 'POST', headers, body: JSON.stringify({ figure, format: 'svg' }),
  });
  assert.equal(unapprovedExport.status, 409);
  assert.match((await unapprovedExport.json()).message, /currently approved dataset/);
  const svg = publicationSvg(record, figure, profile);
  assert.match(svg, /longitude degrees/);
  assert.match(svg, /3 shown · 0 missing or outside axis domain/);
  const markers = [...svg.matchAll(/data-row-id="([^"]+)"[^>]*><title>([^<]+)<\/title><circle cx="([^"]+)" cy="([^"]+)"/g)];
  assert.deepEqual(markers.map(m => m[1]), [...stations.keys()].map(id => id + '-2011-1'));
  assert.match(markers[0][2], /Temperature departure=missing/);
  assert.match(markers[1][2], /Temperature departure=-1\.306667/);
  assert.match(markers[2][2], /Temperature departure=-0\.743/);
  // From Block Island through Kingston to Providence the stations lie further east and north.
  const x = markers.map(m => Number(m[3])), y = markers.map(m => Number(m[4]));
  assert.ok(x.every(Number.isFinite) && y.every(Number.isFinite));
  assert.ok(x[0] < x[1] && x[1] < x[2] && y[0] > y[1] && y[1] > y[2]);
});

test('a modified inventory coordinate is refused before emitting a document', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-noaa-inventory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(archive, dir, { recursive: true });
  const path = join(dir, inventory);
  const original = readFileSync(path, 'utf8');
  const altered = original.replace('USH00374266  41.4906', 'USH00374266  41.4907');
  assert.notEqual(altered, original);
  writeFileSync(path, altered);
  const result = convert(dir, '--station-map');
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'Evidence digest mismatch for ' + inventory);
  assert.equal(result.stdout, '');
});

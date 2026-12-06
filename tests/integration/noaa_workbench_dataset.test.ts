import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { constants, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { WorkbenchService } from '../../backend/watchdog_api/workbench/service';
import { parseCsv } from '../../shared/csv_import';
import { type DatasetRecord } from '../../shared/workbench';

const evidence = fileURLToPath(new URL('../../docs/replication/WD_N05_NEW_DATA/noaa-temperature/', import.meta.url));
const script = fileURLToPath(new URL('../../scripts/noaa_workbench_dataset.ts', import.meta.url));
const anomalies = 'results/anomalies.csv';
function convert(dir: string) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, dir], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  return result;
}

test('NOAA station-month evidence survives CLI import and authenticated private Workbench readback', async t => {
  const conversion = convert(evidence);
  assert.equal(conversion.status, 0, conversion.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'wd-noaa-import-'));
  const db = new Database(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  const repo = new WorkbenchRepository(db, new LocalFileSystemStore(dir));
  const service = new WorkbenchService(repo, loadWorkbenchProfile());
  const owner = { id: 'noaa-test-researcher', roles: ['researcher'], email: null, identityProvenance: 'test' };
  const codec = new AccountSessionCodec(randomBytes(32).toString('hex'));
  const identity = new SessionIdentityProvider(codec, (id, version) => id === owner.id && version === 1 ? owner : null);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(async (req, _res, next) => { req.principal = await identity.resolveOrNull(req); next(); });
  app.use('/api', requireInstallationAccess);
  app.use('/api/workbench', buildWorkbenchRouter(repo, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workbench/datasets`;
  assert.equal((await fetch(endpoint)).status, 401);
  const now = Date.now();
  const cookie = 'watchdog_session=' + codec.sign({ pid: owner.id, sv: 1, iat: now, exp: now + 60_000 });
  const inserted = await fetch(endpoint, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: conversion.stdout });
  const created = await inserted.json();
  assert.equal(inserted.status, 201, inserted.ok ? undefined : JSON.stringify(created));
  const response = await fetch(endpoint, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const { records } = await response.json() as { records: DatasetRecord[] };
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.id, created.record.id);
  assert.equal(record.ownerId, owner.id);
  assert.equal(record.approvalState, 'PROPOSED');
  assert.equal(record.visibility, 'private');
  assert.deepEqual([record.approvedHash, record.approvedBy, record.approvedAt], [null, null, null]);
  const doc = record.document;
  assert.equal(record.contentHash, canonicalHash(doc));
  const bytes = readFileSync(join(evidence, anomalies));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '0192566f3d957736a60fa09908821d421157c75f0412add09ac9143aae49b314');
  for (const file of [anomalies, 'freeze.json', 'compute.json']) {
    const hash = createHash('sha256').update(readFileSync(join(evidence, file))).digest('hex');
    assert.ok(doc.source.sourceRecordId.includes(hash), file);
  }
  assert.ok(doc.rawInput);
  assert.ok(Buffer.from(doc.rawInput.text).equals(bytes));
  const [headers, ...rows] = parseCsv(bytes.toString('utf8'));
  assert.deepEqual(new Set(doc.columns.map(column => column.key)), new Set(headers));
  assert.equal(rows.length, 540);
  assert.equal(doc.rows.length, rows.length);
  const primaryKey = (station: unknown, year: unknown, month: unknown) => JSON.stringify([station, year, month]);
  const byMonth = new Map(doc.rows.map(row => [primaryKey(row.values.station, row.values.year, row.values.month), row]));
  assert.equal(byMonth.size, rows.length);
  for (const key of ['raw_centi_C', 'anomaly_deg_C']) assert.ok(doc.columns.find(c => c.key === key)?.unit, key);
  const numeric = new Set(['year', 'month', 'raw_centi_C', 'ref_n', 'ref_sum_centi_C', 'anomaly_numerator', 'anomaly_denominator', 'anomaly_deg_C']);
  let observed = 0;
  for (const cells of rows) {
    const raw = Object.fromEntries(headers.map((field, index) => [field, cells[index]]));
    const row = byMonth.get(primaryKey(raw.station, Number(raw.year), Number(raw.month)));
    assert.ok(row, `${raw.station}/${raw.year}/${raw.month}`);
    for (const [field, token] of Object.entries(raw)) {
      const expected = numeric.has(field) ? (token === '' ? null : Number(token)) : token;
      assert.equal(row.values[field], expected, `${row.id}/${field}`);
      if (expected !== null) assert.equal(row.missingReasons[field], undefined);
      else if (field.startsWith('anomaly_')) assert.ok(row.missingReasons[field]?.includes(raw.value_status), `${row.id}/${field} reason`);
    }
    if (row.values.anomaly_deg_C !== null) observed++;
  }
  assert.equal(observed, 357);
});

test('changed measurement or receipt bytes produce no import document', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-noaa-mismatch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(evidence, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
  for (const file of [anomalies, 'compute.json', 'inputs/readme.txt.receipt.json']) {
    const target = join(dir, file);
    const original = readFileSync(target, 'utf8');
    // Keep valid CSV/JSON so syntax errors cannot satisfy the provenance check.
    const altered = file === anomalies ? original.replace('-191,E', '-190,E') : original + ' ';
    assert.notEqual(altered, original);
    writeFileSync(target, altered);
    const result = convert(dir);
    assert.notEqual(result.status, 0, file);
    assert.equal(result.stderr.trim(), `Evidence digest mismatch for ${file}`);
    assert.equal(result.stdout.trim(), '', file);
    writeFileSync(target, original);
  }
});

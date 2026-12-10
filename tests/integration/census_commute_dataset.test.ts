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
import { WorkbenchService } from '../../backend/watchdog_api/workbench/service';
import { validateDataset, type DatasetRecord } from '../../shared/workbench';

const archive = fileURLToPath(new URL('../../docs/replication/WD_N05_NEW_DATA/census-commute/', import.meta.url));
const script = fileURLToPath(new URL('../../scripts/census_commute_dataset.ts', import.meta.url));
const rawKeys = ['B08301_E001', 'B08301_M001', 'B08301_E003', 'B08301_M003', 'B08301_E010', 'B08301_M010'];
function convert(directory?: string) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...(directory ? [directory] : [])], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the offline Census import preserves the retained annual and change records through private Workbench readback', async t => {
  const output = convert();
  assert.equal(output.status, 0, output.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'wd-census-import-'));
  const db = new Database(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.pragma('foreign_keys=ON');
  runMigrations(db);
  const repo = new WorkbenchRepository(db, new LocalFileSystemStore(dir));
  const service = new WorkbenchService(repo, loadWorkbenchProfile());
  const owner = 'census-researcher';
  const reader = 'other-researcher';
  const codec = new AccountSessionCodec(randomBytes(32).toString('hex'));
  const identity = new SessionIdentityProvider(codec, (id, version) => {
    if (version !== 1 || (id !== owner && id !== reader)) return null;
    return { id, email: null, roles: ['researcher'], identityProvenance: 'fixture' };
  });
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => { req.principal = await identity.resolveOrNull(req); next(); });
  app.use('/api', requireInstallationAccess);
  app.use('/api/workbench', buildWorkbenchRouter(repo, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workbench/datasets`;
  const now = Date.now();
  const headersFor = (id: string) => ({
    Cookie: 'watchdog_session=' + codec.sign({ pid: id, sv: 1, iat: now, exp: now + 60_000 }),
    Connection: 'close',
  });
  assert.equal((await fetch(endpoint, { headers: { Connection: 'close' } })).status, 401);
  const created = await fetch(endpoint, {
    method: 'POST',
    headers: { ...headersFor(owner), 'Content-Type': 'application/json' },
    body: output.stdout,
  });
  const receipt = await created.json();
  assert.equal(created.status, 201, JSON.stringify(receipt).slice(0, 400));
  const fetched = await fetch(endpoint, { headers: headersFor(owner) });
  assert.equal(fetched.status, 200);
  const { records } = await fetched.json() as { records: DatasetRecord[] };
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.id, receipt.record.id);
  assert.equal(record.ownerId, owner);
  assert.deepEqual([record.visibility, record.approvalState, record.approvedBy, record.approvedHash, record.approvedAt],
    ['private', 'PROPOSED', null, null, null]);
  const otherAccount = await fetch(endpoint, { headers: headersFor(reader) });
  assert.equal(otherAccount.status, 200);
  assert.deepEqual((await otherAccount.json()).records, []);
  const doc = record.document;
  assert.deepEqual(doc, validateDataset(JSON.parse(output.stdout)));
  assert.equal(record.contentHash, canonicalHash(doc));
  const digest = (file: string) => createHash('sha256').update(readFileSync(join(archive, file))).digest('hex');
  assert.equal(doc.source.url, 'urn:sha256:' + digest('results.json'));
  const lastTableReceipt = JSON.parse(readFileSync(join(archive, 'inputs/table-2023.dat.receipt.json'), 'utf8'));
  assert.equal(doc.source.retrievedAt, lastTableReceipt.start_utc.replace(/\+00:00$/, 'Z'));
  for (const file of ['freeze.json', 'compute.json', 'inputs/table-2022.dat', 'inputs/table-2023.dat']) {
    assert.ok(doc.source.sourceRecordId.includes(digest(file)), file);
  }
  assert.equal(doc.rows.length, 6);
  const columns = new Map(doc.columns.map(c => [c.key, c]));
  assert.match(columns.get('share_pct')?.unit ?? '', /^(%|percent(age)?)$/i);
  for (const key of ['difference_pp', 'moe90_pp', 'ci90_low_pp', 'ci90_high_pp']) {
    assert.match(columns.get(key)?.unit ?? '', /^(pp|percentage[ _-]points?)$/i, key);
  }
  for (const key of rawKeys) assert.equal(columns.get(key)?.type, 'text', key);
  const retained = JSON.parse(readFileSync(join(archive, 'results.json'), 'utf8'));
  const keyOf = (kind: string, mode: string, start: number, end: number) => JSON.stringify([kind, mode, start, end]);
  const rows = new Map(doc.rows.map(row => {
    const { kind, mode, start_year, end_year, geo_id } = row.values;
    assert.equal(geo_id, retained.geo_id);
    for (const [field, value] of Object.entries(row.values)) {
      if (value === null) assert.ok(row.missingReasons[field]?.trim(), row.id + '/' + field);
      else assert.equal(row.missingReasons[field], undefined, row.id + '/' + field);
    }
    return [JSON.stringify([kind, mode, start_year, end_year]), row.values] as const;
  }));
  for (const year of [2022, 2023]) {
    const table = readFileSync(join(archive, 'inputs', 'table-' + year + '.dat'), 'utf8').trimEnd().split(/\r?\n/);
    const headers = table[0].split('|');
    const national = table.slice(1).map(line => line.split('|')).filter(cells => cells[0] === retained.geo_id);
    assert.equal(national.length, 1);
    for (const mode of ['drove_alone', 'public_transportation']) {
      const source = retained.annual[year][mode];
      const values = rows.get(keyOf('annual', mode, year, year));
      assert.ok(values, 'annual ' + year + ' ' + mode);
      for (const field of ['status', 'moe90_pp', 'moe_formula', 'share_pct']) assert.equal(values[field], source[field], field);
      for (const field of ['difference_pp', 'ci90_low_pp', 'ci90_high_pp', 'excludes_zero']) assert.equal(values[field], null, field);
      for (const field of rawKeys) {
        if (field in source.raw) {
          const index = headers.indexOf(field);
          assert.ok(index >= 0);
          assert.equal(values[field], national[0][index], field);
          assert.equal(values[field], source.raw[field], field);
        } else assert.equal(values[field], null, field);
      }
    }
  }
  for (const mode of ['drove_alone', 'public_transportation']) {
    const source = retained.changes[mode], values = rows.get(keyOf('change', mode, 2022, 2023));
    assert.ok(values, 'change ' + mode);
    for (const field of ['status', 'difference_pp', 'moe90_pp']) assert.equal(values[field], source[field], field);
    assert.deepEqual([values.ci90_low_pp, values.ci90_high_pp], source.ci90_pp);
    assert.equal(values.excludes_zero, String(source.excludes_zero));
    for (const field of ['share_pct', 'moe_formula', ...rawKeys]) assert.equal(values[field], null, field);
  }
});

test('changed bytes in either Census table or a pinned receipt or result produce no import document', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-census-mismatch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(archive, dir, { recursive: true });
  const unchanged = convert(dir);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  for (const file of ['inputs/table-2022.dat', 'inputs/table-2023.dat', 'inputs/table-2023.dat.receipt.json',
    'freeze.json', 'compute.json', 'results.json', 'inputs/proportions.pdf']) {
    const target = join(dir, file), original = readFileSync(target);
    writeFileSync(target, Buffer.concat([original, Buffer.from('\n')]));
    try {
      const result = convert(dir);
      assert.notEqual(result.status, 0, file);
      assert.match(result.stderr, /digest|hash|sha-?256/i, file);
      assert.equal(result.stdout, '', file);
    } finally { writeFileSync(target, original); }
  }
});

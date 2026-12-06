import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import evidence from '../../config/replication/usgs-midpoint-evidence.json';
import { seasonalRows } from '../../scripts/usgs_season_dataset';
import { parseCsv } from '../../shared/csv_import';
import { validateDataset, type DatasetRecord } from '../../shared/workbench';

const archive = fileURLToPath(new URL('../../' + evidence.archive, import.meta.url));
const script = fileURLToPath(new URL('../../scripts/usgs_season_dataset.ts', import.meta.url));
function convert(directory?: string) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...(directory ? [directory] : [])], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the offline document imports as private and proposed, with all seasons and their frozen source intact', async t => {
  const output = convert();
  assert.equal(output.status, 0, output.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'wd-usgs-import-'));
  const db = new Database(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.pragma('foreign_keys=ON');
  runMigrations(db);
  const repo = new WorkbenchRepository(db, new LocalFileSystemStore(dir));
  const service = new WorkbenchService(repo, loadWorkbenchProfile());
  const owner = 'usgs-researcher';
  const principal = { id: owner, email: null, identityProvenance: 'fixture', roles: ['researcher'] };
  const codec = new AccountSessionCodec(randomBytes(32).toString('hex'));
  const identity = new SessionIdentityProvider(codec, (id, version) => id === owner && version === 1 ? principal : null);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(async (req, _res, next) => { req.principal = await identity.resolveOrNull(req); next(); });
  app.use('/api', requireInstallationAccess);
  app.use('/api/workbench', buildWorkbenchRouter(repo, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workbench/datasets`;
  assert.equal((await fetch(endpoint, { headers: { Connection: 'close' } })).status, 401);
  const now = Date.now();
  const cookie = 'watchdog_session=' + codec.sign({ pid: owner, sv: 1, iat: now, exp: now + 60_000 });
  const created = await fetch(endpoint, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', Connection: 'close' }, body: output.stdout });
  const receipt = await created.json();
  assert.equal(created.status, 201, JSON.stringify(receipt).slice(0, 400));
  const fetched = await fetch(endpoint, { headers: { Cookie: cookie, Connection: 'close' } });
  assert.equal(fetched.status, 200);
  const { records } = await fetched.json() as { records: DatasetRecord[] };
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.ownerId, owner);
  assert.equal(record.id, receipt.record.id);
  assert.deepEqual([record.visibility, record.approvalState, record.approvedBy, record.approvedAt, record.approvedHash],
    ['private', 'PROPOSED', null, null, null]);
  const doc = record.document;
  assert.deepEqual(doc, validateDataset(JSON.parse(output.stdout)));
  assert.equal(record.contentHash, canonicalHash(doc));

  const jsonFile = (name: string) => JSON.parse(readFileSync(join(archive, name), 'utf8'));
  const { series } = jsonFile('freeze.json');
  const daily = jsonFile('inputs/daily.json.receipt.json');
  assert.equal(doc.source.title, series.site_name);
  assert.equal(doc.source.publisher, jsonFile('protocol.json').agency);
  assert.equal(doc.source.url, daily.final_url);
  assert.equal(doc.source.retrievedAt, daily.start_utc.replace(/\+00:00$/, 'Z'));
  const identities = doc.source.sourceRecordId.split('; ');
  assert.equal(identities[0], series.name);
  for (const [label, file] of Object.entries({
    'daily.json': 'inputs/daily.json', 'freeze.json': 'freeze.json', 'compute.receipt.json': evidence.compute_receipt,
    'seasons.csv': 'results/seasons.csv', 'summary.json': 'results/summary.json',
  })) {
    const hash = createHash('sha256').update(readFileSync(join(archive, file))).digest('hex');
    assert.ok(identities.includes(`${label}=${hash}`), file);
  }
  const csv = readFileSync(join(archive, 'results/seasons.csv'), 'utf8');
  assert.deepEqual(doc.rawInput, { mediaType: 'text/csv', text: csv, separator: ',', headerRecord: 1 });
  const [header, ...seasons] = parseCsv(csv);
  assert.deepEqual(doc.columns.map(c => c.key), header);
  assert.equal(seasons.length, 25);
  assert.equal(doc.rows.length, seasons.length);
  seasons.forEach(([year, expected, usable, estimated, date, day, reason], i) => {
    const row = doc.rows[i];
    assert.equal(Number(year), 2001 + i);
    assert.equal(row.id, `${series.name}:${year}`);
    assert.deepEqual(row.values, { year: Number(year), expected_days: Number(expected), usable_days: Number(usable),
      approved_estimated_days: Number(estimated), center_date: date, day_of_year: Number(day), unavailable: reason || null });
    assert.deepEqual(Object.keys(row.missingReasons), ['unavailable']);
    assert.ok(row.missingReasons.unavailable.trim());
  });
});

test('an unavailable season retains the archived reason and zero counts', () => {
  const header = 'year,expected_days,usable_days,approved_estimated_days,center_date,day_of_year,unavailable\n';
  const csv = header + '2004,152,0,0,,,"{""missing"": 151, ""duplicate"": 1}"\n';
  const [row] = seasonalRows(csv, 'fixture');
  const reason = '{"missing": 151, "duplicate": 1}';
  assert.deepEqual(row.values, { year: 2004, expected_days: 152, usable_days: 0, approved_estimated_days: 0,
    center_date: null, day_of_year: null, unavailable: reason });
  assert.deepEqual(row.missingReasons, { center_date: reason, day_of_year: reason });
  assert.throws(() => seasonalRows(header + '2004,152,0,0,,,\n', 'fixture'), /reason/);
});

test('changing bytes in any evidence layer makes the command fail before output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-usgs-tamper-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(archive, dir, { recursive: true });
  const unchanged = convert(dir);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  for (const name of ['inputs/daily.json', 'inputs/daily.json.receipt.json', 'inputs/method.pdf', 'protocol.json',
    'freeze.json', evidence.compute_receipt, 'results/seasons.csv', 'results/summary.json']) {
    const file = join(dir, name);
    const original = readFileSync(file);
    appendFileSync(file, '\n');
    const changed = convert(dir);
    assert.notEqual(changed.status, 0, name);
    assert.match(changed.stderr, /digest mismatch/i, name);
    assert.equal(changed.stdout, '', name);
    writeFileSync(file, original);
  }
});

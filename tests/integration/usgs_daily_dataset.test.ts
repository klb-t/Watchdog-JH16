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
import config from '../../config/replication/usgs-midpoint-evidence.json';
import seasonal from '../../config/workbench/usgs-season-dataset.json';
import { dailyRows } from '../../scripts/usgs_daily_dataset';
import { parseCsv } from '../../shared/csv_import';
import type { DatasetRecord } from '../../shared/workbench';

const archive = fileURLToPath(new URL('../../' + config.archive, import.meta.url));
const script = fileURLToPath(new URL('../../scripts/usgs_daily_dataset.ts', import.meta.url));
const helper = fileURLToPath(new URL('../../scripts/usgs_midpoint_evidence.py', import.meta.url));
const year = '2024';

function convert(season: string, dir?: string) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, season, ...(dir ? [dir] : [])], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the migrated Workbench API retains the full leap-year season and its exact midpoint evidence', async t => {
  const output = convert(year);
  assert.equal(output.status, 0, output.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'wd-usgs-daily-'));
  const db = new Database(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.pragma('foreign_keys=ON');
  runMigrations(db);
  const repo = new WorkbenchRepository(db, new LocalFileSystemStore(dir));
  const owner = 'local-researcher';
  const principal = { id: owner, email: null, identityProvenance: 'fixture', roles: ['researcher'] };
  const codec = new AccountSessionCodec(randomBytes(32).toString('hex'));
  const identity = new SessionIdentityProvider(codec, (id, version) => id === owner && version === 1 ? principal : null);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(async (req, _res, next) => { req.principal = await identity.resolveOrNull(req); next(); });
  app.use('/api', requireInstallationAccess);
  app.use('/api/workbench', buildWorkbenchRouter(repo, new WorkbenchService(repo, loadWorkbenchProfile())));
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
  const response = await fetch(endpoint, { headers: { Cookie: cookie, Connection: 'close' } });
  assert.equal(response.status, 200);
  const { records } = await response.json() as { records: DatasetRecord[] };
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.id, receipt.record.id);
  assert.deepEqual([record.ownerId, record.visibility, record.approvalState, record.approvedBy, record.approvedHash, record.approvedAt],
    ['local-researcher', 'private', 'PROPOSED', null, null, null]);
  const doc = record.document;
  assert.deepEqual(doc, JSON.parse(output.stdout));
  assert.equal(record.contentHash, canonicalHash(doc));
  assert.notEqual(doc.key, seasonal.dataset.key);
  const bytes = (name: string) => readFileSync(join(archive, name));
  const json = (name: string) => JSON.parse(bytes(name).toString());
  const [series] = json('inputs/daily.json').value.timeSeries;
  const acquisition = json('inputs/daily.json.receipt.json');
  assert.equal(doc.source.title, json('freeze.json').series.site_name);
  assert.equal(doc.source.url, acquisition.final_url);
  assert.equal(doc.source.retrievedAt, acquisition.start_utc.replace(/\+00:00$/, 'Z'));
  assert.equal(doc.source.publisher, json('protocol.json').agency);
  const [seriesSeason, ...digests] = doc.source.sourceRecordId.split('; ');
  assert.equal(seriesSeason, `${series.name}:${year}`);
  for (const file of ['inputs/daily.json', 'inputs/daily.json.receipt.json', 'freeze.json', config.compute_receipt, 'results/seasons.csv']) {
    assert.ok(digests.includes(`${file.split('/').pop()}=${createHash('sha256').update(bytes(file)).digest('hex')}`));
  }
  assert.equal(doc.columns.find(c => c.key === 'raw_value')?.unit, series.variable.unit.unitCode);
  type Observation = { dateTime: string; value: string; qualifiers: string[] };
  const observations: Observation[] = series.values[0].value.filter((obs: Observation) => {
    const date = obs.dateTime.slice(0, 10);
    return date >= year + '-01-01' && date <= year + '-05-31';
  });
  const replay = spawnSync('python3', ['-B', helper, year, '--archive', archive], { encoding: 'utf8' });
  assert.equal(replay.status, 0, replay.stderr);
  const { days, center_date } = JSON.parse(replay.stdout);
  assert.equal(doc.rows.length, 152);
  assert.equal(doc.rows.length, observations.length);
  assert.equal(doc.rows.length, days.length);
  doc.rows.forEach((row, i) => {
    const obs = observations[i], day = days[i], date = obs.dateTime.slice(0, 10);
    assert.equal(day.date, date);
    assert.equal(row.id, `${series.name}:${date}`);
    assert.deepEqual(row.values, { date, observed_at: obs.dateTime, raw_value: obs.value, qualifiers: JSON.stringify(obs.qualifiers),
      inclusion: 'included', share_before: day.share_before, share_after: day.share_after, is_midpoint: String(day.is_midpoint) });
    assert.deepEqual(row.missingReasons, {});
  });
  assert.ok(doc.rows.some(row => row.values.date === '2024-02-29'));
  const [header, ...seasons] = parseCsv(bytes('results/seasons.csv').toString());
  const stored = seasons.find(s => s[header.indexOf('year')] === year)!;
  assert.equal(center_date, stored[header.indexOf('center_date')]);
  const crossings = doc.rows.filter(row => row.values.is_midpoint === 'true');
  assert.deepEqual(crossings.map(row => row.values.date), [center_date]);
  const [before, after] = ['share_before', 'share_after'].map(key => String(crossings[0].values[key]).split('/').map(BigInt));
  assert.ok(2n * before[0] < before[1] && 2n * after[0] >= after[1]);
});

test('missing and duplicate days retain observation details and the recorded seasonal reason', () => {
  const missing = { date: '2004-02-28', observations: [], share_before: null, share_after: null, is_midpoint: false };
  const duplicate = { ...missing, date: '2004-02-29', observations: ['0.000', '-999999'].map(value => ({
    dateTime: '2004-02-29T00:00:00-05:00', value, qualifiers: ['P'],
  })) };
  const unavailable = { missing_day: 1, duplicate_day: 1 };
  const rows = dailyRows({ series: 'fixture', unavailable, days: [missing, duplicate] });
  assert.equal(new Set(rows.map(r => r.id)).size, 3);
  assert.deepEqual(rows.map(r => r.values.raw_value), [null, '0.000', '-999999']);
  assert.deepEqual(rows.map(r => r.values.qualifiers), [null, '["P"]', '["P"]']);
  assert.equal(rows[0].missingReasons.raw_value, 'missing_day');
  for (const row of rows) {
    assert.equal(row.values.inclusion, JSON.stringify(unavailable));
    for (const key of ['share_before', 'share_after'] as const) {
      assert.equal(row.values[key], null);
      assert.equal(row.missingReasons[key], JSON.stringify(unavailable));
    }
  }
});

test('refuses altered archive bytes and years outside the registered interval before emitting a document', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-usgs-daily-archive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(archive, dir, { recursive: true });
  for (const file of ['inputs/daily.json', 'inputs/daily.json.receipt.json', 'results/seasons.csv', config.compute_receipt]) {
    const path = join(dir, file), original = readFileSync(path);
    appendFileSync(path, '\n');
    const result = convert(year, dir);
    assert.notEqual(result.status, 0, file);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /SHA-256 mismatch/);
    writeFileSync(path, original);
  }
  const rejected = convert('1999', dir);
  assert.notEqual(rejected.status, 0);
  assert.equal(rejected.stdout, '');
  assert.match(rejected.stderr, /outside the registered interval/);
});

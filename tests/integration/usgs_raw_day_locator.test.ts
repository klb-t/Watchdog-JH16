import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import config from '../../config/replication/usgs-midpoint-evidence.json';
import type { DatasetDocument } from '../../shared/workbench';

const archive = fileURLToPath(new URL('../../' + config.archive, import.meta.url));
const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
const daily = 'inputs/daily.json';

function locate(date: string, dir = archive) {
  const result = spawnSync('python3', [join(scripts, 'usgs_raw_day_locator.py'), date, '--archive', dir], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('opens the exported leap day in the original retained response', () => {
  const output = spawnSync(process.execPath, ['--import', 'tsx', join(scripts, 'usgs_daily_dataset.ts'), '2024', archive], { encoding: 'utf8' });
  assert.ifError(output.error);
  assert.equal(output.status, 0, output.stderr);
  const doc: DatasetDocument = JSON.parse(output.stdout);
  const row = doc.rows.find(row => row.values.date === '2024-02-29');
  assert.ok(row);

  const bytes = readFileSync(join(archive, daily));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.ok(doc.source.sourceRecordId.split('; ').includes(`daily.json=${digest}`));
  const raw = JSON.parse(bytes.toString('utf8'));
  const observations = raw.value.timeSeries[0].values[0].value;
  const index = observations.findIndex((obs: { dateTime: string }) => obs.dateTime.startsWith('2024-02-29T'));
  assert.ok(index >= 0);

  const lookup = locate(String(row.values.date));
  assert.equal(lookup.status, 0, lookup.stderr);
  const result = JSON.parse(lookup.stdout);
  assert.deepEqual(result, {
    date: row.values.date,
    status: 'observations_found',
    source_sha256: digest,
    records: [{ pointer: `/value/timeSeries/0/values/0/value/${index}`, observation: observations[index] }],
  });
  const { observation } = result.records[0];
  assert.equal(observation.dateTime.slice(0, 10), row.values.date);
  assert.equal(observation.dateTime, row.values.observed_at);
  assert.equal(observation.value, row.values.raw_value);
  assert.equal(JSON.stringify(observation.qualifiers), row.values.qualifiers);
  assert.deepEqual(observation.qualifiers, ['A', 'e']);

  // The retained response contains June 1, but the registered season ends in May.
  assert.ok(observations.some((obs: { dateTime: string }) => obs.dateTime.startsWith('2024-06-01T')));
  for (const date of ['2024-06-01', '2000-02-29']) {
    const outside = locate(date);
    assert.equal(outside.status, 0, outside.stderr);
    assert.deepEqual(JSON.parse(outside.stdout), {
      date, status: 'outside_registered_season', source_sha256: digest, records: [],
    });
  }
});

test('local source fixture distinguishes a missing day and preserves no-data records in source order', () => {
  const first = { dateTime: '2024-02-29T23:30:00-05:00', value: '-999999', qualifiers: ['P', 'e'], retainedField: null };
  const second = { dateTime: '2024-02-29T00:00:00-05:00', value: '0.000', qualifiers: ['A'] };
  const dailyFixture = { value: { timeSeries: [{ values: [{ value: [first] }, { value: [second] }] }] } };
  const fixture = spawnSync('python3', ['-B', '-c', `
from datetime import date
import json
import sys
from usgs_raw_day_locator import locate_day

response = json.load(sys.stdin)
protocol = {"first_year": 2024, "last_year": 2024, "season_start": "01-01", "season_end": "05-31"}
days = (date(2024, 2, 28), date(2024, 2, 29))
print(json.dumps([locate_day(response, protocol, day) for day in days]))
`], { cwd: scripts, encoding: 'utf8', input: JSON.stringify(dailyFixture) });
  assert.ifError(fixture.error);
  assert.equal(fixture.status, 0, fixture.stderr);
  assert.deepEqual(JSON.parse(fixture.stdout), [
    ['missing_day', []],
    ['observations_found', [
      { pointer: '/value/timeSeries/0/values/0/value/0', observation: first },
      { pointer: '/value/timeSeries/0/values/1/value/0', observation: second },
    ]],
  ]);
});

test('refuses tampered retained bytes and a malformed calendar date without emitting evidence', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-usgs-raw-locator-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(archive, dir, { recursive: true });

  for (const file of [daily, 'inputs/daily.json.receipt.json', config.compute_receipt]) {
    const path = join(dir, file);
    const original = readFileSync(path);
    appendFileSync(path, '\n');
    const result = locate('2024-02-29', dir);
    assert.equal(result.status, 1, file);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(`SHA-256 mismatch for ${file.split('/').pop()}`), result.stderr);
    writeFileSync(path, original);
  }
  const invalid = locate('20240229');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /Cannot locate daily observations/);
});

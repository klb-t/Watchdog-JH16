/** Emit the registered USGS seasonal results as a Workbench import document. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import evidence from '../config/replication/usgs-midpoint-evidence.json';
import mapping from '../config/workbench/usgs-season-dataset.json';
import { parseCsv } from '../shared/csv_import';
import { validateDataset } from '../shared/workbench';

function verifiedFile(directory: string, name: string, expected: string): Buffer {
  const bytes = readFileSync(join(directory, name));
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error(`Evidence digest mismatch: ${name}`);
  }
  return bytes;
}

function verifiedInventory(directory: string, inventory: Record<string, string>): Record<string, Buffer> {
  return Object.fromEntries(Object.entries(inventory).map(([name, hash]) => [name, verifiedFile(directory, name, hash)]));
}

function integer(cell: string, key: string): number {
  if (!/^\d+$/.test(cell) || !Number.isSafeInteger(Number(cell))) throw new Error(`Invalid seasonal integer: ${key}`);
  return Number(cell);
}

export function seasonalRows(csv: string, series: string) {
  const [header, ...records] = parseCsv(csv);
  if (!header || header.length !== mapping.columns.length || mapping.columns.some((c, i) => c.key !== header[i])) {
    throw new Error('Seasonal result columns differ from the Workbench mapping.');
  }
  return records.map(cells => {
    if (cells.length !== header.length) throw new Error('Incomplete seasonal result.');
    const [year, expected, usable, estimated, date, day, reason] = cells;
    if (Boolean(date) !== Boolean(day) || Boolean(date) === Boolean(reason)) {
      throw new Error(`Expected a recorded midpoint or an unavailable reason for season ${year}.`);
    }
    const missingReasons: Record<string, string> = reason ? { center_date: reason, day_of_year: reason } :
      { unavailable: mapping.noUnavailableReason };
    return {
      id: `${series}:${year}`,
      values: {
        year: integer(year, 'year'), expected_days: integer(expected, 'expected_days'), usable_days: integer(usable, 'usable_days'),
        approved_estimated_days: integer(estimated, 'approved_estimated_days'), center_date: date || null,
        day_of_year: day ? integer(day, 'day_of_year') : null, unavailable: reason || null,
      },
      evidenceTier: mapping.evidenceTier, qualityFlags: [], missingReasons,
    };
  });
}

function dataset(directory: string) {
  const compute = JSON.parse(verifiedFile(directory, evidence.compute_receipt, evidence.compute_receipt_sha256).toString());
  const freeze = JSON.parse(verifiedFile(directory, 'freeze.json', compute.inputs_manifest_sha256).toString());
  const inputs = verifiedInventory(directory, freeze.sha256);
  const results = verifiedInventory(join(directory, dirname(evidence.compute_receipt)), compute.result_sha256);
  const protocol = JSON.parse(inputs['protocol.json'].toString());
  const daily = JSON.parse(inputs['inputs/daily.json.receipt.json'].toString());
  if (daily.status !== 200 || daily.requested !== protocol.locators.daily || daily.bytes !== inputs['inputs/daily.json'].length ||
      daily.sha256 !== freeze.sha256['inputs/daily.json']) throw new Error('Daily acquisition receipt differs from the frozen source.');

  const series = freeze.series.name;
  const summary = JSON.parse(results['summary.json'].toString());
  const csv = results['seasons.csv'].toString('utf8');
  const rows = seasonalRows(csv, series);
  if (summary.series !== series || rows.length !== protocol.last_year - protocol.first_year + 1 ||
      rows.some(r => r.values.year < protocol.first_year || r.values.year > protocol.last_year)) {
    throw new Error('Seasonal results differ from the registered series or years.');
  }
  return validateDataset({
    version: 'workbench-dataset-1', ...mapping.dataset, comparisonScope: protocol.new_scope,
    source: {
      title: freeze.series.site_name, publisher: protocol.agency, license: mapping.license, url: daily.final_url,
      retrievedAt: daily.start_utc.replace(/\+00:00$/, 'Z'),
      sourceRecordId: [series, `daily.json=${daily.sha256}`, `freeze.json=${compute.inputs_manifest_sha256}`,
        `compute.receipt.json=${evidence.compute_receipt_sha256}`, `seasons.csv=${compute.result_sha256['seasons.csv']}`,
        `summary.json=${compute.result_sha256['summary.json']}`].join('; '),
    },
    columns: mapping.columns, rows, rawInput: { mediaType: 'text/csv', text: csv, separator: ',', headerRecord: 1 },
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length > 3) throw new Error('Usage: usgs_season_dataset.ts [retained-archive-directory]');
    const directory = process.argv[2] ?? fileURLToPath(new URL('../' + evidence.archive, import.meta.url));
    process.stdout.write(JSON.stringify(dataset(directory)) + '\n');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

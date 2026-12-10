/** Emit an offline Workbench import document for the archived ACS comparison. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mapping from '../config/workbench/census-commute.json';
import { validateDataset } from '../shared/workbench';

type Cell = string | number | null;
type Annual = { status: string; share_pct?: number; moe90_pp?: number; moe_formula?: string; raw: Record<string, string> };
type Change = { status: string; difference_pp?: number; moe90_pp?: number; ci90_pp?: [number, number]; excludes_zero?: boolean };
type Results = { geo_id: string; annual: Record<string, Record<string, Annual>>; changes: Record<string, Change> };
const digests: Readonly<Record<string, string>> = mapping.sha256;

async function verifiedFiles(directory: string) {
  const files: Record<string, Buffer> = {};
  for (const [file, digest] of Object.entries(digests)) {
    const bytes = await readFile(join(directory, file));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error(`Evidence digest mismatch: ${file}`);
    files[file] = bytes;
  }
  return files;
}

function nationalCells(bytes: Buffer, geoId: string): Record<string, string> {
  const [header, ...records] = bytes.toString('utf8').trimEnd().split(/\r?\n/);
  const columns = header.split('|');
  const geoIndex = columns.indexOf('GEO_ID');
  const matches = records.map(record => record.split('|')).filter(cells => cells[geoIndex] === geoId);
  if (matches.length !== 1 || matches[0].length !== columns.length) throw new Error(`Expected one complete row for ${geoId}`);
  return Object.fromEntries(columns.map((name, i) => [name, matches[0][i]]));
}

function datasetRow(kind: 'annual' | 'change', mode: string, startYear: number, endYear: number, geoId: string,
  fields: Record<string, Cell | undefined>, table?: Record<string, string>) {
  const supplied: Record<string, Cell | undefined> = { ...fields, kind, mode, start_year: startYear, end_year: endYear, geo_id: geoId };
  const values: Record<string, Cell> = {};
  const missingReasons: Record<string, string> = {};
  for (const { key } of mapping.columns) {
    values[key] = supplied[key] ?? null;
    if (values[key] === null) {
      if (Object.hasOwn(supplied, key)) missingReasons[key] = mapping.missingReasons.notRecorded;
      else if (table && Object.hasOwn(table, key)) missingReasons[key] = mapping.missingReasons.otherMode;
      else missingReasons[key] = mapping.missingReasons[kind];
    }
  }
  return { id: [kind, startYear, endYear, mode].join('-'), values, missingReasons, evidenceTier: mapping.evidenceTier, qualityFlags: [] };
}

async function commuteDataset(directory: string) {
  const files = await verifiedFiles(directory);
  const freeze = JSON.parse(files['freeze.json'].toString()) as { periods: [number, number]; geo_id: string; sha256: Record<string, string> };
  const results: Results = JSON.parse(files['results.json'].toString());
  const sources: Record<string, string> = JSON.parse(files['sources.json'].toString());
  if (results.geo_id !== freeze.geo_id) throw new Error('Result and frozen geography differ.');

  const rows = [];
  const retrievals: string[] = [];
  const identities = ['freeze.json', 'compute.json'].map(file => `${file}=${digests[file]}`);
  for (const year of freeze.periods) {
    const name = `table-${year}.dat`, path = `inputs/${name}`;
    const receipt = JSON.parse(files[path + '.receipt.json'].toString());
    if (receipt.status !== 200 || receipt.requested !== sources[name] || receipt.bytes !== files[path].length ||
        receipt.sha256 !== freeze.sha256[name] || receipt.sha256 !== digests[path]) {
      throw new Error(`Table receipt disagrees with the frozen source: ${name}`);
    }
    retrievals.push(receipt.start_utc.replace(/\+00:00$/, 'Z'));
    identities.push(`${name}=${receipt.sha256}`);
    const table = nationalCells(files[path], freeze.geo_id);
    for (const [mode, annual] of Object.entries(results.annual[year])) {
      for (const [code, raw] of Object.entries(annual.raw)) {
        if (table[code] !== raw) throw new Error(`Recorded cell differs from table: ${year} ${code}`);
      }
      rows.push(datasetRow('annual', mode, year, year, freeze.geo_id, {
        status: annual.status, share_pct: annual.share_pct, moe90_pp: annual.moe90_pp, moe_formula: annual.moe_formula, ...annual.raw,
      }, table));
    }
  }
  const [first, last] = freeze.periods;
  for (const [mode, change] of Object.entries(results.changes)) {
    rows.push(datasetRow('change', mode, first, last, freeze.geo_id, {
      status: change.status, difference_pp: change.difference_pp, moe90_pp: change.moe90_pp,
      ci90_low_pp: change.ci90_pp?.[0], ci90_high_pp: change.ci90_pp?.[1], excludes_zero: change.excludes_zero?.toString(),
    }));
  }
  return validateDataset({
    version: 'workbench-dataset-1', ...mapping.dataset, columns: mapping.columns, rows,
    source: { ...mapping.source, url: `urn:sha256:${mapping.sha256['results.json']}`, retrievedAt: retrievals.sort().at(-1),
      sourceRecordId: identities.join('; ') },
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error('Usage: census_commute_dataset.ts [retained-archive-directory]');
  const directory = args[0] ?? fileURLToPath(new URL('../' + mapping.archive, import.meta.url));
  const document = await commuteDataset(directory);
  process.stdout.write(JSON.stringify(document) + '\n');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

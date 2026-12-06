/** Emit a validated Workbench import document from the retained, offline analysis. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import stationMap from '../config/workbench/noaa-station-map.json';
import mapping from '../config/workbench/noaa-monthly-anomalies.json';
import { parseCsv } from '../shared/csv_import';
import { validateDataset, type DatasetDocument } from '../shared/workbench';

async function readVerifiedFiles(directory: string, paths: string[]) {
  const contents = new Map<string, string>();
  for (const [file, expected] of Object.entries(mapping.trustedFiles)) {
    const bytes = await readFile(join(directory, file));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Evidence digest mismatch for ${file}`);
    }
    if (paths.includes(file)) contents.set(file, bytes.toString('utf8'));
  }
  return paths.map(path => {
    const text = contents.get(path);
    if (text === undefined) throw new Error(`No verified input for ${path}`);
    return text;
  });
}

function monthlyDataset(csv: string): DatasetDocument {
  const [header, ...records] = parseCsv(csv);
  if (header?.length !== mapping.columns.length || mapping.columns.some((col, i) => col.key !== header[i])) {
    throw new Error('CSV header differs from the versioned column mapping.');
  }
  const reasons: Record<string, string> = mapping.missingReasons;
  const statusFields: Record<string, string[]> = mapping.missingStatusFields;
  const rows = records.map(cells => {
    if (cells.length !== header.length) throw new Error('Unexpected width of a station-month record.');
    const raw = Object.fromEntries(header.map((key, i) => [key, cells[i]]));
    const id = mapping.rowKey.map(key => raw[key]).join('-');
    const values: Record<string, number | string | null> = {};
    const missingReasons: Record<string, string> = {};
    for (const col of mapping.columns) {
      const field = raw[col.key];
      if (col.type === 'text') {
        // An empty NOAA flag is a recorded flag value.
        values[col.key] = field;
      } else if (field !== '') {
        values[col.key] = Number(field);
      } else {
        const unavailable = (statusFields[col.key] ?? []).map(key => raw[key]).filter(status => status !== 'usable');
        if (!unavailable.length || unavailable.some(status => !Object.hasOwn(reasons, status))) {
          throw new Error(`Missing ${col.key} has no mapped source reason for ${id}`);
        }
        values[col.key] = null;
        missingReasons[col.key] = unavailable.map(status => `${status}: ${reasons[status]}`).join(', ');
      }
    }
    return {
      id, values, missingReasons,
      qualityFlags: [], evidenceTier: mapping.evidenceTier,
    };
  });
  return validateDataset({
    ...mapping.dataset, columns: mapping.columns, rows,
    rawInput: { mediaType: 'text/csv', text: csv, separator: ',', headerRecord: 1 },
  });
}

function withStationCoordinates(document: DatasetDocument, inventory: string, receiptText: string) {
  const receipt = JSON.parse(receiptText);
  const stations = new Map<string, { latitude: number; longitude: number; inventory_line: number }>();
  const wanted = new Set(document.rows.map(row => row.values.station));
  // Fixed-width NOAA fields, as specified by the retained USHCN readme (columns 1–11, 13–20, 22–30).
  for (const [index, line] of inventory.split(/\r?\n/).entries()) {
    const id = line.slice(0, 11);
    if (!wanted.has(id)) continue;
    if (stations.has(id)) throw new Error(`Duplicate inventory record for ${id}`);
    const lat = line.slice(12, 20).trim(), lon = line.slice(21, 30).trim();
    const latitude = Number(lat), longitude = Number(lon);
    if (!lat || !lon || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error(`Invalid inventory coordinates for ${id}`);
    stations.set(id, { latitude, longitude, inventory_line: index + 1 });
  }
  const columns = stationMap.columns.map(column => column.key === 'inventory_line'
    ? { ...column, description: `${column.description} ${receipt.final_url} (retrieved ${receipt.start_utc}, SHA-256 ${receipt.sha256}).` }
    : column);
  const rows = document.rows.map(row => {
    const station = row.values.station;
    const coordinates = typeof station === 'string' ? stations.get(station) : undefined;
    if (!coordinates) throw new Error(`No inventory record for station ${station}`);
    return { ...row, values: { ...row.values, ...coordinates } };
  });
  return validateDataset({
    ...document, ...stationMap.dataset,
    source: { ...document.source, sourceRecordId: `${document.source.sourceRecordId}, ${stationMap.inventoryPath}=${receipt.sha256}` },
    columns: [...document.columns, ...columns], rows,
  });
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { 'station-map': { type: 'boolean' } } });
  if (positionals.length !== 1) throw new Error('Usage: noaa_workbench_dataset.ts [--station-map] <retained NOAA analysis directory>');
  const map = values['station-map'];
  const paths = map ? [mapping.csvPath, stationMap.inventoryPath, stationMap.receiptPath] : [mapping.csvPath];
  const [csv, inventory, receipt] = await readVerifiedFiles(positionals[0], paths);
  const monthly = monthlyDataset(csv);
  const document = map ? withStationCoordinates(monthly, inventory, receipt) : monthly;
  process.stdout.write(JSON.stringify(document) + '\n');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

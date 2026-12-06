/** Emit a Workbench document for one verified season. All scientific values come from the evidence helper. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import evidenceConfig from '../config/replication/usgs-midpoint-evidence.json';
import mapping from '../config/workbench/usgs-daily-dataset.json';
import seasonal from '../config/workbench/usgs-season-dataset.json';
import { validateDataset } from '../shared/workbench';

interface DailyEvidence {
  year: number;
  series: string;
  unit: string;
  source_sha256: string;
  freeze_sha256: string;
  compute_receipt_sha256: string;
  seasons_sha256: string;
  unavailable: Record<string, number> | null;
  days: {
    date: string;
    observations: { dateTime: string; value: string; qualifiers: string[] }[];
    share_before: string | null;
    share_after: string | null;
    is_midpoint: boolean;
  }[];
}

export function dailyRows(evidence: Pick<DailyEvidence, 'series' | 'days' | 'unavailable'>) {
  const reason = evidence.unavailable && JSON.stringify(evidence.unavailable);
  return evidence.days.flatMap(day => {
    const id = `${evidence.series}:${day.date}`;
    // Keep an empty calendar day, and retain each observation if the archive has duplicates.
    const observations = day.observations.length ? day.observations : [null];
    return observations.map((obs, index) => {
      const missingReasons: Record<string, string> = {};
      if (!obs) {
        for (const key of ['observed_at', 'raw_value', 'qualifiers']) missingReasons[key] = 'missing_day';
      }
      if (reason) {
        missingReasons.share_before = reason;
        missingReasons.share_after = reason;
      }
      return {
        id: observations.length === 1 ? id : `${id}:${index + 1}`,
        values: {
          date: day.date, observed_at: obs?.dateTime ?? null, raw_value: obs?.value ?? null,
          qualifiers: obs ? JSON.stringify(obs.qualifiers) : null, inclusion: reason ?? 'included',
          share_before: day.share_before, share_after: day.share_after, is_midpoint: String(day.is_midpoint),
        },
        evidenceTier: seasonal.evidenceTier, qualityFlags: [], missingReasons,
      };
    });
  });
}

// Bind citation metadata read after the helper exits to the same frozen bytes.
function verifiedJson(directory: string, file: string, expected: string) {
  const bytes = readFileSync(join(directory, file));
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
  return JSON.parse(bytes.toString('utf8'));
}

function dailyDataset(year: string, directory: string) {
  if (!/^\d{4}$/.test(year)) throw new Error('Expected a four-digit season year.');
  const helper = fileURLToPath(new URL('./usgs_midpoint_evidence.py', import.meta.url));
  const result = spawnSync('python3', ['-B', helper, year, '--archive', directory], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Season verification failed.');
  const evidence: DailyEvidence = JSON.parse(result.stdout);
  const freeze = verifiedJson(directory, 'freeze.json', evidence.freeze_sha256);
  const protocol = verifiedJson(directory, 'protocol.json', freeze.sha256['protocol.json']);
  const receiptPath = 'inputs/daily.json.receipt.json';
  const acquisition = verifiedJson(directory, receiptPath, freeze.sha256[receiptPath]);
  return validateDataset({
    version: 'workbench-dataset-1', ...seasonal.dataset,
    key: `${mapping.keyPrefix}-${evidence.year}`, name: `${mapping.name} (${evidence.year})`,
    description: mapping.description, measure: mapping.measure, comparisonScope: protocol.inclusion,
    source: {
      title: freeze.series.site_name, publisher: protocol.agency, url: acquisition.final_url,
      retrievedAt: acquisition.start_utc.replace(/\+00:00$/, 'Z'), license: seasonal.license,
      sourceRecordId: [`${evidence.series}:${evidence.year}`, `daily.json=${evidence.source_sha256}`,
        `daily.json.receipt.json=${freeze.sha256[receiptPath]}`, `freeze.json=${evidence.freeze_sha256}`,
        `compute.receipt.json=${evidence.compute_receipt_sha256}`, `seasons.csv=${evidence.seasons_sha256}`].join('; '),
    },
    columns: mapping.columns.map(c => c.key === 'raw_value' ? { ...c, unit: evidence.unit } : c),
    rows: dailyRows(evidence),
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4) throw new Error('Usage: usgs_daily_dataset.ts YEAR [retained-archive-directory]');
    const directory = process.argv[3] ?? fileURLToPath(new URL('../' + evidenceConfig.archive, import.meta.url));
    process.stdout.write(JSON.stringify(dailyDataset(process.argv[2], directory)) + '\n');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
